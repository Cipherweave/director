package keeper

import (
	"context"
	"errors"
	"fmt"
	"testing"
	"time"
)

type runAdmissionFake struct {
	Folder
	File
	row           Row
	first         Answer
	found, locked bool
	calls         []string
	fail          string
}

func (f *runAdmissionFake) call(name string) error {
	f.calls = append(f.calls, name)
	if name == f.fail {
		return fmt.Errorf("injected %s failure", name)
	}
	return nil
}

func (f *runAdmissionFake) Lock(context.Context, File, func(Row)) (func() error, error) {
	if err := f.call("lock"); err != nil {
		return nil, err
	}
	f.locked = true
	return func() error { f.locked = false; return nil }, nil
}

func (f *runAdmissionFake) Rows() ([]Seen, error) {
	return []Seen{{Row: f.row, Alive: true}}, f.call("rows")
}

func (f *runAdmissionFake) Read() (Reading, error) {
	return Reading{
		At:    f.row.Asked,
		Free:  Memory{Local: KeepFree + MB},
		Total: Memory{Local: KeepFree + MB},
	}, f.call("read")
}

func (f *runAdmissionFake) Write(row Row) error {
	if err := f.call("write"); err != nil {
		return err
	}
	f.row = row
	return nil
}

func (f *runAdmissionFake) Remembered(string) (Answer, bool, error) {
	return f.first, f.found, f.call("remembered")
}

func (f *runAdmissionFake) Remember(_ string, answer Answer) error {
	if f.row.State != Starting || !f.locked {
		return errors.New("reservation must be visible while recording a yes")
	}
	if err := f.call("remember"); err != nil {
		return err
	}
	f.first, f.found = answer, true
	return nil
}

type runFixedClock struct {
	RunClock
	at time.Time
}

func (c runFixedClock) Now() time.Time { return c.at }

func TestRunAdmissionOrderAndReplay(t *testing.T) {
	row := Row{ID: "one", State: Waiting, Asked: time.Unix(10, 0), Side: Unix, Expected: Memory{Local: MB}}
	f := &runAdmissionFake{row: row}
	k := New(Parts{Folder: f, Reader: f, Rules: MemoryRules{}, Clock: runFixedClock{at: row.Asked}})
	result, err := k.admit(context.Background(), f, &row, nil, false)
	if err != nil || !result.answer.Yes || row.State != Starting || f.locked {
		t.Fatalf("admission %+v, row %+v, locked %v, error %v", result, row, f.locked, err)
	}
	if got := fmt.Sprint(f.calls); got != "[lock remembered rows read write remember]" {
		t.Fatal(got)
	}
	f.calls = nil
	result, err = k.admit(context.Background(), f, &row, nil, false)
	if err != nil || !result.repeated || !result.answer.Yes || f.locked {
		t.Fatalf("replay %+v, locked %v, error %v", result, f.locked, err)
	}
	if got := fmt.Sprint(f.calls); got != "[lock remembered]" {
		t.Fatal(got)
	}
}

func TestRunAdmissionFaults(t *testing.T) {
	for _, failure := range []string{"lock", "remembered", "rows", "read", "write", "remember"} {
		t.Run(failure, func(t *testing.T) {
			row := Row{ID: "one", State: Waiting, Asked: time.Unix(10, 0), Side: Unix, Expected: Memory{Local: MB}}
			f := &runAdmissionFake{row: row, fail: failure}
			k := New(Parts{Folder: f, Reader: f, Rules: MemoryRules{}, Clock: runFixedClock{at: row.Asked}})
			if _, err := k.admit(context.Background(), f, &row, nil, false); err == nil || f.locked || f.found {
				t.Fatalf("error %v, locked %v, answer recorded %v", err, f.locked, f.found)
			}
			if (row.State == Starting) != (failure == "remember") {
				t.Fatalf("state %q after %s", row.State, failure)
			}
		})
	}
}

func TestRunTransitions(t *testing.T) {
	states := []State{"", Waiting, Starting, Running, Stopping, Recovering, runGone}
	valid := []string{" waiting", " recovering", "waiting starting", "waiting stopping", "waiting recovering", "waiting gone",
		"starting waiting", "starting running", "starting stopping", "starting recovering", "running stopping",
		"running recovering", "stopping recovering", "stopping gone", "recovering gone"}
	expected := make(map[string]bool)
	for _, edge := range valid {
		expected[edge] = true
	}
	for _, from := range states {
		for _, to := range states {
			row, err := runTransition(Row{State: from}, to)
			if expected[string(from)+" "+string(to)] {
				if err != nil || row.State != to || row.Since.IsZero() {
					t.Fatalf("%q to %q: %+v, %v", from, to, row, err)
				}
			} else if err == nil || row.State != from {
				t.Fatalf("accepted %q to %q", from, to)
			}
		}
	}
}

func (f *runAdmissionFake) Quick() (Reading, error) { return f.Read() }

func TestRunSinceUsesWallTime(t *testing.T) {
	before := time.Now()
	row, err := runTransition(Row{}, Waiting)
	if err != nil || row.Since.Before(before) || row.Since.After(time.Now()) {
		t.Fatalf("waiting Since %v is outside the wall time interval: %v", row.Since, err)
	}
}
