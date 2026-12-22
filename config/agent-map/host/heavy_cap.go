package main

import (
	"fmt"
	"os"
	"strconv"
)

// Every heavy step gets a memory limit, so that one that runs away ends alone and does not take the
// app and the agents with it. The rule is stepLimit, how it is kept depends on the system:
//   - Linux and Ubuntu on Windows, with systemd: a scope of its own. The kernel keeps the limit, and
//     nothing can grow past it.
//   - Linux without that: the step is measured about five times a second and ended when it is over.
//     It can pass the limit for a moment, and one that is fast enough can still fill the memory.
//   - Windows: a job object. Windows counts what is asked for there, also when it is never used.
//   - Mac: the system has no limit for a group of programs, so only the measuring is possible there.
// A step that leaves its scope on purpose (its own systemd-run) is still found by the measuring.

// The smallest limit: with less, hardly any build starts.
const smallest = gib

// stepLimit is the most memory a step may take, decided when it starts.
//   - Never more than half of the memory: 4 GB of 8, 8 GB of 16, 16 GB of 32.
//   - Never more than is free then, less 0.7 GB: 8 GB with 3 GB free gives 2.3 GB. What the steps
//     beside it may still take is not free.
//   - But what it took before and an eighth more, if that much is free, and never below 1 GB.
func stepLimit(need uint64, r room, beside []step) uint64 {
	left := int64(r.free) - int64(least)
	for _, s := range beside {
		if s.Began > 0 && s.Limit > s.Memory {
			left -= int64(s.Limit - s.Memory)
		}
	}
	limit := min(r.total/2, max(uint64(max(left, 0)), min(need+need/8, r.free), smallest))
	// In MB, for tests. It can only make the limit smaller.
	if own, err := strconv.ParseUint(os.Getenv("DIRECTOR_HEAVY_LIMIT_MB"), 10, 32); err == nil && own > 0 {
		limit = min(limit, own<<20)
	}
	return limit
}

// stopped is what a step over its limit says, and what is kept for its next turn: it takes more
// than this, nobody knows how much, so it then waits until there is room for a larger limit.
func (q *queue) stopped(limit uint64) int {
	fmt.Fprintf(os.Stderr, "Stopped: this step used more than %s of memory, the most it could have on this computer now. Everything else is untouched.\n", gb(limit))
	if q != nil {
		q.me.High, q.cut = max(q.me.High, min(2*limit, max(limit, readRoom().total/2))), true
	}
	return 137
}
