package keeper

import (
	"context"
	"errors"
	"testing"
	"time"
)

func TestRunHeldSubtractsLiveNestedRows(t *testing.T) {
	rows := []Seen{
		{Alive: true, Row: Row{ID: "child", Inside: "outer", Held: Memory{Commit: 200 * MB, Physical: 200 * MB}}},
		{Row: Row{ID: "dead", Inside: "outer", Held: Memory{Commit: 200 * MB}}},
		{Alive: true, Row: Row{ID: "unrelated", Held: Memory{Commit: 200 * MB}}},
	}
	got := runExclusiveHeld("outer", Memory{Commit: 300 * MB, Physical: 300 * MB}, rows)
	if got[Commit] != 100*MB || got[Physical] != 100*MB {
		t.Fatalf("outer held=%v, child held=%v", got, rows[0].Row.Held)
	}
}

type runNestedLaunch struct{ staged bool }

func (l *runNestedLaunch) Stage(Group) (func() error, error) {
	return func() error { l.staged = true; return nil }, nil
}
func (l *runNestedLaunch) Wait() (int, error) { return 17, nil }
func (l *runNestedLaunch) Kill() error        { return nil }

func TestRunNestedBuildSkipsAdmission(t *testing.T) {
	t.Setenv("DIRECTOR_KEEPER_PARENT", "outer")
	s, k := newRunSim(t)
	k.waitCommand = runLaunchWait
	s.rows["outer"] = Seen{Alive: true, Row: Row{ID: "outer", Kind: Build, State: Running}}
	launch := &runNestedLaunch{}
	result, err := k.Run(context.Background(), runRequest(), launch)
	if err != nil || result.End != Finished || result.ExitCode != 17 || !launch.staged || len(s.rows) != 1 || len(s.answers) != 0 {
		t.Fatalf("result %+v, err %v, stages %v, rows %v, answers %v", result, err, launch.staged, s.rows, s.answers)
	}
}

// The first look comes before the link to Windows is open, or while the outer keeper writes its row.
func TestRunNestedBuildLooksAgainForItsOuter(t *testing.T) {
	for _, first := range []string{"offline", "unsure", "starting"} {
		t.Run(first, func(t *testing.T) {
			t.Setenv(KeeperParentEnv, "outer")
			s, k := newRunSim(t)
			k.waitCommand = runLaunchWait
			good := Seen{Alive: true, Row: Row{ID: "outer", Kind: Build, State: Running}}
			s.rows["outer"] = good
			switch first {
			case "offline":
				s.offline = true
			case "unsure":
				s.rows["outer"] = Seen{Alive: true, Unsure: true, Row: Row{ID: "outer"}}
			case "starting":
				s.rows["outer"] = Seen{Alive: true, Row: Row{ID: "outer", Kind: Build, State: Starting}}
			}
			began := s.now
			s.onWait = func() {
				if s.now.Sub(began) >= 400*time.Millisecond {
					s.offline, s.rows["outer"] = false, good
				}
			}
			launch := &runNestedLaunch{}
			result, err := k.Run(context.Background(), runRequest(), launch)
			if err != nil || result.End != Finished || !launch.staged || len(s.rows) != 1 || len(s.answers) != 0 || len(result.Beside) != 0 {
				t.Fatalf("result %+v, err %v, stages %v, rows %v, answers %v", result, err, launch.staged, s.rows, s.answers)
			}
		})
	}
}

func TestRunDeadParentBuildAsks(t *testing.T) {
	t.Setenv(KeeperParentEnv, "outer")
	s, k := newRunSim(t)
	s.dead("outer", Running, nil)
	s.rows["outer"] = Seen{Row: Row{ID: "outer", State: Running, Kind: Build, Side: Unix, Expected: Memory{Local: MB}}}
	s.endsOnTick()
	result, err := s.job(context.Background(), k, runRequest())
	if err != nil || result.End != Finished || !s.answers["job"].Yes {
		t.Fatalf("result %+v, error %v, answers %v", result, err, s.answers)
	}
}

func TestRunInnerBrakeLeavesOuterRunning(t *testing.T) {
	s, k := newRunSim(t)
	s.free = BrakeAt - 1
	outer := runJob{k: k, row: Row{ID: "chat", Kind: Agent, Side: Unix, State: Running, Held: Memory{Local: 100 * MB}}}
	inner := runJob{k: k, row: Row{ID: "build", Kind: Build, Side: Unix, State: Running, Inside: "chat", Held: Memory{Local: 200 * MB}}}
	outer.file, _ = s.Hold(outer.row)
	inner.file, _ = s.Hold(inner.row)
	first := Reading{At: s.now.Add(-BrakeApart), Free: Memory{Local: s.free}}
	firstInner := first
	var nextOuter, nextInner time.Time
	if stop, err := outer.brake(context.Background(), s.now, &first, &nextOuter); stop || err != nil {
		t.Fatalf("outer stop %v, error %v", stop, err)
	}
	if stop, err := inner.brake(context.Background(), s.now, &firstInner, &nextInner); !stop || err != nil {
		t.Fatalf("inner stop %v, error %v", stop, err)
	}
	if s.rows["chat"].Row.State != Running || s.rows["build"].Row.State != Stopping {
		t.Fatalf("rows %+v", s.rows)
	}
}

func TestRunWaitingBuildExitsWhenRequesterVanishes(t *testing.T) {
	t.Setenv(KeeperParentEnv, "chat")
	s, k := newRunSim(t)
	s.free = KeepFree
	s.rows["chat"] = Seen{Alive: true, Row: Row{ID: "chat", Kind: Agent, Side: Unix, State: Running, Expected: Memory{Local: MB}}}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	s.onWait = func() {
		delete(s.rows, "chat")
		if s.now.After(time.Unix(10, 0).Add(time.Second)) {
			cancel()
		}
	}
	result, err := s.job(ctx, k, runRequest())
	if result.End != Interrupted || !errors.Is(err, errDuplicateInterrupted) || s.starts != 0 {
		t.Fatalf("requester left: result=%+v err=%v starts=%d", result, err, s.starts)
	}
}
