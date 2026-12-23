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
	// The first in line starts alone after this long although memory is short: its size is a guess.
	// Nobody passes one that waited this long.
	patience = 10 * time.Minute
	// A new step is still loading this long: until then its first guess counts.
	settling = 30 * time.Second
)

type room struct {
	free, total uint64
	// Ubuntu inside Windows takes its memory from there, except what it holds already.
	held    uint64
	windows func() (free uint64)
}

// reserve stays free for everything else, the same as for a new agent.
func (r room) reserve() uint64 { return gib }

// carries tells whether so much more fits and the reserve stays, in Windows as well. Windows is asked
// last, because that starts a program. No answer is no room.
func (r room) carries(more uint64) bool {
	if r.free < more+r.reserve() || r.windows == nil {
		return r.free >= more+r.reserve()
	}
	free := r.windows()
	return free >= least && max(free, r.reserve())-r.reserve()+r.held >= more
}

// verdict is the answer for one waiting step. A new key means there is something new to say.
type verdict struct {
	start     bool
	key, text string
}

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
	case s.young(now):
		return max(s.Need, high+max(high/2, gib))
	}
	return high + max(high/2, gib)
}

// young: in its first moments, so that nothing it was seen to use says much yet.
func (s step) young(now time.Time) bool {
	return s.Began > 0 && now.Sub(time.Unix(s.Began, 0)) < settling
}

// uses is what the app counts for a step when an agent wants to start. After its first moments that is
// what it uses now, or the most it took in its last runs: a test known to grow late still will.
func (s step) uses(now time.Time) uint64 {
	switch {
	case s.Began == 0 || s.young(now) || max(s.High, s.Memory) == 0:
		return s.plan(now)
	case s.Known:
		return max(s.Need, s.Memory)
	}
	return s.Memory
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
//   - Something runs: whoever fits starts, beside what the others may still take and the reserve.
func turn(me step, all []step, r room, alone time.Duration) verdict {
	sort.Slice(all, func(a, b int) bool { return all[a].Place < all[b].Place })
	before, now := []step{}, []step{}
	for _, s := range all {
		if s.Began > 0 {
			now = append(now, s)
		} else if s.Place < me.Place {
			before = append(before, s)
		}
	}
	if len(now) == 0 && len(before) == 0 {
		// A step larger than the computer must be able to run at some time: alone it is enough when
		// half of the memory is free.
		need := min(me.Need, r.total/2)
		if r.free >= need+least || (alone >= patience && r.free >= need/2+least) {
			return verdict{start: true}
		}
		return later(0, now, fmt.Sprintf("memory (it may need %s, %s is free)", gb(me.Need), gb(r.free)))
	}
	if len(now) == 0 || (len(before) > 0 && time.Since(time.Unix(0, before[0].Place)) >= patience) {
		return later(len(before), now, "")
	}
	if !r.carries(growth(now) + me.Need) {
		return later(len(before), now, "memory")
	}
	return verdict{start: true}
}

// growth is what the running steps may still take beyond what they use now.
func growth(all []step) (sum uint64) {
	for _, s := range all {
		if s.Began > 0 {
			planned := s.plan(time.Now())
			sum += planned - min(planned, s.Memory)
		}
	}
	return sum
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
