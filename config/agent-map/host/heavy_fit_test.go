package main

import (
	"strings"
	"testing"
	"time"
)

// The rules alone, on made up rooms. The real processes are in heavy_linux_test.go.

func TestWhatMayRunTogether(t *testing.T) {
	now := time.Now().Unix()
	pc := room{free: 8 * gib, total: 10 * gib, cores: 16, busy: 1}
	with := func(change func(*room)) room { r := pc; change(&r); return r }
	long := step{Place: 1, Began: now, Known: true, Need: 2 * gib, Memory: 2 * gib, Cores: 8, Seconds: 1200, Name: "go test"}
	build := step{Place: 5, Known: true, Need: gib / 2, Cores: 10, Seconds: 2}
	test := step{Place: 3, Known: true, Need: gib, Cores: 8, Seconds: 600}
	fresh := step{Place: 4, Need: guess}
	runs := func(s step) step { s.Began = now; return s }
	at := func(s step, place int64) step { s.Place = place; return s }
	for _, c := range []struct {
		name  string
		me    step
		all   []step
		r     room
		alone time.Duration
		start bool
	}{
		{"nothing else", fresh, nil, pc, 0, true},
		{"an older one waits", fresh, []step{test}, pc, time.Hour, false},
		{"a guess does not fit", fresh, nil, with(func(r *room) { r.free = 3 * gib }), 0, false},
		{"a guess does not fit for ten minutes", fresh, nil, with(func(r *room) { r.free = 3 * gib }), patience, true},
		{"never into a full computer", fresh, nil, with(func(r *room) { r.free = gib / 2 }), time.Hour, false},
		{"larger than the computer", step{Place: 9, Known: true, Need: 20 * gib}, nil, pc, 0, true},
		{"not measured: alone", fresh, []step{long}, pc, 0, false},
		{"beside one not measured: alone", build, []step{runs(fresh)}, pc, 0, false},
		{"a short build beside a long test", build, []step{long}, pc, 0, true},
		{"it passes a waiting test", build, []step{long, test}, pc, 0, true},
		{"not without memory", build, []step{long}, with(func(r *room) { r.free = 2 * gib }), 0, false},
		{"not into what the test still takes", build, []step{func() step { s := long; s.Memory = 0; return s }()}, with(func(r *room) { r.free = 9 * gib / 2 }), 0, false},
		{"two tests of 8 cores on 16", test, []step{long}, pc, 0, false},
		{"two tests of 8 cores on 24", test, []step{long}, with(func(r *room) { r.cores = 24 }), 0, true},
		{"not when the agents use those cores", test, []step{long}, with(func(r *room) { r.cores, r.busy = 24, 12 }), 0, false},
		{"not before the processor was looked at", test, []step{long}, with(func(r *room) { r.cores, r.busy = 24, -1 }), 0, false},
		{"a long one never passes", at(test, 6), []step{long, test}, with(func(r *room) { r.cores = 64 }), 0, false},
		{"quick ones do not hold up a test for ever", build, []step{runs(at(build, 2)), test}, with(func(r *room) { r.cores = 64 }), 0, false},
		{"a second quick one needs free cores", at(build, 7), []step{long, runs(at(build, 2))}, pc, 0, false},
	} {
		v := turn(c.me, append([]step{c.me}, c.all...), c.r, c.alone)
		if v.start != c.start {
			t.Errorf("%s: start is %v, %s", c.name, v.start, v.text)
		}
		if !v.start && (v.text == "" || v.key == "") {
			t.Errorf("%s: says nothing", c.name)
		}
	}
	// What it says: the place, what runs, and why. The same state says the same key, whatever the time.
	first := turn(build, []step{build, long}, with(func(r *room) { r.free = 2 * gib }), 0)
	if want := "Waiting for a turn, 1 before you. Running now: go test (0 s). There is not enough free memory."; first.text != want {
		t.Errorf("%q", first.text)
	}
	long.Began -= 600
	if later := turn(build, []step{build, long}, with(func(r *room) { r.free = 2*gib + 5 }), 0); later.key != first.key || !strings.Contains(later.text, "10 min") {
		t.Errorf("%+v", later)
	}
}

