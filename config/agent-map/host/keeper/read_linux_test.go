package keeper

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"testing"
	"time"
)

func TestReadLinuxRecordedAndOdd(t *testing.T) {
	// Trial 4 pairs.jsonl, first Ubuntu before sample.
	const recorded = "MemTotal:       11219364 kB\nMemAvailable:    3852012 kB\n"
	for _, input := range []string{recorded, "", "MemTotal: 1024 kB", "MemAvailable: 9 kB\nMemTotal: 1 kB", "MemAvailable: -5 kB\nMemTotal: 1 kB", "MemAvailable: 0 kB\nMemTotal: 1 kB"} {
		free, total, err := linuxMemory(input)
		switch input {
		case recorded:
			if err != nil || free != 3852012*1024 || total != 11219364*1024 {
				t.Fatalf("recorded read %d/%d: %v", free, total, err)
			}
		case "MemAvailable: 0 kB\nMemTotal: 1 kB":
			if err != nil || free != 0 || total != 1024 {
				t.Fatalf("valid zero %d/%d: %v", free, total, err)
			}
		default:
			if err == nil {
				t.Errorf("accepted %q", input)
			}
		}
	}
}

// Almost nothing is free, and most of what is used is only kept for reuse.
func TestReadLinuxCountsAvailable(t *testing.T) {
	files := map[string]string{
		"/proc/meminfo":              "MemTotal:       11219364 kB\nMemFree:          224256 kB\nMemAvailable:    2969600 kB\nCached:          2900000 kB\n",
		"/proc/sys/kernel/osrelease": "6.1.0-generic\n",
		"/proc/self/cgroup":          "0::/a\n",
		"/proc/self/mountinfo":       "32 21 0:27 / /test rw - cgroup2 cgroup rw\n",
	}
	var reads int
	read := func(path string) ([]byte, error) {
		reads++
		if text, ok := files[path]; ok {
			return []byte(text), nil
		}
		return nil, os.ErrNotExist
	}
	place, err := placeLinux(read, false)
	if err != nil {
		t.Fatal(err)
	}
	// Twice a second for each chat: where the limits are is not looked up each time.
	if reads = 0; true {
		if _, err := placeLinux(read, true); err != nil || reads != 0 {
			t.Errorf("a quick look read %d files again: %v", reads, err)
		}
	}
	linuxPlaces.last = linuxPlace{}
	r, err := readLinux(read, place)
	if err != nil || r.Free[Local] != 2969600*1024 {
		t.Fatalf("219 MB free, 2900 MB available, counted %d MB: %v", r.Free[Local]/MB, err)
	}
}

func TestReadLinuxCgroup(t *testing.T) {
	for _, version := range []string{"v1", "v2"} {
		t.Run(version, func(t *testing.T) {
			groups := "0::/outer/inner\n"
			mount := "32 21 0:27 / /test rw - cgroup2 cgroup rw\n"
			capName, useName := "memory.max", "memory.current"
			unlimited := "max"
			if version == "v1" {
				groups = "3:memory:/outer/inner\n"
				mount = "32 21 0:27 / /test rw - cgroup cgroup rw,memory\n"
				capName, useName = "memory.limit_in_bytes", "memory.usage_in_bytes"
				unlimited = "9223372036854771712"
			}
			hs, err := memoryHierarchies(groups, mount)
			if err != nil {
				t.Fatal(err)
			}
			files := map[string]string{
				"/test/" + capName: unlimited, "/test/" + useName: "0",
				"/test/outer/" + capName: "100", "/test/outer/" + useName: "90",
				"/test/outer/inner/" + capName: "75", "/test/outer/inner/" + useName: "1",
			}
			read := func(path string) ([]byte, error) {
				p, ok := files[path]
				if !ok {
					return nil, os.ErrNotExist
				}
				return []byte(p), nil
			}
			free, total, err := constrainLinux(read, hs, 900, 1000)
			if err != nil || free != 10 || total != 75 {
				t.Fatalf("parent headroom %d, child limit %d: %v", free, total, err)
			}
			// Files the system keeps for reuse make room at once: little free, much available.
			inactive := map[string]string{"v1": "total_inactive_file", "v2": "inactive_file"}[version]
			files["/test/outer/memory.stat"] = "anon 20\nfile 70\n" + inactive + " 60\n"
			free, _, err = constrainLinux(read, hs, 900, 1000)
			if err != nil || free != 70 {
				t.Fatalf("with 60 of 90 reusable: %d: %v", free, err)
			}
			delete(files, "/test/outer/memory.stat")
			files["/test/outer/"+useName] = "101"
			free, _, err = constrainLinux(read, hs, 900, 1000)
			if err != nil || free != 0 {
				t.Fatalf("over limit %d: %v", free, err)
			}
			delete(files, "/test/outer/"+useName)
			if _, _, err := constrainLinux(read, hs, 900, 1000); err == nil {
				t.Fatal("accepted missing usage")
			}
		})
	}
}

