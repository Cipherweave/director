package keeper

import (
	"fmt"
	"math"
	"math/big"
	"math/rand"
	"reflect"
	"sort"
	"testing"
	"time"
)

func ruleTestMemory(n uint64) Memory {
	return Memory{Physical: n * MB, Commit: n * MB, Local: n * MB}
}

func ruleTestRow(id string, side Side, state State, expected, held uint64) Seen {
	return Seen{Alive: true, Row: Row{
		ID: id, Kind: Build, Side: side, State: state, Checked: true,
		Expected: ruleTestMemory(expected), Held: ruleTestMemory(held),
	}}
}

func TestRuleDecide(t *testing.T) {
	for _, tc := range []struct {
		name  string
		setup func(*Row, *[]Seen, *Reading)
		want  Answer
	}{
		{"exactly 700 stays", nil, Answer{Yes: true}},
		{"699 stays", func(_ *Row, _ *[]Seen, r *Reading) { r.Free[Local] = 1199 * MB }, Answer{Short: Local, Needs: 500 * MB, Has: 499 * MB}},
		{"zero demand needs reserve", func(a *Row, _ *[]Seen, r *Reading) { a.Expected[Local] = 0; r.Free[Local] = 699 * MB }, Answer{Short: Local}},
		{"missing free", func(_ *Row, _ *[]Seen, r *Reading) { delete(r.Free, Local) }, Answer{Short: Local, Missing: true, Needs: 500 * MB}},
		{"missing total", func(_ *Row, _ *[]Seen, r *Reading) { delete(r.Total, Local) }, Answer{Short: Local, Missing: true, Needs: 500 * MB}},
		{"zero total is known", func(_ *Row, _ *[]Seen, r *Reading) { r.Total[Local] = 0 }, Answer{Never: true, Short: Local, Needs: 500 * MB}},
		{"missing estimate", func(a *Row, _ *[]Seen, _ *Reading) { delete(a.Expected, Local) }, Answer{Short: Local, Missing: true}},
		{"unrelated limit missing", func(_ *Row, _ *[]Seen, r *Reading) { delete(r.Free, Physical) }, Answer{Yes: true}},
		{"unsure even with asking ID", func(a *Row, rows *[]Seen, _ *Reading) { *rows = []Seen{{Row: *a, Unsure: true}} }, Answer{Short: Local, Missing: true, Needs: 500 * MB}},
		{"waiting and self cost nothing", func(a *Row, rows *[]Seen, _ *Reading) {
			*rows = []Seen{ruleTestRow("wait", Unix, Waiting, 900, 0), ruleTestRow(a.ID, Unix, Starting, 900, 0)}
		}, Answer{Yes: true}},
		{"expected minus held", func(_ *Row, rows *[]Seen, _ *Reading) { *rows = []Seen{ruleTestRow("run", Unix, Running, 500, 200)} }, Answer{Short: Local, Needs: 500 * MB, Has: 200 * MB}},
		{"held exceeds expected", func(_ *Row, rows *[]Seen, _ *Reading) { *rows = []Seen{ruleTestRow("run", Unix, Running, 200, 500)} }, Answer{Yes: true}},
		{"missing held reserves all", func(_ *Row, rows *[]Seen, _ *Reading) {
			row := ruleTestRow("run", Unix, Running, 200, 500)
			row.Row.Held = nil
			*rows = []Seen{row}
		}, Answer{Short: Local, Needs: 500 * MB, Has: 300 * MB}},
		{"unchecked reserves all", func(_ *Row, rows *[]Seen, _ *Reading) {
			row := ruleTestRow("run", Unix, Running, 200, 500)
			row.Row.Checked = false
			*rows = []Seen{row}
		}, Answer{Short: Local, Needs: 500 * MB, Has: 300 * MB}},
		{"recovering reserves all", func(_ *Row, rows *[]Seen, _ *Reading) { *rows = []Seen{ruleTestRow("run", Unix, Recovering, 200, 500)} }, Answer{Short: Local, Needs: 500 * MB, Has: 300 * MB}},
		{"dead reserves all", func(_ *Row, rows *[]Seen, _ *Reading) {
			row := ruleTestRow("run", Unix, Running, 200, 500)
			row.Alive = false
			*rows = []Seen{row}
		}, Answer{Short: Local, Needs: 500 * MB, Has: 300 * MB}},
		{"loose and dead blocks nobody", func(_ *Row, rows *[]Seen, _ *Reading) {
			row := ruleTestRow("run", Unix, Recovering, 500, 0)
			row.Row.Loose, row.Alive = true, false
			*rows = []Seen{row}
		}, Answer{Yes: true}},
		{"cannot ever fit", func(_ *Row, _ *[]Seen, r *Reading) { r.Total[Local] = 1199 * MB }, Answer{Never: true, Short: Local, Needs: 500 * MB, Has: 499 * MB}},
		{"guest cap already used", func(a *Row, rows *[]Seen, r *Reading) {
			a.Side = Windows
			*rows = []Seen{ruleTestRow("g1", Ubuntu, Running, 900, 0), ruleTestRow("g2", Ubuntu, Running, 900, 0)}
			r.Free[Physical], r.Free[Commit] = 1300*MB, 1250*MB
			r.GuestHolds[Physical], r.GuestHolds[Commit] = 900*MB, 950*MB
		}, Answer{Yes: true}},
		{"guest cap separate for commit", func(a *Row, rows *[]Seen, r *Reading) {
			a.Side = Windows
			*rows = []Seen{ruleTestRow("g1", Ubuntu, Running, 900, 0)}
			r.Free[Physical], r.Free[Commit] = 1300*MB, 1249*MB
			r.GuestHolds[Physical], r.GuestHolds[Commit] = 900*MB, 950*MB
		}, Answer{Short: Commit, Needs: 500 * MB, Has: 499 * MB}},
		{"asking guest only costs remaining guest room", func(a *Row, _ *[]Seen, r *Reading) {
			a.Side = Ubuntu
			r.Free[Physical], r.Free[Commit] = 750*MB, 700*MB
			r.GuestHolds[Physical], r.GuestHolds[Commit] = 950*MB, 1100*MB
		}, Answer{Yes: true}},
		{"asking guest still needs local room", func(a *Row, _ *[]Seen, r *Reading) {
			a.Side = Ubuntu
			r.GuestHolds[Physical], r.GuestHolds[Commit] = 1000*MB, 1000*MB
			r.Free[Local] = 1199 * MB
		}, Answer{Short: Local, Needs: 500 * MB, Has: 499 * MB}},
		{"a running job of Ubuntu costs Windows only what it will still take", func(a *Row, rows *[]Seen, r *Reading) {
			a.Side = Windows
			run := ruleTestRow("g", Ubuntu, Running, 0, 0)
			run.Row.Expected, run.Row.Held = Memory{Local: 750 * MB}, Memory{Local: 700 * MB}
			*rows = []Seen{run}
			r.Free[Physical], r.Free[Commit] = 1250*MB, 1250*MB
		}, Answer{Yes: true}},
		{"missing guest reading counts the whole need and fits", func(a *Row, _ *[]Seen, r *Reading) { a.Side = Ubuntu; delete(r.GuestHolds, Commit) }, Answer{Yes: true}},
		{"missing guest reading counts the whole need", func(a *Row, _ *[]Seen, r *Reading) {
			a.Side = Ubuntu
			delete(r.GuestHolds, Commit)
			r.Free[Commit] = 1199 * MB
		}, Answer{Short: Commit, Needs: 500 * MB, Has: 499 * MB}},
		{"guest additions saturate", func(a *Row, rows *[]Seen, r *Reading) {
			a.Side = Windows
			one := ruleTestRow("g1", Ubuntu, Running, 0, 0)
			one.Row.Expected[Local] = math.MaxUint64
			*rows = []Seen{one, ruleTestRow("g2", Ubuntu, Running, 1, 0)}
		}, Answer{Short: Physical, Needs: 500 * MB}},
		{"reservation subtraction saturates", func(_ *Row, rows *[]Seen, _ *Reading) {
			row := ruleTestRow("run", Unix, Running, 0, 0)
			row.Row.Expected[Local] = math.MaxUint64
			*rows = []Seen{row}
		}, Answer{Short: Local, Needs: 500 * MB}},
		{"estimate plus reserve cannot wrap", func(a *Row, _ *[]Seen, r *Reading) {
			a.Expected[Local], r.Total[Local], r.Free[Local] = math.MaxUint64, math.MaxUint64, math.MaxUint64
		}, Answer{Never: true, Short: Local, Needs: math.MaxUint64, Has: math.MaxUint64 - 700*MB}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			a := ruleTestRow("ask", Unix, Waiting, 500, 0).Row
			var rows []Seen
			r := Reading{Free: ruleTestMemory(1200), Total: ruleTestMemory(2500), GuestHolds: ruleTestMemory(0), GuestMost: 1000 * MB}
			if tc.setup != nil {
				tc.setup(&a, &rows, &r)
			}
			if got := (MemoryRules{}).Decide(a, rows, r); got != tc.want {
				t.Fatalf("got %+v, want %+v", got, tc.want)
			}
		})
	}
}

