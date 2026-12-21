package main

import (
	"bytes"
	"fmt"
	"os"
	"strconv"
	"strings"
	"time"
)

// What the host tells the app about memory and processor time.

type point struct {
	PID    int     `json:"pid"`
	Memory uint64  `json:"memory"`
	CPU    float64 `json:"cpu"`
}
type sample struct {
	birth, ticks uint64
	at           time.Time
}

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

// memoryOf counts memory that several processes share only once: each gets its part.
func memoryOf(pid int) uint64 {
	if n, ok := numbers(fmt.Sprintf("/proc/%d/smaps_rollup", pid), "Pss")["Pss"]; ok {
		return n
	}
	b, _ := os.ReadFile(fmt.Sprintf("/proc/%d/statm", pid))
	if f := strings.Fields(string(b)); len(f) > 1 {
		n, _ := strconv.ParseUint(f[1], 10, 64)
		return n * uint64(os.Getpagesize())
	}
	return 0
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
	row := point{PID: pid, Memory: memoryOf(pid)}
	if old, ok := prev[pid]; ok && old.birth == s.birth && s.ticks >= old.ticks {
		// A tick is a hundredth of a second, so this is percent of one core.
		row.CPU = float64(s.ticks-old.ticks) / s.at.Sub(old.at).Seconds()
	}
	return row, s, true
}

// below measures everything under a process, that one left out. skip leaves out a whole branch.
func below(pid int, prev map[int]sample, skip func(int) bool) ([]point, map[int]sample) {
	rows, next, queue := []point{}, map[int]sample{}, children(pid)
	for len(queue) > 0 && len(next) < 2048 {
		id := queue[0]
		queue = queue[1:]
		if _, again := next[id]; again || (skip != nil && skip(id)) {
			continue
		}
		row, s, ok := measure(id, prev)
		if !ok {
			continue
		}
		next[id] = s
		rows = append(rows, row)
		queue = append(queue, children(id)...)
	}
	return rows, next
}

// heavyStep tells whether a process is a heavy step of this program, waiting or running. The app
// counts that one by itself: as part of an agent it would teach a wrong size.
func heavyStep(pid int) bool {
	b, _ := os.ReadFile(fmt.Sprintf("/proc/%d/cmdline", pid))
	words := strings.SplitN(string(b), "\x00", 4)
	if len(words) < 4 || words[1] != "orchestration" || words[2] != "heavy" {
		return false
	}
	theirs, _ := os.Readlink(fmt.Sprintf("/proc/%d/exe", pid))
	own, _ := os.Readlink("/proc/self/exe")
	return strings.TrimSuffix(theirs, " (deleted)") == strings.TrimSuffix(own, " (deleted)")
}

// teller keeps the last reading between two looks, two seconds apart.
type teller struct {
	prev map[int]sample
	last map[string]any
}

func (t *teller) look() {
	rows, next := below(os.Getpid(), t.prev, heavyStep)
	t.prev = next
	t.last = map[string]any{"processes": rows, "heavy": heavyRows()}
	if inWindows() {
		t.last["ubuntu"] = guestResources(nil)["ubuntu"]
	}
}

// inWindows: this Linux runs inside Windows.
func inWindows() bool {
	b, _ := os.ReadFile("/proc/sys/kernel/osrelease")
	return strings.Contains(strings.ToLower(string(b)), "microsoft")
}
