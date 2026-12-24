package main

import (
	"slices"
	"strings"
	"testing"
	"time"
)

// The rules alone, on made up rooms. The real processes are in heavy_linux_test.go.

func TestWhatMayRunTogether(t *testing.T) {
	now := time.Now()
	pc := room{free: 8 * gib, total: 10 * gib}
	with := func(change func(*room)) room { r := pc; change(&r); return r }
	windows := func(free, held uint64) room {
		return with(func(r *room) { r.held, r.windows = held, &said{free: free, at: now} })
	}
	long := step{Place: 1, Began: now.Unix(), Known: true, Need: 5 * gib / 2, Memory: 2 * gib, Name: "go test"}
	unknown := step{Place: 2, Began: now.Add(-time.Hour).Unix(), Need: gib, High: 5 * gib / 2, Memory: 5 * gib / 2}
	known := step{Place: now.UnixNano(), Known: true, Need: guess}
	fresh := step{Place: now.UnixNano(), Need: guess}
	small := step{Place: now.UnixNano() + 1, Known: true, Need: gib / 2}
	big := step{Place: now.UnixNano() - 1, Known: true, Need: 9 * gib}
	old := big
	old.Place = now.Add(-patience).UnixNano()
	for _, c := range []struct {
		name  string
		me    step
		all   []step
		r     room
		alone time.Duration
		start bool
	}{
		{"nothing else", fresh, nil, pc, 0, true},
		{"nothing runs: the oldest goes first", fresh, []step{big}, pc, time.Hour, false},
		{"a guess does not fit", fresh, nil, with(func(r *room) { r.free = 3 * gib }), 0, false},
		{"a guess does not fit for ten minutes", fresh, nil, with(func(r *room) { r.free = 3 * gib }), patience, true},
		{"never into a full computer", fresh, nil, with(func(r *room) { r.free = gib / 2 }), time.Hour, false},
		{"larger than the computer", big, nil, pc, 0, true},
		{"never measured, beside another", fresh, []step{long}, pc, 0, true},
		// 0.5 GB the test may still take, 2.5 GB this one, 1 GB stays.
		{"it just fits", fresh, []step{long}, with(func(r *room) { r.free = 4 * gib }), 0, true},
		{"it just does not fit", fresh, []step{long}, with(func(r *room) { r.free = 4*gib - 1 }), 0, false},
		{"it may turn out larger than usual", fresh, []step{long}, with(func(r *room) { r.free, r.large = 5*gib-1, 7*gib/2 }), 0, false},
		{"only one of two may", fresh, []step{long, unknown}, with(func(r *room) { r.free, r.large = 5*gib, 7*gib/2 }), 0, true},
		{"one that is large already may not", known, []step{long, unknown}, with(func(r *room) { r.free, r.large = 4*gib, 5*gib/2 }), 0, true},
		{"6 GB: a tenth stays", small, []step{long}, room{free: 16 * gib / 10, total: 6 * gib}, 0, true},
		{"not into what the other still takes", small, []step{{Place: 1, Began: now.Unix(), Need: 5 * gib}}, with(func(r *room) { r.free = 6 * gib }), 0, false},
		{"a small one passes a big one", small, []step{long, big}, pc, 0, true},
		{"not one that waited ten minutes", small, []step{long, old}, pc, 0, false},
		{"Windows has room", fresh, []step{long}, windows(6*gib, 0), 0, true},
		{"Windows has none", fresh, []step{long}, windows(4*gib-1, 0), 0, false},
		{"Ubuntu holds it already", fresh, []step{long}, windows(2*gib, 3*gib), 0, true},
		{"Windows is full", fresh, []step{long}, windows(gib/2, 8*gib), 0, false},
		{"Windows does not answer", fresh, []step{long}, with(func(r *room) { r.held, r.windows = 8*gib, &said{} }), 0, false},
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
	first := turn(small, []step{small, long}, with(func(r *room) { r.free = 3 * gib / 2 }), 0)
	// How long it runs is not compared: a second may just have passed.
	before, after, _ := strings.Cut(first.text, " s). ")
	if !strings.HasPrefix(before, "Waiting for a turn, 1 before you. Running now: go test (") || after != "There is not enough free memory." {
		t.Errorf("%q", first.text)
	}
	long.Began -= 600
	if later := turn(small, []step{small, long}, with(func(r *room) { r.free = 3*gib/2 + 5 }), 0); later.key != first.key || !strings.Contains(later.text, "10 min") {
		t.Errorf("%+v", later)
	}
}

// acted is what a step really does, second by second: the rules see only what they measure.
type acted struct {
	name         string
	joins, lasts int
	size         func(second int) uint64
	began, done  int
}

// play runs the rules over a made up computer and gives the least memory that was free.
func play(t *testing.T, free uint64, jobs []*acted, others func(second int) uint64) (lowest int64) {
	lowest = int64(free)
	high := map[int]uint64{}
	for second := 1; second < 4*3600; second++ {
		now, all, used, left := time.Now(), []step{}, others(second), 0
		at := func(s int) time.Time { return now.Add(time.Duration(s-second) * time.Second) }
		for i, j := range jobs {
			if j.done > 0 || j.joins > second {
				left += map[bool]int{true: 1}[j.done == 0]
				continue
			}
			left++
			s := step{Place: at(j.joins).UnixNano() + int64(i), Name: j.name, Need: guess, PID: i}
			if j.began > 0 {
				s.Began, s.Memory = at(j.began).Unix(), j.size(second-j.began)
				high[i] = max(high[i], s.Memory)
				s.High = high[i]
				used += s.Memory
			}
			all = append(all, s)
		}
		if left == 0 {
			return lowest
		}
		lowest = min(lowest, int64(free)-int64(used))
		r := room{free: free - min(free, used), total: 12 * gib}
		for i := range all {
			j := jobs[all[i].PID]
			if j.began > 0 && second-j.began >= j.lasts {
				j.done = second
			}
		}
		for i, s := range slices.Clone(all) {
			if s.Began == 0 && turn(s, slices.Clone(all), r, 0).start {
				jobs[s.PID].began, all[i].Began = second, now.Unix()
			}
		}
	}
	t.Fatal("somebody waits for ever")
	return 0
}

func TestEightJobsOfDifferentSizes(t *testing.T) {
	mb := gib / 1024
	flat := func(n uint64) func(int) uint64 {
		return func(second int) uint64 { return min(n*mb, uint64(second)*200*mb) }
	}
	jobs := []*acted{
		{name: "small", lasts: 600, size: flat(400)},
		{name: "grows late", lasts: 900, size: func(second int) uint64 { return map[bool]uint64{true: 3000, false: 500}[second > 500] * mb }},
		{name: "dies", lasts: 5, size: flat(600)},
		{name: "big", lasts: 1000, size: flat(3000)},
		{name: "small 2", lasts: 60, size: flat(80)},
		{name: "small 3", lasts: 170, size: flat(350)},
		{name: "middle", lasts: 700, size: flat(1200)},
		{name: "small 4", lasts: 60, size: flat(850)},
	}
	alone := 0
	for i, j := range jobs {
		j.joins = 1 + i
		alone += j.lasts
	}
	// The agents take 1.5 GB more while two run.
	lowest := play(t, 7*gib, jobs, func(second int) uint64 {
		if second > 300 && second < 1200 {
			return 3 * gib / 2
		}
		return 0
	})
	end := 0
	for _, j := range jobs {
		end = max(end, j.done)
	}
	// Three that grow at once, one of them late, and the agents too: more than there is. What is over
	// goes to swap or ends at the step's own limit; it must stay under 1 GB.
	if lowest < -int64(gib) || end >= alone {
		t.Errorf("%s was free at the least, all done after %d s, one by one %d s", gb(uint64(max(lowest, 0))), end, alone)
	}
}

// What a step is planned to take in all: what is in use now is in the free memory already, so the
// app and the next step hold back the difference.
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
		name         string
		most         []uint64
		total        uint64
		usual, large uint64
		careful      bool
	}{
		{"nothing seen, a large computer", nil, 64 * gib, guess, guess, true},
		{"nothing seen, 4 GB", nil, 4 * gib, gib, 2 * gib, true},
		{"four are too few", seen(4), 4 * gib, gib, 2 * gib, true},
		{"three of four, but one may still be as large as the guess", seen(20), 16 * gib, 15 * mb, guess, true},
		{"a hundred say it themselves", seen(100), 16 * gib, 75 * mb, 95 * mb, false},
		{"not on a small computer", seen(100), 6 * gib, 75 * mb, guess, true},
		{"never more than half", []uint64{5 * gib, 5 * gib, 5 * gib, 5 * gib, 5 * gib}, 8 * gib, 4 * gib, 4 * gib, true},
	} {
		if usual, large, careful := sizesHere(c.most, c.total); usual != c.usual || large != c.large || careful != c.careful {
			t.Errorf("%s: %s, %s, %v, want %s, %s, %v", c.name, gb(usual), gb(large), careful, gb(c.usual), gb(c.large), c.careful)
		}
	}
}

func TestRoomForASurprise(t *testing.T) {
	now := time.Now().Add(-time.Hour).Unix()
	all := []step{{Began: now, Need: gib}, {Began: now, Need: gib, High: 2 * gib}, {Began: now, Known: true, Need: gib}, {Need: gib}}
	// 2 GB, 1 GB, nothing for one that was measured, 2 GB.
	for careful, want := range map[bool]uint64{false: 2 * gib, true: 2*gib + 3*gib/5} {
		if got := surprise(all, room{large: 3 * gib, careful: careful}); got != want {
			t.Errorf("careful %v: %s, want %s", careful, gb(got), gb(want))
		}
	}
}

// What the app is told: the rest of it is held back from agents.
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

func TestPatienceNeverStartsIntoLittleMemory(t *testing.T) {
	me := step{Place: 1, Need: guess}
	pc := room{free: 3 * gib / 2, total: 10 * gib}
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