func TestRuleNext(t *testing.T) {
	for _, tc := range []struct {
		name   string
		change func([]Seen, *Reading)
		id     string
		passes []string
	}{
		{"oldest fitting FIFO", nil, "a", []string{"large"}},
		{"ID breaks equal times", func(rows []Seen, _ *Reading) { rows[0].Row.Asked = rows[2].Row.Asked }, "a", []string{"large"}},
		{"older now fits", func(_ []Seen, r *Reading) { r.Free[Local] = 1400 * MB }, "large", nil},
		{"permanent refusal is not a pass", func(_ []Seen, r *Reading) { r.Total[Local] = 1300 * MB }, "a", nil},
		{"dead waiter cannot be named", func(rows []Seen, _ *Reading) { rows[2].Alive = false }, "b", []string{"large"}},
		{"no job fits", func(_ []Seen, r *Reading) { r.Free[Local] = 1199 * MB }, "", nil},
	} {
		t.Run(tc.name, func(t *testing.T) {
			rows := []Seen{ruleTestRow("b", Unix, Waiting, 500, 0), ruleTestRow("large", Unix, Waiting, 700, 0), ruleTestRow("a", Unix, Waiting, 500, 0)}
			rows[0].Row.Asked, rows[1].Row.Asked, rows[2].Row.Asked = time.Unix(3, 0), time.Unix(1, 0), time.Unix(2, 0)
			r := Reading{Free: ruleTestMemory(1200), Total: ruleTestMemory(2000)}
			if tc.change != nil {
				tc.change(rows, &r)
			}
			id, passes := (MemoryRules{}).Next(rows, r)
			if id != tc.id || !reflect.DeepEqual(passes, tc.passes) {
				t.Fatalf("got %q %v, want %q %v", id, passes, tc.id, tc.passes)
			}
		})
	}
}

