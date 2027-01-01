package keeper

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"sync"
	"time"
)

// Linux replaces this launcher to register keeper-owned children before a group scan.
var groupStartKeeperChild = (*exec.Cmd).Start

// WindowsGateMode is the program that holds a build back until it is in its job. It stays beside the
// build and is no work of its own.
const WindowsGateMode = "--director-internal-keeper-windows-gate"

func groupRunKeeperChild(cmd *exec.Cmd) error {
	if err := groupStartKeeperChild(cmd); err != nil {
		return err
	}
	return cmd.Wait()
}

type processGroups struct{}

// NewGroups provides the containment mechanisms of the current operating system.
func NewGroups() Groups { return processGroups{} }

var groupID = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$`)

type processGroup struct {
	mu                      sync.Mutex
	id                      Identity
	backend                 groupBackend
	started, closed, ending bool
	release                 func(bool) error
	forceAt                 time.Time
}

type groupBackend interface {
	start(*exec.Cmd) (func(bool) error, error)
	held() (Memory, error)
	empty() (bool, error)
	stop(force bool) error
	close() error
}

var _ Group = (*processGroup)(nil)

func (g *processGroup) Identity() Identity { return g.id }

// Note is the row message for a group without OS containment.
func (g *processGroup) Note() string {
	if !g.id.Certain {
		return "started without a group of its own"
	}
	return ""
}

func (g *processGroup) Start(cmd *exec.Cmd) (func() error, error) {
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.started || g.closed || g.ending {
		return nil, errors.New("group cannot start another command")
	}
	if cmd.Err != nil {
		return nil, cmd.Err
	}
	if cmd.Process != nil {
		return nil, errors.New("command already started")
	}
	path := cmd.Path
	if !filepath.IsAbs(path) && cmd.Dir != "" {
		path = filepath.Join(cmd.Dir, path)
	}
	if _, err := os.Stat(path); err != nil {
		return nil, &os.PathError{Op: "fork/exec", Path: cmd.Path, Err: groupUnderlying(err)}
	}
	release, err := g.backend.start(cmd)
	if err != nil {
		return nil, err
	}
	g.release, g.started = release, true
	return func() error {
		g.mu.Lock()
		defer g.mu.Unlock()
		if g.release == nil {
			return errors.New("command gate already closed")
		}
		return g.releaseGate(true)
	}, nil
}

func groupUnderlying(err error) error {
	var pathError *os.PathError
	if errors.As(err, &pathError) {
		return pathError.Err
	}
	return err
}

func (g *processGroup) releaseGate(run bool) error {
	if g.release == nil {
		return nil
	}
	release := g.release
	g.release = nil
	return release(run)
}

func (g *processGroup) Held() (Memory, error) {
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.closed {
		return nil, ErrGone
	}
	return g.backend.held()
}

func (g *processGroup) Empty() (bool, error) {
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.closed {
		return false, ErrGone
	}
	return g.backend.empty()
}

func (g *processGroup) End(ctx context.Context) error {
	tick := time.NewTicker(20 * time.Millisecond)
	defer tick.Stop()
	// A look that fails is done again: a process can end at that very moment, and the caller kills
	// the program at once when this gives up.
	var failed error
	for {
		if err := ctx.Err(); err != nil {
			return errors.Join(err, failed)
		}
		empty, err := g.endStep()
		if empty || errors.Is(err, ErrGone) || errors.Is(err, errGroupUncertain) {
			return err
		}
		failed = err
		select {
		case <-ctx.Done():
		case <-tick.C:
		}
	}
}

func (g *processGroup) endStep() (bool, error) {
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.closed {
		return false, ErrGone
	}
	if !g.ending {
		g.forceAt = time.Now().Add(Politely)
	}
	g.ending = true
	if err := g.releaseGate(false); err != nil {
		return false, err
	}
	empty, err := g.backend.empty()
	if err != nil || empty {
		return empty, err
	}
	return false, g.backend.stop(!time.Now().Before(g.forceAt))
}

func (g *processGroup) Close() error {
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.closed {
		return nil
	}
	g.closed = true
	return errors.Join(g.releaseGate(false), g.backend.close())
}

func groupBadID(id string) error { return fmt.Errorf("invalid group id %q", id) }

var errGroupUncertain = errors.New("group cannot be verified after keeper exit")
var errGroupMemoryUnavailable = errors.New("whole-group memory accounting unavailable")
