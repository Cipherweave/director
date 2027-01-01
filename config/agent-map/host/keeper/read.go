package keeper

import (
	"fmt"
	"time"
)

// ReaderFuncs is a Reader made of two functions: the pipe to the Windows half supplies its reading so.
type ReaderFuncs struct{ All, Fast func() (Reading, error) }

func (f ReaderFuncs) Read() (Reading, error)  { return f.All() }
func (f ReaderFuncs) Quick() (Reading, error) { return f.Fast() }

// NewReader uses local counters. On WSL, windows must read from the existing
// Windows half with a bounded deadline.
func NewReader(windows Reader) Reader {
	return ReaderFuncs{
		All:  func() (Reading, error) { return readNative(windows, false) },
		Fast: func() (Reading, error) { return readNative(windows, true) },
	}
}

// JoinWindows keeps host physical, host commit, and guest memory separate. What WSL holds may be
// missing: Windows names that program and may name it anew, and nobody must wait for that.
func JoinWindows(local, host Reading) (Reading, error) {
	for _, limit := range []Limit{Physical, Commit} {
		free, hasFree := host.Free[limit]
		total := host.Total[limit]
		if !hasFree || total == 0 || free > total {
			return Reading{}, fmt.Errorf("%w: incomplete %s counters", ErrNoWindows, limit)
		}
	}
	free, ok := local.Free[Local]
	total, hasTotal := local.Total[Local]
	if !ok || !hasTotal || free > total || local.GuestMost == 0 || local.At.IsZero() {
		return Reading{}, fmt.Errorf("incomplete WSL memory counters")
	}
	holds := Memory{}
	for _, limit := range []Limit{Physical, Commit} {
		if n, ok := host.GuestHolds[limit]; ok {
			holds[limit] = n
		}
	}
	return Reading{
		At:         local.At,
		Free:       Memory{Local: free, Physical: host.Free[Physical], Commit: host.Free[Commit]},
		Total:      Memory{Local: local.Total[Local], Physical: host.Total[Physical], Commit: host.Total[Commit]},
		GuestHolds: holds,
		GuestMost:  local.GuestMost,
		GuestOwn:   local.GuestOwn,
	}, nil
}

// ReadingTime is boot-clock time on a synthetic epoch for duration comparisons.
// Persist wall time separately for display.
func ReadingTime() (time.Time, error) {
	seconds, nanos, err := bootClock()
	if err != nil {
		return time.Time{}, fmt.Errorf("read sleep-aware clock: %w", err)
	}
	return time.Unix(seconds, nanos).UTC(), nil
}

// darwinMemory takes the share the system itself calls available. Free pages alone say nothing: a Mac
// keeps them near zero and fills the rest with files it can drop at once.
func darwinMemory(percent, total uint64) (Reading, error) {
	if total == 0 || percent > 100 {
		return Reading{}, fmt.Errorf("invalid macOS memory counters")
	}
	return Reading{Free: Memory{Local: total / 100 * percent}, Total: Memory{Local: total}}, nil
}