func TestRuleBrake(t *testing.T) {
	for _, tc := range []struct {
		name   string
		change func([]Seen, *Reading, *Reading)
		id     string
		short  Limit
	}{
		{"largest running build, never a chat", nil, "large", Local},
		{"no chat when no build is left", func(rows []Seen, _, _ *Reading) { rows[1].Row.State = Recovering; rows[2].Row.Side = Windows }, "", Local},
		{"tie by ID", func(rows []Seen, _, _ *Reading) { rows[2].Row.Held[Local] = 500 * MB }, "large", Local},
		{"stopping elsewhere blocks", func(rows []Seen, _, _ *Reading) { rows[2].Row.State, rows[2].Row.Side = Stopping, Windows }, "", ""},
		{"stopping without a keeper does not hold the brake", func(rows []Seen, _, _ *Reading) { rows[2].Row.State, rows[2].Alive = Stopping, false }, "large", Local},
		{"one that hangs is not chosen", func(rows []Seen, _, _ *Reading) { rows[1].Quiet = QuietAfter }, "small", Local},
		{"one that hangs while stopping does not hold the brake", func(rows []Seen, _, _ *Reading) { rows[2].Row.State, rows[2].Quiet = Stopping, QuietAfter }, "large", Local},
		{"unsure does not hold the brake", func(rows []Seen, _, _ *Reading) { rows[2].Unsure = true }, "large", Local},
		{"unsure is never the one", func(rows []Seen, _, _ *Reading) { rows[1].Unsure = true }, "small", Local},
		{"worth exactly 350 is not low", func(_ []Seen, _, b *Reading) { b.Free[Local] = 350 * MB }, "", ""},
		{"different low limits", func(_ []Seen, _, b *Reading) { b.Free[Local], b.Free[Physical] = 500*MB, 349*MB }, "", ""},
		{"missing first reading", func(_ []Seen, a, _ *Reading) { delete(a.Free, Local) }, "", ""},
		{"not half a second", func(_ []Seen, a, b *Reading) { b.At = a.At.Add(499 * time.Millisecond) }, "", ""},
		{"no running job in short limit", func(rows []Seen, _, _ *Reading) {
			for i := range rows {
				rows[i].Row.Side = Windows
			}
		}, "", Local},
	} {
		t.Run(tc.name, func(t *testing.T) {
			rows := []Seen{ruleTestRow("agent", Unix, Running, 750, 750), ruleTestRow("large", Unix, Running, 512, 500), ruleTestRow("small", Unix, Running, 512, 400), ruleTestRow("starting", Unix, Starting, 900, 900)}
			rows[0].Row.Kind = Agent
			first := Reading{At: time.Unix(1, 0), Free: Memory{Local: 349 * MB, Physical: 500 * MB}}
			second := Reading{At: time.Unix(1, 500_000_000), Free: Memory{Local: 349 * MB, Physical: 500 * MB}}
			if tc.change != nil {
				tc.change(rows, &first, &second)
			}
			id, short, ok := (MemoryRules{}).Brake(first, second, rows)
			if id != tc.id || short != tc.short || ok != (tc.id != "") {
				t.Fatalf("got %q %q %v, want %q %q %v", id, short, ok, tc.id, tc.short, tc.id != "")
			}
		})
	}
}

