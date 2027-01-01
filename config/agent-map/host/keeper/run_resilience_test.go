package keeper

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"testing"
	"time"
)

func TestRunSurvivesRepeatedWatchFaults(t *testing.T) {
	for _, name := range []string{"held", "write running", "rows", "lock", "quick", "untimed", "hold"} {
		for _, count := range []int{50, -1} {
			t.Run(fmt.Sprintf("%s/%d", name, count), func(t *testing.T) {
				s, k := newRunSim(t)
				req := runRequest()
				if name == "hold" {
					req.Kind, req.Manual = Agent, true
					s.offline = true
				}
				failures := 0
				s.onStart = func(*runSimGroup) {
					s.offline = false
					if name == "rows" || name == "lock" {
						s.free = BrakeAt - 1
						s.rows["other"] = Seen{Alive: true, Row: Row{ID: "other", State: Running, Kind: Build, Side: Unix, Held: Memory{Local: 200 * MB}}}
					}
					s.fault = func(call string) error {
						if call == name && (count < 0 || failures < count) {
							failures++
							return errors.New("watch fault")
						}
						return nil
					}
					s.untimed = func() bool {
						if name == "untimed" && (count < 0 || failures < count) {
							failures++
							return true
						}
						return false
					}
				}
				s.onWait = func() {
					if s.starts == 0 {
						return
					}
					if failures >= 51 || count == 50 && failures == 50 && s.now.Sub(time.Unix(10, 0)) > 55*time.Second {
						s.groups["job"].done <- runExit{}
					}
					if s.now.Sub(time.Unix(10, 0)) > 2*time.Minute {
						t.Fatal("job never completed its fault exercise")
					}
				}
				result, err := s.job(context.Background(), k, req)
				if err != nil || result.End != Finished || result.ExitCode != 0 || failures < 50 {
					t.Fatalf("result %+v, error %v, faults %d", result, err, failures)
				}
			})
		}
	}
}

// One look that fails is over with the next good one. The note of it stood at every chat until its end.
func TestRunFaultNoteGoesAgain(t *testing.T) {
	for _, before := range []string{"", "Shares its group"} {
		t.Run(before, func(t *testing.T) {
			s, k := newRunSim(t)
			s.groupNote = before
			var started time.Time
			after := func() time.Duration { return s.now.Sub(started) }
			s.onStart = func(*runSimGroup) { started = s.now }
			s.fault = func(call string) error {
				if s.starts > 0 && call == "held" && after() >= 5*time.Second && after() < 12*time.Second {
					return errors.New("late")
				}
				return nil
			}
			notes := map[time.Duration]string{}
			s.onWait = func() {
				if s.starts == 0 {
					return
				}
				notes[after()] = s.rows["job"].Row.Note
				if after() >= 20*time.Second {
					s.groups["job"].done <- runExit{}
				}
			}
			var told []string
			req := runRequest()
			req.Fault = func(kind string, err error) { told = append(told, kind+": "+err.Error()) }
			if result, err := s.job(context.Background(), k, req); err != nil || result.End != Finished {
				t.Fatalf("result %+v, error %v", result, err)
			}
			if len(told) != 1 || told[0] != "measure: measure running group: late" {
				t.Errorf("told %q", told)
			}
			for at, note := range notes {
				want := before
				if at >= 6*time.Second && at < 12*time.Second {
					want = monitoringNote
				} else if at >= 5*time.Second && at < 16*time.Second {
					continue
				}
				if note != want {
					t.Errorf("after %v: %q, want %q", at, note, want)
				}
			}
		})
	}
}

func TestRunFinishedWithCloseFailure(t *testing.T) {
	for _, code := range []int{0, 17} {
		t.Run(fmt.Sprint(code), func(t *testing.T) {
			s, k := newRunSim(t)
			s.onStart = func(group *runSimGroup) { group.done <- runExit{code: code} }
			s.fault = func(name string) error {
				if name == "close row" || name == "record" {
					return errors.New(name)
				}
				return nil
			}
			result, err := s.job(context.Background(), k, runRequest())
			if err != nil || result.End != Finished || result.ExitCode != code || len(result.Beside) != 1 ||
				!strings.Contains(result.Beside[0].Error(), "close row") || !strings.Contains(result.Beside[0].Error(), "record peak memory") {
				t.Fatalf("result %+v, error %v", result, err)
			}
		})
	}
}

