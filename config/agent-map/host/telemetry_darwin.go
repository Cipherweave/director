package main

import "time"

func measure(pid int, prev map[int]sample) (point, sample, bool) {
	start, ok := birth(pid)
	if !ok {
		return point{}, sample{}, false
	}
	memory, nanos, ok := usage(pid)
	if !ok {
		return point{}, sample{}, false
	}
	s := sample{birth: start, ticks: nanos / 1e7, at: time.Now()}
	row := point{PID: pid, Memory: memory}
	if old, ok := prev[pid]; ok && old.birth == s.birth && s.ticks >= old.ticks {
		// A tick is a hundredth of a second, so this is percent of one core.
		row.CPU = float64(s.ticks-old.ticks) / s.at.Sub(old.at).Seconds()
	}
	return row, s, true
}

// surroundings: a Mac runs in no other computer.
func surroundings(map[string]any) {}