// Where the model looks for a job's number: one of Ubuntu has only that of Ubuntu.
func measured(side Side, l Limit) Limit {
	return map[bool]Limit{true: Local, false: l}[side == Ubuntu]
}

// The model computes a demand inequality with exact integers for each limit.
func ruleModelFits(ask Row, rows []Seen, r Reading) bool {
	const reserve = 700 << 20
	limits := map[Side][]Limit{Windows: {Physical, Commit}, Ubuntu: {Physical, Commit, Local}, Unix: {Local}}
	number := func(n uint64) *big.Int { return new(big.Int).SetUint64(n) }
	for _, l := range limits[ask.Side] {
		free, hasFree := r.Free[l]
		total, hasTotal := r.Total[l]
		want, hasWant := ask.Expected[measured(ask.Side, l)]
		if !hasFree || !hasTotal || !hasWant || new(big.Int).Add(number(want), number(reserve)).Cmp(number(total)) > 0 {
			return false
		}
		host, guest := number(reserve), new(big.Int)
		if ask.Side == Ubuntu && l != Local {
			guest.SetUint64(want)
		} else {
			host.Add(host, number(want))
		}
		for _, seen := range rows {
			if seen.Unsure {
				return false
			}
			job := seen.Row
			if job.ID == ask.ID || job.State == Waiting || (job.Loose && !seen.Alive) {
				continue
			}
			for _, applies := range limits[job.Side] {
				if applies != l {
					continue
				}
				expected, known := job.Expected[measured(job.Side, l)]
				if !known {
					return false
				}
				pending := number(expected)
				if job.Checked && seen.Alive && job.State != Recovering {
					pending.Sub(pending, number(job.Held[measured(job.Side, l)]))
					if pending.Sign() < 0 {
						pending.SetInt64(0)
					}
				}
				if job.Side == Ubuntu && l != Local {
					guest.Add(guest, pending)
				} else {
					host.Add(host, pending)
				}
			}
		}
		if guest.Sign() > 0 || (ask.Side == Ubuntu && l != Local) {
			if held, measured := r.GuestHolds[l]; measured && r.GuestMost != 0 {
				capacity := new(big.Int).Sub(number(r.GuestMost), number(held))
				if capacity.Sign() < 0 {
					capacity.SetInt64(0)
				}
				if guest.Cmp(capacity) > 0 {
					guest.Set(capacity)
				}
			}
		}
		if host.Add(host, guest).Cmp(number(free)) > 0 {
			return false
		}
	}
	return true
}

