//go:build !windows

package main

import (
	"os"
	"time"
)

// What the host tells the app about memory and processor time.

type point struct {
	PID    int     `json:"pid"`
	Memory uint64  `json:"memory"`
	CPU    float64 `json:"cpu"`
	// Only for heavy steps: the app is not told.
	Swapped uint64 `json:"-"`
}
type sample struct {
	birth, ticks uint64
	at           time.Time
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
	args := arguments(pid)
	return len(args) > 3 && args[1] == "orchestration" && args[2] == "heavy" && program(pid) == program(os.Getpid())
}

// teller keeps the last reading between two looks, two seconds apart.
type teller struct {
	prev map[int]sample
	last map[string]any
}

func (t *teller) look() {
	rows, next := below(os.Getpid(), t.prev, heavyStep)
	t.prev = next
	t.last = map[string]any{"processes": rows, "heavy": heavyRows(), "heavyEnded": heavyEnded()}
	surroundings(t.last)
}