func TestReadLinuxLive(t *testing.T) {
	r, err := ReadLocalLinux()
	if err != nil {
		t.Fatal(err)
	}
	out, err := exec.Command("free", "-b").Output()
	if err != nil {
		t.Fatal(err)
	}
	for _, line := range strings.Split(string(out), "\n") {
		f := strings.Fields(line)
		if len(f) != 7 || f[0] != "Mem:" {
			continue
		}
		total, e1 := strconv.ParseUint(f[1], 10, 64)
		available, e2 := strconv.ParseUint(f[6], 10, 64)
		if e1 != nil || e2 != nil || total != r.GuestMost || r.Free[Local] > available+128*MB ||
			(r.Total[Local] == total && available > r.Free[Local]+128*MB) {
			t.Fatalf("proc %v / %v vs free -b %v / %v", r.Free[Local], r.GuestMost, available, total)
		}
		t.Logf("reader available/total %d/%d bytes, free -b available/total %d/%d bytes", r.Free[Local], r.GuestMost, available, total)
		testReadSpeed(t, ReadLocalLinux)
		return
	}
	t.Fatal("no byte counters in free output")
}

func TestReadLinuxWSL(t *testing.T) {
	b, err := os.ReadFile("/proc/sys/kernel/osrelease")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(strings.ToLower(string(b)), "microsoft") {
		t.Skip("requires WSL")
	}
	if _, err := NewReader(nil).Read(); !errors.Is(err, ErrNoWindows) {
		t.Fatalf("without bridge: %v", err)
	}
	bridgeErr := fmt.Errorf("test pipe closed")
	if _, err := NewReader(both(func() (Reading, error) { return Reading{}, bridgeErr })).Read(); !errors.Is(err, ErrNoWindows) || !errors.Is(err, bridgeErr) {
		t.Fatalf("broken bridge: %v", err)
	}
	bridge := both(func() (Reading, error) {
		return Reading{Free: Memory{Physical: 4 * MB, Commit: 5 * MB}, Total: Memory{Physical: 8 * MB, Commit: 10 * MB}, GuestHolds: Memory{Physical: 2 * MB, Commit: 3 * MB}}, nil
	})
	r, err := NewReader(bridge).Read()
	if err != nil || r.Free[Commit] != 5*MB || r.GuestMost == 0 || r.At.IsZero() {
		t.Fatalf("bridge = %+v, %v", r, err)
	}
	testReadSpeed(t, NewReader(bridge).Read)
}

func TestReadLinuxLivePipe(t *testing.T) {
	exe := os.Getenv("KEEPER_TEST_READ_WINDOWS_EXE")
	if exe == "" {
		t.Skip("provide the compiled Windows test binary on the Windows filesystem")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, exe, "-test.run=^TestReadWindowsPipeFixture$", "--", "read-pipe")
	input, err := cmd.StdinPipe()
	if err != nil {
		t.Fatal(err)
	}
	output, err := cmd.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	cmd.Stderr = os.Stderr
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() {
		if err := input.Close(); err != nil {
			t.Error(err)
		}
		if _, err := io.Copy(io.Discard, output); err != nil {
			t.Error(err)
		}
		if err := cmd.Wait(); err != nil {
			t.Error(err)
		}
	}()
	dec := json.NewDecoder(output)
	bridge := both(func() (Reading, error) {
		if _, err := io.WriteString(input, "read\n"); err != nil {
			return Reading{}, err
		}
		var r Reading
		err := dec.Decode(&r)
		return r, err
	})
	r, err := NewReader(bridge).Read()
	if err != nil {
		t.Fatal(err)
	}
	t.Logf("joined WSL held resident/commit %d/%d, guest ceiling %d", r.GuestHolds[Physical], r.GuestHolds[Commit], r.GuestMost)
	testReadSpeed(t, NewReader(bridge).Read)
}

func both(f func() (Reading, error)) Reader { return ReaderFuncs{All: f, Fast: f} }

func TestReadLinuxQuickAsksQuick(t *testing.T) {
	b, err := os.ReadFile("/proc/sys/kernel/osrelease")
	if err != nil || !strings.Contains(strings.ToLower(string(b)), "microsoft") {
		t.Skip("requires WSL")
	}
	host := Reading{Free: Memory{Physical: 4 * MB, Commit: 5 * MB}, Total: Memory{Physical: 8 * MB, Commit: 10 * MB}}
	// Without what WSL holds the reading is still one, and the value stays missing.
	bridge := ReaderFuncs{Fast: func() (Reading, error) { return host, nil }, All: func() (Reading, error) {
		t.Error("the brake asked for the whole reading")
		return host, nil
	}}
	r, err := NewReader(bridge).Quick()
	if _, there := r.GuestHolds[Commit]; err != nil || r.Free[Commit] != 5*MB || there {
		t.Fatalf("quick = %+v, %v", r, err)
	}
}