func ruleModelBrake(a, b Reading, rows []Seen) (string, Limit, bool) {
	if b.At.Before(a.At.Add(500 * time.Millisecond)) {
		return "", "", false
	}
	for _, row := range rows {
		if !row.Unsure && row.Row.State == Stopping && ((row.Alive && row.Quiet < 3*time.Second) || len(row.Row.Held) == 0) {
			return "", "", false
		}
	}
	short := Limit("")
	for _, limit := range []Limit{Physical, Commit, Local} {
		before, hadBefore := a.Free[limit]
		after, hadAfter := b.Free[limit]
		if !hadBefore || !hadAfter || max(before, after) >= 350<<20 {
			continue
		}
		if short == "" {
			short = limit
		}
		var eligible []Row
		for _, seen := range rows {
			job := seen.Row
			if !seen.Alive || seen.Unsure || seen.Quiet >= 3*time.Second || job.State != Running ||
				(limit == Local && job.Side == Windows) || (limit != Local && job.Side == Unix) {
				continue
			}
			if job.Kind == Build {
				eligible = append(eligible, job)
			}
		}
		sort.Slice(eligible, func(i, j int) bool {
			x, y := eligible[i], eligible[j]
			hx, mx := x.Held[measured(x.Side, limit)]
			hy, my := y.Held[measured(y.Side, limit)]
			if !mx {
				hx = x.Expected[measured(x.Side, limit)]
			}
			if !my {
				hy = y.Expected[measured(y.Side, limit)]
			}
			if hx != hy {
				return hx > hy
			}
			return x.ID < y.ID
		})
		if len(eligible) > 0 {
			return eligible[0].ID, limit, true
		}
	}
	return "", short, false
}

func TestRuleNextPassesOneThatHangs(t *testing.T) {
	old, young := ruleTestRow("old", Unix, Waiting, 100, 0), ruleTestRow("young", Unix, Waiting, 100, 0)
	old.Row.Asked, young.Row.Asked = time.Unix(1, 0), time.Unix(2, 0)
	r := Reading{Free: ruleTestMemory(1200), Total: ruleTestMemory(2500)}
	if id, _ := (MemoryRules{}).Next([]Seen{old, young}, r); id != "old" {
		t.Fatalf("first is %q", id)
	}
	old.Quiet = QuietAfter
	if id, _ := (MemoryRules{}).Next([]Seen{old, young}, r); id != "young" {
		t.Fatalf("behind one that hangs: %q", id)
	}
}

func TestRuleRandomModel(t *testing.T) {
	const seed = 1230700350
	const cases = 12000
	t.Logf("seed=%d cases=%d", seed, cases)
	rng := rand.New(rand.NewSource(seed))
	amount := func() uint64 {
		switch rng.Intn(50) {
		case 0:
			return math.MaxUint64 - uint64(rng.Intn(1024))
		case 1:
			return 0
		default:
			return uint64(rng.Intn(2401)) * MB
		}
	}
	memory := func() Memory {
		m := Memory{}
		for _, l := range []Limit{Physical, Commit, Local} {
			if rng.Intn(30) != 0 {
				m[l] = amount()
			}
		}
		return m
	}
	rules := MemoryRules{}
	for i := 0; i < cases; i++ {
		r := Reading{At: time.Unix(1, 0), Free: memory(), Total: memory(), GuestHolds: memory(), GuestMost: amount()}
		second := Reading{At: r.At.Add(time.Duration(rng.Intn(1001)) * time.Millisecond), Free: memory()}
		rows := make([]Seen, rng.Intn(12)+1)
		for j := range rows {
			job := Row{
				ID: fmt.Sprintf("%02d", j), Kind: []Kind{Build, Agent}[rng.Intn(2)],
				Side:  []Side{Windows, Ubuntu, Unix}[rng.Intn(3)],
				State: []State{Waiting, Waiting, Starting, Running, Running, Stopping, Recovering}[rng.Intn(7)],
				Asked: time.Unix(int64(rng.Intn(5)), 0), Checked: rng.Intn(5) != 0,
				Expected: memory(), Held: memory(), Loose: rng.Intn(6) == 0,
			}
			rows[j] = Seen{Row: job, Alive: rng.Intn(10) != 0, Unsure: rng.Intn(40) == 0, Quiet: time.Duration(rng.Intn(3300)) * time.Millisecond}
		}
		rows[0].Row.State = Waiting
		rows[0].Alive = true

		fail := func(format string, args ...any) {
			t.Helper()
			t.Fatalf("seed=%d case=%d: %s\nreading=%+v second=%+v\nrows=%+v", seed, i, fmt.Sprintf(format, args...), r, second, rows)
		}
		shuffled := append([]Seen(nil), rows...)
		rng.Shuffle(len(shuffled), func(i, j int) { shuffled[i], shuffled[j] = shuffled[j], shuffled[i] })
		more := r
		more.Free = Memory{}
		for l, n := range r.Free {
			more.Free[l] = n + min(uint64(1000<<20), math.MaxUint64-n)
		}
		var fitting []Row
		for _, seen := range rows {
			job := seen.Row
			if job.State != Waiting || seen.Unsure || !seen.Alive || seen.Quiet >= 3*time.Second {
				continue
			}
			got := rules.Decide(job, rows, r)
			modelFits := ruleModelFits(job, rows, r)
			if got.Yes != modelFits {
				fail("Decide(%s)=%+v, model fits=%v", job.ID, got, modelFits)
			}
			if got != rules.Decide(job, shuffled, r) {
				fail("row order changed Decide(%s)", job.ID)
			}
			if got.Yes {
				if !rules.Decide(job, rows, more).Yes {
					fail("more free memory rejected %s", job.ID)
				}
				if (job.Side != Unix && (r.Free[Physical] < 700<<20 || r.Free[Commit] < 700<<20)) ||
					(job.Side != Windows && r.Free[Local] < 700<<20) {
					fail("less than 700 MB free before admitting %s", job.ID)
				}
				fitting = append(fitting, job)
			}
		}
		sort.Slice(fitting, func(i, j int) bool {
			return fitting[i].Asked.Before(fitting[j].Asked) || (fitting[i].Asked.Equal(fitting[j].Asked) && fitting[i].ID < fitting[j].ID)
		})
		id, passes := rules.Next(rows, r)
		if (len(fitting) == 0 && id != "") || (len(fitting) > 0 && id != fitting[0].ID) {
			fail("Next=%q, fitting=%+v", id, fitting)
		}
		if reordered, passed := rules.Next(shuffled, r); reordered != id || !reflect.DeepEqual(passes, passed) {
			fail("row order changed Next")
		}
		id, limit, ok := rules.Brake(r, second, rows)
		otherID, otherLimit, otherOK := ruleModelBrake(r, second, rows)
		if id != otherID || limit != otherLimit || ok != otherOK {
			fail("Brake=%q %q %v, model=%q %q %v", id, limit, ok, otherID, otherLimit, otherOK)
		}
		if otherID, otherLimit, otherOK = rules.Brake(r, second, shuffled); id != otherID || limit != otherLimit || ok != otherOK {
			fail("row order changed Brake")
		}
	}
}

