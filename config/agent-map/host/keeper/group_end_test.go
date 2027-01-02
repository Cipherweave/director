package keeper

import (
	"context"
	"errors"
	"os/exec"
	"testing"
	"time"
)

var errFlakyLook = errors.New("identify group member 7: input/output error")

// flakyBackend is a group whose processes end a while after the polite signal, and whose first
// looks after it fail.
type flakyBackend struct {
	fails  int
	why    error
	told   time.Time
	forced bool
}

func (*flakyBackend) start(*exec.Cmd) (func(bool) error, error) { return nil, nil }
func (*flakyBackend) held() (Memory, error)                     { return nil, nil }
func (*flakyBackend) close() error                              { return nil }
func (b *flakyBackend) empty() (bool, error) {
	if !b.told.IsZero() && b.fails > 0 {
		b.fails--
		return false, b.why
	}
	return !b.told.IsZero() && time.Since(b.told) > 200*time.Millisecond, nil
}
func (b *flakyBackend) stop(force bool) error {
	b.forced = b.forced || force
	if b.told.IsZero() {
		b.told = time.Now()
	}
	return nil
}

// Seen on a Mac on 1 January 2027: one failed look at the processes, and the program of a chat was
// killed at once instead of getting its time to end. And one process that could not be read for a
// moment, perhaps of another program, and the end was called unproven at once.
func TestGroupEndSurvivesAFailedLook(t *testing.T) {
	for _, why := range []error{errFlakyLook, errGroupUncertain} {
		b := &flakyBackend{fails: 2, why: why}
		g := &processGroup{backend: b, started: true}
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		if err := g.End(ctx); err != nil || b.forced {
			t.Fatalf("%v: err=%v forced=%v", why, err, b.forced)
		}
		// One that never can be looked at says why, when the time is over.
		b = &flakyBackend{fails: 1 << 30, why: why}
		g = &processGroup{backend: b, started: true}
		short, stop := context.WithTimeout(context.Background(), 100*time.Millisecond)
		defer stop()
		if err := g.End(short); !errors.Is(err, context.DeadlineExceeded) || !errors.Is(err, why) {
			t.Fatalf("lasting failure: %v", err)
		}
	}
}

// endedGroup was seen empty by End, and the look after it finds one process it cannot read.
type endedGroup struct{ Group }

func (endedGroup) End(context.Context) error { return nil }
func (endedGroup) Empty() (bool, error)      { return false, errGroupUncertain }
func (endedGroup) Close() error              { return nil }

func TestRunEndTrustsACompleteEnd(t *testing.T) {
	if empty, err := runEnd(endedGroup{}); !empty || err != nil {
		t.Fatalf("empty=%v err=%v", empty, err)
	}
}