// What a step is planned to take in all: what is in use now is in the free memory already, so the
// app and the next step hold back the difference.
func TestPlannedSizeOfARunningStep(t *testing.T) {
	now := time.Now()
	mb := gib / 1024
	young, settled := now.Unix(), now.Add(-settling-time.Second).Unix()
	for _, c := range []struct {
		name string
		s    step
		want uint64
	}{
		{"waiting and new: the guess", step{Need: guess}, guess},
		{"young: the guess", step{Began: young, Need: guess, High: 5 * mb}, guess},
		{"young and already over the guess", step{Began: young, Need: guess, High: 3 * gib}, 9 * gib / 2},
		{"a settled file scan", step{Began: settled, Need: guess, High: 5 * mb}, 5*mb + gib},
		{"grown from 5 MB to 3 GB", step{Began: settled, Need: guess, High: 3 * gib}, 9 * gib / 2},
		{"shrunk or swapped out: the most counts", step{Began: settled, Need: guess, High: 3 * gib, Memory: gib}, 9 * gib / 2},
		{"never measured: the guess", step{Began: settled, Need: guess}, guess},
		{"measured before: its size from the start", step{Began: young, Known: true, Need: 2 * gib}, 5 * gib / 2},
		{"measured before, small", step{Began: settled, Known: true, Need: 5 * mb, High: 5 * mb}, 261 * mb},
		{"larger than it ever was", step{Began: settled, Known: true, Need: gib, High: 2 * gib}, 5 * gib / 2},
		{"measured before, not now", step{Began: settled, Known: true, Need: gib}, 5 * gib / 4},
	} {
		if got := c.s.plan(now); got != c.want {
			t.Errorf("%s: %s, want %s", c.name, gb(got), gb(c.want))
		}
	}
}

func TestTwoStepsThatGrewTogetherAreBothHeldBack(t *testing.T) {
	now := time.Now().Unix()
	grown := step{Place: 1, Began: now - 60, Known: true, Need: gib, High: 2 * gib, Memory: 2 * gib, Cores: 1, Seconds: 600}
	other := grown
	other.Place = 2
	me := step{Place: 3, Known: true, Need: gib, Cores: 1, Seconds: 600}
	pc := room{free: 9 * gib / 2, total: 10 * gib, cores: 16, busy: 1}
	// Each may still take 0.5 GB, this one 1 GB, and 2.5 GB stays: 4.5 GB.
	if v := turn(me, []step{grown, other, me}, pc, 0); !v.start {
		t.Error(v.text)
	}
	pc.free -= gib / 4
	if v := turn(me, []step{grown, other, me}, pc, 0); v.start {
		t.Error("started into what the two running ones may still take")
	}
}

func TestPatienceNeverStartsIntoLittleMemory(t *testing.T) {
	me := step{Place: 1, Need: guess}
	pc := room{free: 3 * gib / 2, total: 10 * gib, cores: 16}
	if v := turn(me, []step{me}, pc, patience); v.start {
		t.Error("a guessed step of 2.5 GB started with 1.5 GB free")
	}
}

func TestNamesHoldNoSecret(t *testing.T) {
	for want, args := range map[string][]string{
		"npm test":  {"/usr/bin/npm", "test", "--token=abc"},
		"curl":      {"curl", "-HKey:1"},
		"bash":      {"bash", "-c", "KEY=1 run"},
		"node":      {"node", "S3cret"},
		"go":        {`GO.EXE`, "Password1"},
		"npm run:x": {"npm", "run:x", "secret"},
	} {
		if got := short(args); got != want {
			t.Errorf("%v: %q", args, got)
		}
	}
}

func TestSizesAreLearned(t *testing.T) {
	q := &queue{dir: t.TempDir(), key: "a"}
	most := func() (uint64, float64) { m, _, s := q.sizes()["a"].most(); return m, s }
	q.learn(run1{900, 1, 5}, false)
	if len(q.sizes()) != 0 {
		t.Error("a first run that failed is no measure")
	}
	q.learn(run1{100, 1, 50}, true)
	q.learn(run1{90, 1, 1}, false)
	if m, s := most(); m != 100 || s != 50 || len(q.sizes()["a"].Runs) != 1 {
		t.Error("a failed run makes it smaller", m, s)
	}
	q.learn(run1{200, 1, 1}, false)
	if m, _ := most(); m != 200 {
		t.Error("a failed run can show that it is larger")
	}
	for range 5 {
		q.learn(run1{50, 1, 5}, true)
	}
	if m, _ := most(); m != 50 {
		t.Error("only the last five count", m)
	}
	for i := range 400 {
		q.key = strings.Repeat("k", i+1)
		q.learn(run1{1, 1, 1}, true)
	}
	if n := len(q.sizes()); n != 300 {
		t.Error("the list grows without end", n)
	}
}