func TestRuleBrakeChoosesUnmeasuredBuild(t *testing.T) {
	rows := []Seen{
		{Alive: true, Row: Row{ID: "build", Kind: Build, Side: Unix, State: Running}},
		{Alive: true, Row: Row{ID: "agent", Kind: Agent, Side: Unix, State: Running, Held: Memory{Local: 500 * MB}}},
	}
	at := time.Unix(10, 0)
	first := Reading{At: at, Free: Memory{Local: BrakeAt - 1}}
	second := first
	second.At = second.At.Add(BrakeApart)
	if victim, _, stop := (MemoryRules{}).Brake(first, second, rows); !stop || victim != "build" {
		t.Fatal("brake chose nobody with two running jobs under the local threshold")
	}
}

func TestRuleBrakeWaitsForUnmeasuredStoppingGroup(t *testing.T) {
	stopping := Seen{Row: Row{ID: "stopping", State: Stopping, Side: Unix}, Quiet: QuietAfter}
	build := ruleTestRow("next", Unix, Running, 100, 10)
	build.Row.Kind = Build
	first := Reading{At: time.Unix(10, 0), Free: Memory{Local: BrakeAt - 1}}
	second := first
	second.At = first.At.Add(BrakeApart)
	if _, _, stop := (MemoryRules{}).Brake(first, second, []Seen{stopping, build}); stop {
		t.Fatal("selected another group while an unmeasured group was stopping")
	}
	if id, _, stop := (MemoryRules{}).Brake(first, second, []Seen{build}); !stop || id != build.Row.ID {
		t.Fatal("did not resume braking after the stopping reservation was removed")
	}
}

