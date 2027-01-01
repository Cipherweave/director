package keeper

import (
	"context"
	"errors"
	"fmt"
	"os"
	"testing"
	"time"
)

type runUncertainGroups struct {
	Groups
	findErr error
	calls   int
}

func (g *runUncertainGroups) Find(Identity) (Group, error) {
	g.calls++
	return nil, g.findErr
}

func TestRunCleanUncertainRows(t *testing.T) {
	for _, state := range []State{Waiting, Starting, Running, Stopping, Recovering} {
		t.Run(string(state), func(t *testing.T) {
			s, k := newRunSim(t)
			s.now = time.Unix(0, 48*int64(time.Hour))
			groups := &runUncertainGroups{findErr: errGroupUncertain}
			k.groups = groups
			for i := range 200 {
				id := fmt.Sprintf("dead-%d", i)
				var identity *Identity
				if state == Running || state == Stopping || state == Recovering {
					identity = &Identity{Name: id, How: "mark"}
				}
				s.dead(id, state, identity)
				if identity != nil {
					seen := s.rows[id]
					seen.Row.Loose = true
					s.rows[id] = seen
				}
			}
			if err := k.Clean(context.Background()); err != nil {
				t.Errorf("first cleanup: %v", err)
			}
			if state == Waiting && (groups.calls != 0 || len(s.rows) != 0) {
				t.Errorf("waiting rows caused %d searches and left %d rows", groups.calls, len(s.rows))
			}
			rows, _ := s.Rows()
			ask := Row{ID: "new", Side: Unix, Expected: Memory{Local: MB}}
			reading, _ := s.Read()
			if answer := k.rules.Decide(ask, rows, reading); !answer.Yes {
				t.Errorf("dead rows blocked admission: %+v", answer)
			}
			s.now = s.now.Add(23 * time.Hour)
			if err := k.Clean(context.Background()); err != nil {
				t.Errorf("23 hour cleanup: %v", err)
			}
			if state != Waiting && len(s.rows) != 200 {
				t.Errorf("uncertain rows disappeared before 24 hours: %d", len(s.rows))
			}
			s.now = s.now.Add(time.Hour)
			if err := k.Clean(context.Background()); err != nil || len(s.rows) != 0 {
				t.Fatalf("after 24 hours: %d rows, %v", len(s.rows), err)
			}
		})
	}
}

func TestRunCleanLooseGoneOrEarlierBoot(t *testing.T) {
	for _, findErr := range []error{ErrGone, errGroupUncertain} {
		t.Run(findErr.Error(), func(t *testing.T) {
			s, k := newRunSim(t)
			groups := &runUncertainGroups{findErr: errGroupUncertain}
			k.groups = groups
			s.dead("loose", Running, &Identity{Name: "loose", How: "mark"})
			seen := s.rows["loose"]
			seen.Row.Loose = true
			s.rows["loose"] = seen
			if err := k.Clean(context.Background()); err != nil || len(s.rows) != 1 {
				t.Fatalf("first cleanup: %d rows: %v", len(s.rows), err)
			}
			groups.findErr = findErr
			if errors.Is(findErr, errGroupUncertain) {
				s.now = s.now.Add(-time.Second)
			}
			if err := k.Clean(context.Background()); err != nil || len(s.rows) != 0 {
				t.Fatalf("second cleanup: %d rows: %v", len(s.rows), err)
			}
		})
	}
}

func TestRunPublishesGroupNote(t *testing.T) {
	s, k := newRunSim(t)
	s.groupNote = "started without a group of its own"
	s.onStart = func(*runSimGroup) {
		if row := s.rows["job"].Row; row.State != Starting || row.Note != s.groupNote {
			t.Errorf("starting row lost the group note: %+v", row)
		}
	}
	s.onWait = func() {
		if row := s.rows["job"].Row; row.State != Running || row.Note != s.groupNote {
			t.Errorf("running row lost the group note: %+v", row)
		}
		s.groups["job"].done <- runExit{}
	}
	if result, err := s.job(context.Background(), k, runRequest()); err != nil || result.End != Finished {
		t.Fatalf("result %+v, error %v", result, err)
	}
}

func TestCleanTornRecordAges(t *testing.T) {
	d := testFolder(t)
	if err := os.WriteFile(d.rowPath("broken"), []byte("{"), 0600); err != nil {
		t.Fatal(err)
	}
	k := New(Parts{Folder: d, Groups: &runUncertainGroups{findErr: errGroupUncertain}, Clock: runFixedClock{at: time.Unix(10, 0)}})
	if err := k.Clean(context.Background()); err != nil {
		t.Fatal(err)
	}
	rows, err := d.Rows()
	if err != nil || len(rows) != 1 || rows[0].Unsure || rows[0].Row.ID != "broken" ||
		rows[0].Row.Side == "" || !rows[0].Row.RecoveryAt.Equal(time.Unix(10, 0)) {
		t.Fatalf("invalid recovery record: %+v, %v", rows, err)
	}
	k.clock = runFixedClock{at: time.Unix(10, 0).Add(25 * time.Hour)}
	if err := k.Clean(context.Background()); err != nil {
		t.Fatal(err)
	}
	rows, err = d.Rows()
	if err != nil {
		t.Fatal(err)
	}
	ask := Row{ID: "next", Side: Unix, Expected: Memory{Local: MB}}
	answer := MemoryRules{}.Decide(ask, rows, Reading{Free: Memory{Local: KeepFree + 10*MB}, Total: Memory{Local: KeepFree + 10*MB}})
	if !answer.Yes || len(rows) != 0 {
		t.Fatalf("dead corrupt row still blocks admission after 25 simulated hours: rows=%d unsure=%v answer=%+v", len(rows), len(rows) > 0 && rows[0].Unsure, answer)
	}
}
