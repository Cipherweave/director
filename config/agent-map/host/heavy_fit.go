package main

import (
	"fmt"
	"sort"
	"strings"
	"time"
)

const (
	gib = uint64(1) << 30
	// A command nobody has measured yet counts as this much (the app uses the same guess).
	guess = 5 * gib / 2
	// Below this the computer is full, whatever the numbers say (the app's own smallest number).
	least = uint64(700) << 20
	// A step that took at most this long may pass a longer one.
	quickly = 30 * time.Second
	// The first in line starts alone after this long although memory is short: its size is a guess.
	patience = 10 * time.Minute
	// Part of the processor that heavy steps and everything else may use together.
	ceiling = 0.85
	// A new step is still loading this long: until then its first guess counts.
	settling = 30 * time.Second
)

type room struct {
	free, total uint64
	cores       int
	// Cores in use on the whole computer in the last seconds; below 0: not known yet.
	busy float64
}

// reserve stays free for everything else: a quarter of the memory, 2 to 6 GB.
func (r room) reserve() uint64 { return min(max(r.total/4, 2*gib), 6*gib) }

// verdict is the answer for one waiting step. A new key means there is something new to say.
type verdict struct {
	start     bool
	key, text string
}

func (s step) quick() bool { return s.Known && s.Seconds <= quickly.Seconds() }

// plan is what a step is counted to take in all. What it uses now is missing from the free memory
// already, so the app and the next step hold back only the rest. Memory can grow late (a build, a
// test suite), so a running step always keeps a margin over the most it was seen to take.
func (s step) plan(now time.Time) uint64 {
	high := max(s.High, s.Memory)
	switch {
	case s.Began == 0:
		return s.Need
	case s.Known:
		base := max(s.Need, high)
		return base + max(base/4, gib/4)
	case high == 0:
		// Nobody could measure it: the careful value stays.
		return s.Need
	case now.Sub(time.Unix(s.Began, 0)) < settling:
		return max(s.Need, high+max(high/2, gib))
	}
	return high + max(high/2, gib)
}

func running(all []step) (n int) {
	for _, s := range all {
		if s.Began > 0 {
			n++
		}
	}
	return n
}

// turn decides whether me may start now. alone is how long nothing has been running.
//   - Nothing runs: the oldest starts if there is memory for it.
//   - Something runs: both must be measured, and memory and processor must carry both.
//   - Only a quick step may pass older ones, and only while a long one runs: so it delays nobody for
//     more than its few seconds, and many quick ones cannot keep a long one waiting for ever.
func turn(me step, all []step, r room, alone time.Duration) verdict {
	sort.Slice(all, func(a, b int) bool { return all[a].Place < all[b].Place })
	before, now := 0, []step{}
	for _, s := range all {
		if s.Began > 0 {
			now = append(now, s)
		} else if s.Place < me.Place {
			before++
		}
	}
	if len(now) == 0 {
		if before > 0 {
			return later(before, now, "")
		}
		// A step larger than the computer must be able to run at some time: alone it is enough when
		// half of the memory is free.
		need := min(me.Need, r.total/2)
		if r.free >= need+least || (alone >= patience && r.free >= need/2+least) {
			return verdict{start: true}
		}
		return later(0, now, fmt.Sprintf("memory (it may need %s, %s is free)", gb(me.Need), gb(r.free)))
	}
	allKnown, long, quick := me.Known, false, false
	var grow uint64
	var planned, theirs float64
	for _, s := range now {
		allKnown = allKnown && s.Known
		long = long || !s.quick()
		quick = quick || s.quick()
		if planned := s.plan(time.Now()); planned > s.Memory {
			grow += planned - s.Memory
		}
		planned += max(s.Cores, s.CPU)
		theirs += s.CPU
	}
	if !allKnown || (before > 0 && !(me.quick() && long)) {
		return later(before, now, "")
	}
	if r.free < grow+me.Need+r.reserve() {
		return later(before, now, "memory")
	}
	// One quick step beside the others needs no free processor: it is over in seconds.
	if me.quick() && !quick {
		return verdict{start: true}
	}
	if r.busy < 0 || max(0, r.busy-theirs)+planned+me.Cores > ceiling*float64(r.cores) {
		return later(before, now, "processor")
	}
	return verdict{start: true}
}

func later(before int, now []step, short string) verdict {
	names, at := []string{}, []string{}
	for _, s := range now {
		names = append(names, fmt.Sprint(s.Place))
		at = append(at, fmt.Sprintf("%s (%s)", s.Name, spell(time.Since(time.Unix(s.Began, 0)))))
	}
	what, _, _ := strings.Cut(short, " (")
	v := verdict{key: fmt.Sprint(before, names, what)}
	v.text = fmt.Sprintf("Waiting for a turn, %d before you.", before+len(now))
	if before+len(now) == 0 {
		v.text = "Waiting, you are the next."
	}
	if len(at) > 0 {
		v.text += " Running now: " + strings.Join(at, ", ") + "."
	}
	if short != "" {
		v.text += " There is not enough free " + short + "."
	}
	return v
}

// busyMeter tells how many cores the whole computer used over the last one to five seconds.
type busyMeter struct {
	seen []busyPoint
}
type busyPoint struct {
	at   time.Time
	used float64
}

func (m *busyMeter) read() float64 {
	now := busyPoint{time.Now(), busySeconds()}
	m.seen = append(m.seen, now)
	for len(m.seen) > 2 && now.at.Sub(m.seen[1].at) > 5*time.Second {
		m.seen = m.seen[1:]
	}
	span := now.at.Sub(m.seen[0].at).Seconds()
	if span < 1 || now.used <= 0 {
		return -1
	}
	return max(0, (now.used-m.seen[0].used)/span)
}