func TestRuleRecoveryProbeDoesNotBlockAdmission(t *testing.T) {
	ask := ruleTestRow("new", Windows, Waiting, 512, 0).Row
	recovery := ruleTestRow("old", Ubuntu, Recovering, 3000, 0)
	recovery.Row.Loose = true
	recovery.Row.Note = "Could not verify whether the job group is empty"
	r := Reading{Free: ruleTestMemory(2000), Total: ruleTestMemory(8000)}
	for _, duringProbe := range []bool{false, true} {
		recovery.Alive, recovery.Unsure = duringProbe, !duringProbe
		if answer := (MemoryRules{}).Decide(ask, []Seen{recovery}, r); !answer.Yes {
			t.Errorf("during probe %v: %+v", duringProbe, answer)
		}
	}
}

func TestRuleOldestFitsAfterLocalRelief(t *testing.T) {
	older := ruleTestRow("old", Ubuntu, Waiting, 750, 0)
	younger := ruleTestRow("new", Ubuntu, Waiting, 512, 0)
	older.Row.Asked, younger.Row.Asked = time.Unix(1, 0), time.Unix(2, 0)
	older.Row.Short, older.Row.Note = Local, runLocalShortNote
	reading := Reading{At: time.Unix(3, 0), Free: ruleTestMemory(1300), Total: ruleTestMemory(8000)}
	rows := []Seen{younger, older}
	if next, _ := (MemoryRules{}).Next(rows, reading); next != "new" {
		t.Errorf("while older request cannot fit: %q", next)
	}
	reading.Free = ruleTestMemory(1600)
	if next, _ := (MemoryRules{}).Next(rows, reading); next != "old" {
		t.Errorf("after relief: %q", next)
	}
}

func TestRuleShortOlderRequestGetsTenSecondsOfBypassing(t *testing.T) {
	older := ruleTestRow("old", Unix, Waiting, 750, 0)
	younger := ruleTestRow("new", Unix, Waiting, 512, 0)
	older.Row.Asked, younger.Row.Asked = time.Unix(10, 0), time.Unix(11, 0)
	rows := []Seen{younger, older}
	r := Reading{At: time.Unix(19, 0), Free: ruleTestMemory(1300), Total: ruleTestMemory(8000)}
	if next, _ := (MemoryRules{}).Next(rows, r); next != "new" {
		t.Fatalf("younger should fit during bypass window: %q", next)
	}
	r.At = time.Unix(20, 0)
	if next, _ := (MemoryRules{}).Next(rows, r); next != "" {
		t.Fatalf("younger consumed the older job's limiting memory: %q", next)
	}
	r.Free = ruleTestMemory(1600)
	if next, _ := (MemoryRules{}).Next(rows, r); next != "old" {
		t.Fatalf("earliest request after relief: %q", next)
	}
}

func TestRuleHostReservationDoesNotBlockGuestAtItsLimit(t *testing.T) {
	earlier := ruleTestRow("windows-waiting", Windows, Waiting, 512, 0)
	later := ruleTestRow("ubuntu-waiting", Ubuntu, Waiting, 512, 0)
	active := ruleTestRow("ubuntu-running", Ubuntu, Running, 512, 500)
	earlier.Row.Asked, later.Row.Asked = time.Unix(1, 0), time.Unix(2, 0)
	rows := []Seen{later, active, earlier}
	r := Reading{
		At: time.Unix(12, 0), Free: ruleTestMemory(2000), Total: ruleTestMemory(8000),
		GuestMost: 4000 * MB, GuestHolds: ruleTestMemory(3990),
	}
	r.Free[Physical] = 1200 * MB
	if next, _ := (MemoryRules{}).Next(rows, r); next != later.Row.ID {
		t.Fatalf("guest with no extra Windows memory should start: selected %q", next)
	}
	r.GuestHolds[Physical] = 3980 * MB
	if next, _ := (MemoryRules{}).Next(rows, r); next != "" {
		t.Fatalf("guest that could take more Windows memory must wait: selected %q", next)
	}
}

// The computer of December 31: eleven chats at rest, 2.1 GB free in Windows, 6 GB in Ubuntu. Every
// start waited, because each chat kept back what it had not used of its estimate.
func ruleOpenChats() ([]Seen, Reading) {
	var rows []Seen
	for i, held := range []uint64{76, 98, 115, 181, 121, 94, 112, 133, 161, 1140, 80} {
		row := ruleTestRow(fmt.Sprintf("chat-%d", i), Ubuntu, Running, 300, held)
		row.Row.Kind = Agent
		row.Row.Asked, row.Row.Wrote = time.Unix(100, 0), time.Unix(700, 0)
		rows = append(rows, row)
	}
	rows[8].Row.Expected = ruleTestMemory(750)
	return rows, Reading{
		At: time.Unix(700, 0), Free: Memory{Local: 6000 * MB, Physical: 2100 * MB, Commit: 9000 * MB},
		Total: Memory{Local: 10956 * MB, Physical: 24395 * MB, Commit: 40000 * MB}, GuestMost: 10956 * MB,
		GuestHolds: Memory{Physical: 8359 * MB, Commit: 9493 * MB},
	}
}

