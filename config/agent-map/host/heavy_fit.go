package main

import (
	"math"
	"slices"
	"time"
)

const (
	gib = uint64(1) << 30
	// What a command never measured counts as until enough others were measured on this computer, but
	// never more than a quarter of its memory.
	guess  = 5 * gib / 2
	enough = 5
	// Stays free here, and in Windows around it (the app's own smallest number). Nothing more is held back.
	least = uint64(700) << 20
	// One that never fits: after this long the oldest that waits starts with room for half of it.
	patience = 10 * time.Minute
	// A new step is still loading this long: until then its first guess counts.
	settling = 30 * time.Second
)

// readRoom looks at this computer. Tests give it other numbers.
var readRoom = measureRoom

type room struct {
	free, total uint64
	// Ubuntu inside Windows takes its memory from there, except what it holds already.
	held uint64
	// The last number Windows gave (nil: no Windows around this), and what Ubuntu never used until now.
	windows *said
	unused  uint64
	// What this step itself took since that number (follow).
	mine uint64
}

// reserve is what the guard keeps for everything else (out): a tenth, 1 GB at the most. No start waits for it.
func (r room) reserve() uint64 { return min(r.total/10, gib) }

// out tells that memory really runs out, here or in Windows: less than half of the reserve will be
// left when the guard can act. Until then this step takes coming (heavy_cap.go).
// The number of Windows holds as it is. Only for a step that is growing, what it took itself since is taken
// off a late one, and no more than Ubuntu began to use: the rest may be files that Ubuntu keeps in memory,
// or memory it held already. On a silent Windows no other step ends.
func (r room) out(coming uint64) bool {
	if r.free < r.reserve()/2+coming {
		return true
	}
	if r.windows == nil || r.windows.age() > remembered || (coming == 0 && r.silent()) {
		return false
	}
	free := r.windows.free
	if coming > 0 && r.windows.age() > 2*tells {
		free = max(r.left(), free-min(free, r.mine))
	}
	return free < gib/2+coming
}

// tooFast: a step that takes coming cannot wait for the memory of one that just ended, because it would
// use up half of the reserve meanwhile.
func (r room) tooFast(coming uint64) bool {
	return coming*uint64(nextToGo/time.Second) > r.reserve()/2
}

const (
	// The time between two numbers of Windows.
	tells = time.Second / 2
	// Windows is silent when the last one is older than this. For a step that is growing it goes on for a
	// while, less what it took itself since.
	mute, remembered = 5 * time.Second, time.Minute
	// The first number may take this long: Windows has to start the program, also when it is very busy.
	// It is the longest pause between two tries as well.
	opens = 30 * time.Second
)

// said is a number of Windows, and how much memory Ubuntu had never used then.
type said struct {
	free, unused uint64
	at           time.Time
}

// age: none at all, or one of a clock that was wrong, is as old as can be.
func (w *said) age() time.Duration {
	if d := time.Since(w.at); d >= 0 {
		return d
	}
	return math.MaxInt64
}

func (r room) silent() bool { return r.windows != nil && r.windows.age() > mute }

// left is the last number of Windows less what Ubuntu began to use since.
func (r room) left() uint64 {
	return r.windows.free - min(r.windows.free, r.windows.unused-min(r.windows.unused, r.unused))
}

// lacks says where so much more does not fit now, and what is free there; nothing when it fits. A Windows
// that says nothing holds nobody back.
func (r room) lacks(more uint64) (where string, free uint64) {
	if r.free < more+least {
		if r.windows != nil {
			return "Ubuntu", r.free
		}
		return "this computer", r.free
	}
	// What Ubuntu holds already costs Windows nothing more.
	if r.windows != nil && !r.silent() && (r.left() < least || r.left()-least+r.held < more) {
		return "Windows", r.left()
	}
	return "", 0
}

// usualHere is what the commands of this computer took (most: the most of each): three of four stayed
// under it. Never more than half of the memory.
func usualHere(most []uint64, total uint64) uint64 {
	n := len(most)
	if n < enough {
		return min(guess, total/4)
	}
	return min(slices.Sorted(slices.Values(most))[(3*n+3)/4-1], total/2)
}

// plan is what a step is counted to take in all. What it uses now is missing from the free memory
// already, so the app and the next step hold back only the rest. It keeps the place of its last runs,
// or of what is usual here. Once it is larger it counts with the most it took, and may grow again by
// what it grew in the last minute.
func (s step) plan(now time.Time) uint64 {
	high := max(s.High, s.Memory)
	switch {
	case high <= s.Need:
		return s.Need
	case now.Sub(time.Unix(s.Began, 0)) < time.Minute:
		return 2 * high
	}
	return high + s.Rise
}

// young: in its first moments, so that nothing it was seen to use says much yet.
func (s step) young(now time.Time) bool {
	return s.Began > 0 && now.Sub(time.Unix(s.Began, 0)) < settling
}

// uses is what the app counts for a step when an agent wants to start. After its first moments that is
// what it uses now, or the most it took in its last runs: a test known to grow late still will.
func (s step) uses(now time.Time) uint64 {
	high := max(s.High, s.Memory)
	switch {
	case !s.Known && s.young(now):
		// Not what is usual here: what it takes beyond that would look to the app like memory that
		// went to nobody, and hold back agents for half an hour.
		return max(guess, high+max(high/2, gib))
	case s.Began == 0 || s.young(now) || high == 0:
		return s.plan(now)
	case s.Known:
		return max(s.Need, s.Memory)
	}
	return s.Memory
}

// asks is the room a step needs to start: the most it took in its last runs, half of the memory at the most,
// because one larger than the computer must be able to run too. One never measured is a guess, and a guess
// makes nobody wait for more than 1 GB.
func (s step) asks(total uint64) uint64 {
	if s.Known {
		return min(s.Need, total/2)
	}
	return min(s.Need, total/4, gib)
}

// shortOf tells where me does not fit now, and what is free there; nothing when it starts. It is measured
// against what is free, less what those that just started will still take. How many run does not matter.
func shortOf(me step, all []step, r room, now time.Time) (where string, free uint64) {
	more, oldest := me.asks(r.total), true
	for _, o := range all {
		if o.Began == 0 {
			oldest = oldest && o.Place >= me.Place
		} else if o.young(now) {
			more += o.asks(r.total) - min(o.asks(r.total), o.Memory)
		}
	}
	if oldest && now.Sub(time.Unix(0, me.Place)) >= patience {
		more -= me.asks(r.total) / 2
	}
	return r.lacks(more)
}