func TestRunShortWaitSkipsLockAndKeepsSince(t *testing.T) {
	for i := range 30 {
		s, k := newRunSim(t)
		s.free = KeepFree
		ctx, cancel := context.WithCancel(context.Background())
		writes := 0
		var since time.Time
		s.fault = func(name string) error {
			if name == "write waiting" {
				writes++
				if since.IsZero() {
					since = s.rows["job"].Row.Since
				}
			}
			return nil
		}
		s.onWait = func() {
			if s.now.Sub(time.Unix(10, 0)) >= 4*time.Second {
				row := s.rows["job"].Row
				if row.Short != Local || !row.Since.Equal(since) {
					t.Errorf("keeper %d waiting row %+v", i, row)
				}
				cancel()
			}
		}
		_, _ = s.job(ctx, k, runRequest())
		cancel()
		for _, call := range s.steps {
			if call == "lock" || call == "read" {
				t.Fatalf("keeper %d: %s while known short", i, call)
			}
		}
		if writes < 4 || writes > 6 {
			t.Fatalf("keeper %d: %d waiting row writes in four seconds", i, writes)
		}
	}
}

func TestRunHealthyBrakeOnlyReadsQuick(t *testing.T) {
	s, k := newRunSim(t)
	j := runJob{k: k, row: Row{ID: "job", State: Running}}
	var first Reading
	var next time.Time
	for range 8 {
		if stop, err := j.brake(context.Background(), s.now, &first, &next); stop || err != nil {
			t.Fatalf("stop %v error %v", stop, err)
		}
		s.now = s.now.Add(AskAgain)
	}
	if got := fmt.Sprint(s.steps); got != "[quick quick quick quick]" {
		t.Fatal(got)
	}
}

type runSlowRecovery struct {
	Folder
	Group
	Groups
	dead      Seen
	taken     bool
	started   chan time.Time
	finished  chan time.Time
	completed chan struct{}
}

func (f *runSlowRecovery) Rows() ([]Seen, error) {
	rows, err := f.Folder.Rows()
	select {
	case <-f.completed:
		return rows, err
	default:
		return append(rows, f.dead), err
	}
}

func (f *runSlowRecovery) Take(id string) (File, Row, error) {
	if id != f.dead.Row.ID || f.taken {
		return nil, Row{}, ErrGone
	}
	f.taken = true
	return f, f.dead.Row, nil
}

func (f *runSlowRecovery) Find(Identity) (Group, error) { return f, nil }
func (f *runSlowRecovery) Write(Row) error              { return nil }
func (f *runSlowRecovery) Close() error                 { return nil }
func (f *runSlowRecovery) Release() error               { return nil }
func (f *runSlowRecovery) Empty() (bool, error)         { return true, nil }
func (f *runSlowRecovery) End(context.Context) error {
	f.started <- time.Now()
	time.Sleep(5 * time.Second)
	f.finished <- time.Now()
	close(f.completed)
	return nil
}

func TestRunSlowRecoveryDoesNotDelayStart(t *testing.T) {
	s, k := newRunSim(t)
	f := &runSlowRecovery{
		Folder: s, Groups: s, dead: Seen{Row: Row{ID: "dead", State: Running, Side: Unix, Expected: Memory{Local: MB}}},
		started: make(chan time.Time, 1), finished: make(chan time.Time, 1), completed: make(chan struct{}),
	}
	k.folder, k.groups = f, f
	k.recoverAsync = func(work func()) { go work() }
	s.endsOnTick()
	var start time.Time
	s.onStart = func(*runSimGroup) {
		select {
		case <-f.started:
			start = time.Now()
		case <-time.After(time.Second):
			t.Fatal("recovery was not started")
		}
	}
	result, err := s.job(context.Background(), k, runRequest())
	if result.End != Finished || err != nil {
		t.Fatalf("%+v %v", result, err)
	}
	select {
	case recovered := <-f.finished:
		if !start.Before(recovered) {
			t.Fatalf("job started %v after recovery", start.Sub(recovered))
		}
	case <-time.After(6 * time.Second):
		t.Fatal("recovery did not finish")
	}
}

type runHeartbeatProbe struct {
	Folder
	File
	written chan Row
}

func (p *runHeartbeatProbe) Write(row Row) error {
	p.written <- row
	return nil
}

func (p *runHeartbeatProbe) Lock(ctx context.Context, _ File, _ func(Row)) (func() error, error) {
	<-ctx.Done()
	return nil, ctx.Err()
}

func TestRunWaitingLockRefreshesRow(t *testing.T) {
	p := &runHeartbeatProbe{written: make(chan Row, 8)}
	k := New(Parts{Folder: p})
	row := Row{State: Waiting, Since: time.Now(), Short: Local}
	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
	defer cancel()
	done := make(chan error, 1)
	go func() {
		_, err := k.lockAdmission(ctx, p, row, nil)
		done <- err
	}()
	for range 2 {
		select {
		case actual := <-p.written:
			if actual.State != Waiting || actual.Short != Local || !actual.Since.Equal(row.Since) {
				t.Errorf("waiting heartbeat changed row: %+v", actual)
			}
		case <-ctx.Done():
			t.Fatal("waiting row was not refreshed while the lock was held")
		}
	}
	cancel()
	if err := <-done; !errors.Is(err, context.Canceled) {
		t.Fatalf("lock returned %v", err)
	}
}
