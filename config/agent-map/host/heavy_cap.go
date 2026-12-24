package main

import (
	"fmt"
	"os"
	"slices"
	"strconv"
	"sync"
	"time"
)

// Free memory on the computer means that every step goes on, also one that outgrew its plan by a
// lot. It is ended when memory really runs out (room.out), so that it goes and not the app or an
// agent. follow looks about five times a second, on every system the same way, and the one that
// outgrew its plan the most, or is about to, ends itself.
//   - Linux with systemd: a scope of its own, which may take the whole computer but for the last of
//     the reserve. The kernel keeps that, for a step that is faster than the looks.
//   - Windows: a job object with the same limit. Windows counts what is asked for, also when it is
//     never used.
//   - Mac, and Linux without systemd: only the looks.
// If the kernel of Linux has to choose first, it takes a step before the app and the agents (firstToGo).
// A limit the caller gave with its own systemd-run is a scope of its own, which this one leaves alone.

// ownLimit is what DIRECTOR_HEAVY_LIMIT_MB says, 0 for nothing. It holds also while memory is free.
// Read once: it is asked for at every look, and under test Go writes down every reading.
var ownLimit = sync.OnceValue(limitSaid)

func limitSaid() uint64 {
	own, err := strconv.ParseUint(os.Getenv("DIRECTOR_HEAVY_LIMIT_MB"), 10, 32)
	if err != nil {
		return 0
	}
	return own << 20
}

// stepLimit is the most a step may ever take.
func stepLimit(r room) uint64 {
	limit := r.total - r.reserve()/2
	if own := ownLimit(); own > 0 {
		limit = min(limit, own)
	}
	return limit
}

// looks is the time between two looks, unless measuring takes long (follow).
const looks = 200 * time.Millisecond

// The next one ends when the one before it did not bring memory back in this time.
const nextToGo = 5 * time.Second

// outgrown is how much a running step takes beyond its place in the plan.
func (s step) outgrown() uint64 { return s.Memory - min(s.Memory, s.Need) }

// ahead is what it will have outgrown its plan by in ten seconds: a small one that runs away goes before
// a large one that is calm. One that stays inside its plan has no speed (follow).
func (s step) ahead() uint64 { return s.outgrown() + 10*s.Fast }

// goesAfter is who of the others ends before me when memory runs out: those that outgrew their plan
// by more, or soon will. One that stays inside it never goes.
func (s step) goesAfter(all []step) (first []int64) {
	for _, o := range all {
		if o.Began > 0 && o.Place != s.Place &&
			(o.ahead() > s.ahead() || (o.ahead() == s.ahead() && o.Place > s.Place)) {
			first = append(first, o.Place)
		}
	}
	return first
}

// highBefore is the most it had taken so long before the last look, or at the look before that when it
// is longer ago.
func highBefore(last []sizeAt, ago time.Duration) uint64 {
	now := last[len(last)-1].at
	for i := len(last) - 2; i > 0; i-- {
		if now.Sub(last[i].at) >= ago {
			return last[i].high
		}
	}
	return last[0].high
}

// coming is what a step takes until the guard can act, if it goes on as it did. Only what is more than
// it ever had and more than its plan: a build that comes back to its highest is not growing, and what
// was planned for is no surprise.
//   - It took nothing new in two looks: it has stopped. One that grows in bursts rests for less.
//   - It began to grow within the last second: that may be a jump which stops by itself. Only as much as
//     it took in the last two looks, and never so much that it ends while the reserve is free.
//   - It goes on for longer: as much as in the last second.
func coming(last []sizeAt, need, reserve uint64) uint64 {
	if len(last) < 2 || last[len(last)-1].high == last[max(0, len(last)-3)].high {
		return 0
	}
	now, second := last[len(last)-1].high, highBefore(last, time.Second)
	then, most := second, now
	if 2*(second-highBefore(last, 2*time.Second)) < now-second {
		then, most = highBefore(last, 2*looks), reserve/2
	}
	return min(most, now-min(now, max(then, need)))
}

// guard is what a running step remembers while memory runs out: since when, and who goes before it.
type guard struct {
	short time.Time
	first []int64
}

// goes tells at each look that finds memory short whether it is my turn to end: at the second look,
// and five seconds later for each one before me. When one of those is gone, what it held needs time to
// come back, so the five seconds start again, also when it was gone (left) before I found memory short.
// One that I only outgrew gave nothing back. When I am too fast to wait for that (room.tooFast), I do
// not, also when I began to and became fast later.
func (g *guard) goes(me step, all []step, left time.Time, fast bool, at time.Time) bool {
	before := g.first
	g.first = me.goesAfter(all)
	if g.short.IsZero() {
		g.short = at
		if back := left.Add(nextToGo); !fast && back.After(at) && !left.After(at) {
			g.short = back
		}
		return false
	}
	if fast {
		if g.short.After(at) {
			g.short = at
		}
	} else if slices.ContainsFunc(before, func(place int64) bool {
		return !slices.ContainsFunc(all, func(s step) bool { return s.Place == place })
	}) {
		g.short = at.Add(nextToGo)
	}
	return at.Sub(g.short) >= time.Duration(len(g.first))*nextToGo
}

// ranOut is set when the looks ended the step because memory ran out.
var ranOut bool

// stopped is what a step says that was ended, and what is kept for its next turn: it takes more
// than it had, nobody knows how much, so it then waits until there is more room.
func (q *queue) stopped(limit uint64) int {
	why := fmt.Sprintf("this step used more than %s of memory, the limit it was given", gb(limit))
	if ranOut || ownLimit() == 0 {
		why = "this computer ran out of memory, and this step had outgrown its plan the most"
		if limit = 0; q != nil {
			limit = q.me.High
			why += fmt.Sprintf(" (it used %s)", gb(limit))
		}
	}
	fmt.Fprintf(os.Stderr, "Stopped: %s. Everything else is untouched.\n", why)
	if q != nil {
		q.me.High, q.cut = max(q.me.High, min(2*limit, max(limit, readRoom().total/2))), true
	}
	return 137
}
