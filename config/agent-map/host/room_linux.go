package main

import (
	"bytes"
	"fmt"
	"os"
	"strconv"
	"strings"
	"time"
)

// numbers reads "Name:  123 kB" lines, in bytes.
func numbers(path string, names ...string) map[string]uint64 {
	found := map[string]uint64{}
	b, _ := os.ReadFile(path)
	for _, line := range strings.Split(string(b), "\n") {
		name, rest, _ := strings.Cut(line, ":")
		for _, want := range names {
			if f := strings.Fields(rest); name == want && len(f) > 0 {
				n, _ := strconv.ParseUint(f[0], 10, 64)
				found[name] = n * 1024
			}
		}
	}
	return found
}

// memoryOf counts memory that several processes share only once: each gets its part. The second
// number is its part of what was pushed out to swap.
func memoryOf(pid int) (uint64, uint64) {
	found := numbers(fmt.Sprintf("/proc/%d/smaps_rollup", pid), "Pss", "SwapPss")
	if n, ok := found["Pss"]; ok {
		return n, found["SwapPss"]
	}
	b, _ := os.ReadFile(fmt.Sprintf("/proc/%d/statm", pid))
	if f := strings.Fields(string(b)); len(f) > 1 {
		n, _ := strconv.ParseUint(f[1], 10, 64)
		return n * uint64(os.Getpagesize()), 0
	}
	return 0, 0
}

func measure(pid int, prev map[int]sample) (point, sample, bool) {
	b, err := os.ReadFile(fmt.Sprintf("/proc/%d/stat", pid))
	if err != nil {
		return point{}, sample{}, false
	}
	// The name in brackets may hold spaces or brackets: read after the last one.
	f := strings.Fields(string(b[bytes.LastIndexByte(b, ')')+1:]))
	if len(f) < 20 || f[0] == "Z" {
		return point{}, sample{}, false
	}
	n := func(i int) uint64 { v, _ := strconv.ParseUint(f[i], 10, 64); return v }
	s := sample{birth: n(19), ticks: n(11) + n(12), at: time.Now()}
	row := point{PID: pid}
	row.Memory, row.Swapped = memoryOf(pid)
	if old, ok := prev[pid]; ok && old.birth == s.birth && s.ticks >= old.ticks {
		// A tick is a hundredth of a second, so this is percent of one core.
		row.CPU = float64(s.ticks-old.ticks) / s.at.Sub(old.at).Seconds()
	}
	return row, s, true
}

// inWindows: this Linux runs inside Windows.
func inWindows() bool {
	b, _ := os.ReadFile("/proc/sys/kernel/osrelease")
	return strings.Contains(strings.ToLower(string(b)), "microsoft")
}

// surroundings adds what the computer around this Linux needs to know.
func surroundings(report map[string]any) {
	if inWindows() {
		report["ubuntu"] = guestResources(nil)["ubuntu"]
	}
}

// program is the file a process runs.
func program(pid int) string {
	path, _ := os.Readlink(fmt.Sprintf("/proc/%d/exe", pid))
	return strings.TrimSuffix(path, " (deleted)")
}
