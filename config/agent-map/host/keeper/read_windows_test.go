package keeper

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"strings"
	"testing"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

func TestReadWindowsRecorded(t *testing.T) {
	// Trial 4 pairs.jsonl, first Windows before sample, with representative totals.
	p := performanceSample{Page: 4096, Physical: 24 << 18, Available: 2216992768 / 4096, Limit: 32 << 18, Commit: (32 << 18) - 10467454976/4096}
	r, err := p.limits()
	if err != nil || r.Free[Physical] != 2216992768 || r.Free[Commit] != 10467454976 || r.Total[Physical] != 24<<30 || r.Total[Commit] != 32<<30 {
		t.Fatalf("Windows counters %+v: %v", r, err)
	}
	p.Commit = p.Limit + 1
	if _, err := p.limits(); err == nil {
		t.Fatal("accepted impossible commit counters")
	}
	if _, err := parseWindowsProcesses([]byte{1}); err == nil {
		t.Fatal("accepted a truncated process record")
	}
}

func TestReadWindowsLive(t *testing.T) {
	reader, err := NewWindowsReader()
	if err != nil {
		t.Fatal(err)
	}
	r, err := reader.Read()
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	script := `$ErrorActionPreference = 'Stop'; $m = Get-CimInstance Win32_PerfRawData_PerfOS_Memory; "$($m.AvailableBytes) $($m.CommitLimit) $($m.CommittedBytes)"`
	system, err := windows.GetSystemDirectory()
	if err != nil {
		t.Fatal(err)
	}
	out, err := exec.CommandContext(ctx, system+`\WindowsPowerShell\v1.0\powershell.exe`, "-NoProfile", "-NonInteractive", "-Command", script).Output()
	if err != nil {
		t.Fatal(err)
	}
	var available, limit, committed uint64
	if _, err := fmt.Sscan(string(out), &available, &limit, &committed); err != nil || committed > limit {
		t.Fatalf("invalid Windows performance counters: %v", err)
	}
	commitFree := limit - committed
	t.Logf("reader physical/commit free %d/%d, commit total %d; CIM free %d/%d, commit total %d", r.Free[Physical], r.Free[Commit], r.Total[Commit], available, commitFree, limit)
	if r.Total[Commit] != limit || r.Free[Physical] > available+512*MB || available > r.Free[Physical]+512*MB ||
		r.Free[Commit] > commitFree+512*MB || commitFree > r.Free[Commit]+512*MB {
		t.Fatal("Windows reader differs from separately sampled CIM counters")
	}
	type physicalStatus struct {
		Length, Load                                                          uint32
		Total, Free, TotalPage, FreePage, TotalVirtual, FreeVirtual, Extended uint64
	}
	var physical physicalStatus
	physical.Length = uint32(unsafe.Sizeof(physical))
	status := windows.NewLazySystemDLL("kernel32.dll").NewProc("GlobalMemoryStatusEx")
	if ok, _, err := status.Call(uintptr(unsafe.Pointer(&physical))); ok == 0 {
		t.Fatal(err)
	}
	if physical.Total != r.Total[Physical] {
		t.Fatalf("physical total %d versus GlobalMemoryStatusEx %d", r.Total[Physical], physical.Total)
	}
	t.Logf("reader and GlobalMemoryStatusEx physical total %d bytes", physical.Total)
	testReadWindowsSpeed(t, "whole", 100*time.Millisecond, reader.Read)
	testReadWindowsSpeed(t, "quick", 20*time.Millisecond, reader.Quick)
}

func TestReadWindowsPipeFixture(t *testing.T) {
	if os.Args[len(os.Args)-1] != "read-pipe" {
		t.Skip("used as a child of the WSL interop test")
	}
	scanner := bufio.NewScanner(os.Stdin)
	reader, err := NewWindowsReader()
	if err != nil {
		t.Fatal(err)
	}
	enc := json.NewEncoder(os.Stdout)
	for scanner.Scan() {
		if strings.TrimSpace(scanner.Text()) != "read" {
			t.Fatal("unexpected pipe request")
		}
		r, err := reader.Read()
		if err != nil {
			t.Fatal(err)
		}
		if err := enc.Encode(r); err != nil {
			t.Fatal(err)
		}
	}
	if err := scanner.Err(); err != nil {
		t.Fatal(err)
	}
}

func testReadWindowsSpeed(t *testing.T, name string, most time.Duration, read func() (Reading, error)) {
	t.Helper()
	kernel := windows.NewLazySystemDLL("kernel32.dll")
	frequency := kernel.NewProc("QueryPerformanceFrequency")
	counter := kernel.NewProc("QueryPerformanceCounter")
	var hz int64
	if ok, _, err := frequency.Call(uintptr(unsafe.Pointer(&hz))); ok == 0 || hz <= 0 {
		t.Fatalf("performance counter frequency: %v", err)
	}
	now := func() int64 {
		var stamp int64
		if ok, _, err := counter.Call(uintptr(unsafe.Pointer(&stamp))); ok == 0 {
			t.Fatal(err)
		}
		return stamp
	}
	var slowest int64
	began := now()
	for i := 0; i < 100; i++ {
		start := now()
		if _, err := read(); err != nil {
			t.Fatal(err)
		}
		slowest = max(slowest, now()-start)
	}
	toDuration := func(ticks int64) time.Duration { return time.Duration(ticks) * time.Second / time.Duration(hz) }
	t.Logf("100 %s readings in %s, slowest %s", name, toDuration(now()-began), toDuration(slowest))
	if toDuration(slowest) >= most {
		t.Errorf("%s reading took more than %s", name, most)
	}
}
