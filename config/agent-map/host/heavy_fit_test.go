package main

import (
	"strings"
	"testing"
	"time"
)

// The rules alone, on made up rooms. The real processes are in heavy_linux_test.go.

// What this step needs against what is free. How many run, and a reserve on top, do not count.
func TestAStepStartsWhenItFits(t *testing.T) {
	now := time.Now()
	me := step{Place: now.Add(-time.Second).UnixNano(), Known: true, Need: gib}
	runs := step{Place: 1, Began: now.Add(-time.Minute).Unix(), Known: true, Need: 9 * gib}
	just := step{Place: 1, Began: now.Unix(), Known: true, Need: gib, Memory: gib / 4}
	older := step{Place: 2, Known: true, Need: 3 * gib}
	windows := func(free uint64, ago time.Duration) *said { return &said{free: free, at: now.Add(-ago)} }
	pc := func(free uint64) room { return room{free: free, total: 10 * gib} }
	around := func(w *said, held uint64) room {
		return room{free: 5 * gib, total: 10 * gib, held: held, windows: w}
	}
	large, guessed, long := me, me, me
	large.Need, guessed.Known, guessed.Need = 40*gib, false, guess
	long.Place, long.Need = now.Add(-patience).UnixNano(), 4*gib
	for _, c := range []struct {
		name  string
		me    step
		r     room
		all   []step
		where string
	}{
		{"it fits, beside five others and an older one that does not", me, pc(gib + least), []step{runs, runs, runs, runs, runs, older}, ""},
		{"it does not", me, pc(gib + least - 1), nil, "this computer"},
		{"one that just started still takes the rest of its size", me, pc(gib + least), []step{just}, "this computer"},
		{"with room for that too", me, pc(2*gib + least - gib/4), []step{just}, ""},
		{"never measured: a guess holds nobody for more than 1 GB", guessed, pc(gib + least), nil, ""},
		{"larger than the computer: half of it is enough", large, pc(5*gib + least), nil, ""},
		{"the oldest after ten minutes: half of its size", long, pc(2*gib + least), nil, ""},
		{"Windows has too little", me, around(windows(gib, 0), 0), nil, "Windows"},
		{"but Ubuntu holds it already", me, around(windows(gib, 0), gib), nil, ""},
		{"not when Windows is about to stand still", me, around(windows(least-1, 0), 3*gib), nil, "Windows"},
		{"a Windows that said nothing holds nobody", me, around(&said{}, 0), nil, ""},
		{"nor does an old number", me, around(windows(1, 2*mute), 0), nil, ""},
	} {
		if where, free := shortOf(c.me, append([]step{c.me}, c.all...), c.r, now); where != c.where {
			t.Errorf("%s: %q with %s free, want %q", c.name, where, gb(free), c.where)
		}
	}
}

func TestPlannedSizeOfARunningStep(t *testing.T) {
	now := time.Now()
	mb := gib / 1024
	young, settled := now.Unix(), now.Add(-time.Minute).Unix()
	usual := 700 * mb
	for _, c := range []struct {
		name string
		s    step
		want uint64
	}{
		{"waiting and new: what is usual", step{Need: usual}, usual},
		{"just started: the same, so nobody else counts on it", step{Began: young, Need: usual}, usual},
		{"young and already larger", step{Began: young, Need: usual, High: 3 * gib}, 6 * gib},
		{"a settled file scan", step{Began: settled, Need: usual, High: 5 * mb}, usual},
		{"it grew by 1 GB in the last minute", step{Began: settled, Need: usual, High: 3 * gib, Rise: gib}, 4 * gib},
		{"it grew long ago", step{Began: settled, Need: usual, High: 3 * gib}, 3 * gib},
		{"shrunk or swapped out: the most counts", step{Began: settled, Need: usual, High: 3 * gib, Memory: gib}, 3 * gib},
		{"known to grow late: its place from start to end", step{Began: settled, Known: true, Need: 4 * gib, High: gib, Memory: gib}, 4 * gib},
		{"measured before, small", step{Began: settled, Known: true, Need: 5 * mb, High: 5 * mb}, 5 * mb},
		{"larger than it ever was", step{Began: settled, Known: true, Need: gib, High: 2 * gib, Rise: gib / 2}, 5 * gib / 2},
	} {
		if got := c.s.plan(now); got != c.want {
			t.Errorf("%s: %s, want %s", c.name, gb(got), gb(c.want))
		}
	}
}

