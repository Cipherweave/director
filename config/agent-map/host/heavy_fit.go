package main

import (
	"fmt"
	"math"
	"slices"
	"sort"
	"strings"
	"time"
)

const (
	gib = uint64(1) << 30
	// What a command never measured counts as until enough others were measured on this computer, but
	// never more than a quarter of its memory.
	guess  = 5 * gib / 2
	enough = 5
	// Below this the computer is full, whatever the numbers say (the app's own smallest number).
	least = uint64(700) << 20
	// The first in line starts alone after this long although memory is short: its size is a guess.
	// Nobody passes one that waited this long.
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
	// A step never measured may turn out this large, and whether more than one may (sizesHere).
	large   uint64
	careful bool
}

// reserve stays free for everything else, the same as for a new agent: a tenth, 1 GB at the most.
func (r room) reserve() uint64 { return min(r.total/10, gib) }

// carries tells whether so much more fits and the reserve stays, in Windows as well. A silent Windows is no
// room.
func (r room) carries(more uint64) bool {
	if r.free < more+r.reserve() || r.windows == nil {
		return r.free >= more+r.reserve()
	}
	// Windows is larger than this Ubuntu, nobody here knows by how much: the most stays free there.
	free := r.left()
	return !r.silent() && free >= least && max(free, gib)-gib+r.held >= more
}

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

// verdict is the answer for one waiting step. A new key means there is something new to say.
type verdict struct {
	start     bool
	key, text string
}

// sizesHere is what the commands of this computer took (most: the most of each): three of four
// stayed under usual, nineteen of twenty under large. Never more than half of the memory.
// careful: that is not enough to go by. Too few were measured to know what one of twenty takes, or
// the computer is so small (its reserve is not the full 1 GB) that one surprise fills it. Then large
// is no less than the guess.
func sizesHere(most []uint64, total uint64) (usual, large uint64, careful bool) {
	n := len(most)
	usual, large = min(guess, total/4), min(guess, total/2)
	if n < enough {
		return usual, large, true
	}
	most = slices.Sorted(slices.Values(most))
	usual = min(most[(3*n+3)/4-1], total/2)
	seen := min(most[(19*n+19)/20-1], total/2)
	if n < 20*enough || (room{total: total}).reserve() < gib {
		return usual, max(large, seen), true
	}
	return usual, seen, false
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
//   - Of those never measured, this one or a running one, some may turn out large (surprise).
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
	// One whose size is known is no surprise itself: beside it the largest of the others is enough.
	r.careful = r.careful && !me.Known
	more := growth(now) + me.Need + surprise(append(now, me), r)
	if !r.carries(more) {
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

// surprise is how much larger than planned a step never measured may get. That is held back for one of
// them, however many run, and where that is not safe a fifth of it for each other one.
func surprise(all []step, r room) uint64 {
	most, sum := uint64(0), uint64(0)
	for _, s := range all {
		if !s.Known {
			more := r.large - min(r.large, s.plan(time.Now()))
			most, sum = max(most, more), sum+more
		}
	}
	if r.careful {
		most += (sum - most) / 5
	}
	return most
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