func TestRuleOpenChatsKeepNothingBack(t *testing.T) {
	rows, r := ruleOpenChats()
	for _, side := range []Side{Ubuntu, Windows} {
		ask := ruleTestRow("new", side, Waiting, 512, 0).Row
		if answer := (MemoryRules{}).Decide(ask, rows, r); !answer.Yes {
			t.Errorf("%s job of 512 MB with 2100 MB free: %+v", side, answer)
		}
		r.Free[Physical] = 1212 * MB
		if answer := (MemoryRules{}).Decide(ask, rows, r); !answer.Yes {
			t.Errorf("%s job that just fits: %+v", side, answer)
		}
		r.Free[Physical] = 1211 * MB
		if answer := (MemoryRules{}).Decide(ask, rows, r); answer.Yes {
			t.Errorf("%s job started though its own need does not fit", side)
		}
		r.Free[Physical] = 2100 * MB
	}
}

func TestRuleChatStillLoadingCounts(t *testing.T) {
	rows, r := ruleOpenChats()
	r.Free[Physical] = 1300 * MB
	ask := ruleTestRow("new", Ubuntu, Waiting, 512, 0).Row
	rows[0].Row.Wrote = rows[0].Row.Asked.Add(chatLoads - time.Millisecond)
	if answer := (MemoryRules{}).Decide(ask, rows, r); answer.Yes {
		t.Error("what a chat still loads was given away")
	}
	rows[0].Row.Wrote = rows[0].Row.Asked.Add(chatLoads)
	if answer := (MemoryRules{}).Decide(ask, rows, r); !answer.Yes {
		t.Errorf("a loaded chat held a start back: %+v", answer)
	}
}

// What Ubuntu holds and can give away costs Windows nothing more: such a job starts though Windows has
// little left. What the running ones will still take of it is not there twice.
func TestRuleGuestTakesItsOwnMemoryFirst(t *testing.T) {
	rows, r := ruleOpenChats()
	r.Free[Physical] = 800 * MB
	ask := ruleTestRow("new", Ubuntu, Waiting, 512, 0).Row
	for _, tc := range []struct {
		own  uint64
		side Side
		free uint64
		want bool
	}{
		{0, Ubuntu, 800, false}, {411, Ubuntu, 800, false}, {412, Ubuntu, 800, true}, {3000, Ubuntu, 800, true},
		{3000, Ubuntu, 699, false}, {3000, Windows, 800, false},
	} {
		ask.Side, r.GuestOwn, r.Free[Physical] = tc.side, tc.own*MB, tc.free*MB
		if answer := (MemoryRules{}).Decide(ask, rows, r); answer.Yes != tc.want {
			t.Errorf("%s, own %d, Windows %d: %+v", tc.side, tc.own, tc.free, answer)
		}
	}
	growing := ruleTestRow("build", Ubuntu, Running, 1000, 200)
	ask.Side, r.Free[Physical] = Ubuntu, 800*MB
	for own, want := range map[uint64]bool{1211: false, 1212: true} {
		r.GuestOwn = own * MB
		if answer := (MemoryRules{}).Decide(ask, append(rows, growing), r); answer.Yes != want {
			t.Errorf("beside a build that will take 800 MB, own %d: %+v", own, answer)
		}
	}
	// A job of Windows that waits longer holds back only what comes from Windows.
	earlier := ruleTestRow("windows", Windows, Waiting, 3000, 0)
	earlier.Row.Asked, ask.Asked = time.Unix(600, 0), time.Unix(650, 0)
	waiting := append(rows, earlier, Seen{Alive: true, Row: ask})
	for own, want := range map[uint64]string{0: "", 3000: "new"} {
		r.GuestOwn, r.Free[Physical] = own*MB, 2000*MB
		if next, _ := (MemoryRules{}).Next(waiting, r); next != want {
			t.Errorf("own %d behind a job of Windows: %q", own, next)
		}
	}
}