func TestWhatIsUsualHere(t *testing.T) {
	const mb = uint64(1) << 20
	// n commands that took 1, 2, 3 ... MB, in no order.
	seen := func(n int) (most []uint64) {
		for i := range n {
			most = append(most, uint64(i*7%n+1)*mb)
		}
		return
	}
	for _, c := range []struct {
		name  string
		most  []uint64
		total uint64
		want  uint64
	}{
		{"nothing seen, a large computer", nil, 64 * gib, guess},
		{"nothing seen, 4 GB", nil, 4 * gib, gib},
		{"four are too few", seen(4), 4 * gib, gib},
		{"three of four", seen(20), 16 * gib, 15 * mb},
		{"never more than half", []uint64{5 * gib, 5 * gib, 5 * gib, 5 * gib, 5 * gib}, 8 * gib, 4 * gib},
	} {
		if got := usualHere(c.most, c.total); got != c.want {
			t.Errorf("%s: %s, want %s", c.name, gb(got), gb(c.want))
		}
	}
}

// What the app is told.
func TestWhatAStepCountsForAnAgent(t *testing.T) {
	now := time.Now()
	young, settled := now.Unix(), now.Add(-settling-time.Second).Unix()
	for _, c := range []struct {
		name string
		s    step
		want uint64
	}{
		{"its first moments: the guess", step{Began: young, Need: guess, High: 5, Memory: 5}, guess},
		{"never measured, less is usual here: still the guess", step{Began: young, Need: gib / 2, High: 5, Memory: 5}, guess},
		{"never measured, and large at once: half more", step{Began: young, Need: gib / 2, High: 4 * gib, Memory: 3 * gib}, 6 * gib},
		{"young, but measured in earlier runs", step{Began: young, Known: true, Need: gib / 2, High: 5, Memory: 5}, gib / 2},
		{"nobody could measure it: the guess", step{Began: settled, Need: guess}, guess},
		{"measured: what it uses", step{Began: settled, Need: guess, High: 2 * gib, Memory: gib}, gib},
		{"known from its last runs: the most it took", step{Began: settled, Known: true, Need: 4 * gib, High: gib, Memory: gib}, 4 * gib},
		{"larger than ever", step{Began: settled, Known: true, Need: gib, High: 2 * gib, Memory: 2 * gib}, 2 * gib},
	} {
		if got := c.s.uses(now); got != c.want {
			t.Errorf("%s: %s, want %s", c.name, gb(got), gb(c.want))
		}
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
	most := func() uint64 { return q.sizes()["a"].most() }
	q.learn(run1{900}, false)
	if len(q.sizes()) != 0 {
		t.Error("a first run that failed is no measure")
	}
	q.learn(run1{100}, true)
	q.learn(run1{90}, false)
	if m := most(); m != 100 || len(q.sizes()["a"].Runs) != 1 {
		t.Error("a failed run makes it smaller", m)
	}
	q.learn(run1{200}, false)
	if m := most(); m != 200 {
		t.Error("a failed run can show that it is larger")
	}
	for range 5 {
		q.learn(run1{50}, true)
	}
	if m := most(); m != 50 {
		t.Error("only the last five count", m)
	}
	for i := range 400 {
		q.key = strings.Repeat("k", i+1)
		q.learn(run1{1}, true)
	}
	if n := len(q.sizes()); n != 300 {
		t.Error("the list grows without end", n)
	}
}
