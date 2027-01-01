package keeper

import (
	"context"
	"errors"
	"fmt"
	"math/rand"
	"os/exec"
	"strings"
	"testing"
	"time"
)

type runSim struct {
	noLease                                 bool // no place for the order of unchecked starts
	waits                                   int
	t                                       *testing.T
	now                                     time.Time
	rows                                    map[string]Seen
	answers                                 map[string]Answer
	groups                                  map[string]*runSimGroup
	free                                    uint64
	locked, alone, offline, lockStuck, stay bool
	starts, peakWrites                      int
	steps                                   []string
	failAt                                  int
	fault                                   func(string) error
	untimed                                 func() bool
	onWait                                  func()
	onStage                                 func()
	onStart                                 func(*runSimGroup)
	onEnd                                   func(*runSimGroup)
	named                                   Row
	groupNote                               string
}

func newRunSim(t *testing.T) (*runSim, *Keeper) {
	s := &runSim{t: t, now: time.Unix(10, 0), free: KeepFree + 2*MB,
		rows: map[string]Seen{}, answers: map[string]Answer{}, groups: map[string]*runSimGroup{}}
	k := New(Parts{Folder: s, Groups: s, Reader: s, Rules: MemoryRules{}, Clock: s, History: s})
	k.recoverAsync = func(work func()) { work() }
	k.waitCommand = func(Launch, context.CancelFunc) <-chan runExit { s.waits++; return s.groups["job"].done }
	return s, k
}

func (s *runSim) event(name string) error {
	s.steps = append(s.steps, name)
	if len(s.steps) == s.failAt {
		return fmt.Errorf("injected %s", name)
	}
	if s.fault != nil {
		return s.fault(name)
	}
	return nil
}

func (s *runSim) Now() time.Time { return s.now }
func (s *runSim) Wait(ctx context.Context, duration time.Duration) error {
	if s.locked {
		s.t.Error("wait under admission lock")
	}
	if err := s.event("wait clock"); err != nil {
		return err
	}
	s.now = s.now.Add(duration)
	if s.onWait != nil {
		s.onWait()
	}
	return ctx.Err()
}
func (s *runSim) Expected(_, _ string, _ EstimateClass) (uint64, error) {
	return MB, s.event("expected")
}
func (s *runSim) Record(_, _ string, peak uint64) error {
	if !s.locked || peak != MB {
		s.t.Errorf("peak %d, locked %v", peak, s.locked)
	}
	s.peakWrites++
	return s.event("record")
}
func (s *runSim) Hold(row Row) (File, error) {
	if err := s.event("hold"); err != nil {
		return nil, err
	}
	if s.offline {
		return nil, ErrNoWindows
	}
	if _, found := s.rows[row.ID]; found {
		return nil, ErrHeld
	}
	row.Asked = s.now
	s.rows[row.ID] = Seen{Row: row, Alive: true}
	return runSimFile{s, row.ID}, nil
}
func (s *runSim) Take(id string) (File, Row, error) {
	if err := s.event("take"); err != nil {
		return nil, Row{}, err
	}
	seen, found := s.rows[id]
	if !found {
		return nil, Row{}, ErrGone
	}
	if seen.Alive {
		return nil, Row{}, ErrHeld
	}
	seen.Alive = true
	s.rows[id] = seen
	return runSimFile{s, id}, seen.Row, nil
}
func (s *runSim) Alone(context.Context) (func(), error) {
	if err := s.event("alone"); err != nil {
		s.noLease = true
		return nil, err
	}
	if s.alone {
		return nil, errors.New("two unchecked starters")
	}
	s.alone = true
	return func() { s.alone = false }, nil
}
func (s *runSim) Rows() ([]Seen, error) {
	if err := s.event("rows"); err != nil {
		return nil, err
	}
	if s.offline {
		return nil, ErrNoWindows
	}
	rows := make([]Seen, 0, len(s.rows))
	for _, row := range s.rows {
		rows = append(rows, row)
	}
	return rows, nil
}
func (s *runSim) Lock(ctx context.Context, _ File, named func(Row)) (func() error, error) {
	if err := s.event("lock"); err != nil {
		return nil, err
	}
	if s.offline {
		return nil, ErrNoWindows
	}
	if s.lockStuck {
		if named != nil {
			named(s.named)
		}
		return nil, context.DeadlineExceeded
	}
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	if s.locked {
		s.t.Fatal("lock acquired twice")
	}
	s.locked = true
	return func() error { s.locked = false; return s.event("unlock") }, nil
}
func (s *runSim) Remember(id string, answer Answer) error {
	if err := s.event("remember"); err != nil {
		return err
	}
	if !s.locked {
		s.t.Error("remember outside lock")
	}
	if _, found := s.answers[id]; !found {
		s.answers[id] = answer
	}
	return nil
}
func (s *runSim) Remembered(id string) (Answer, bool, error) {
	if err := s.event("remembered"); err != nil {
		return Answer{}, false, err
	}
	answer, found := s.answers[id]
	return answer, found, nil
}
func (s *runSim) Read() (Reading, error) {
	return s.read("read")
}
func (s *runSim) Quick() (Reading, error) { return s.read("quick") }
func (s *runSim) read(name string) (Reading, error) {
	if err := s.event(name); err != nil {
		return Reading{}, err
	}
	if s.offline {
		return Reading{}, ErrNoWindows
	}
	at := s.now
	if name == "quick" && s.untimed != nil && s.untimed() {
		at = time.Time{}
	}
	return Reading{At: at, Free: Memory{Local: s.free}, Total: Memory{Local: KeepFree + 10*MB}}, nil
}

type runSimFile struct {
	sim *runSim
	id  string
}

func (f runSimFile) Write(row Row) error {
	if err := f.sim.event("write " + string(row.State)); err != nil {
		return err
	}
	row.Asked = f.sim.rows[f.id].Row.Asked
	f.sim.rows[f.id] = Seen{Row: row, Alive: true}
	return nil
}
func (f runSimFile) Close() error {
	err := f.sim.event("close row")
	if err == nil {
		delete(f.sim.rows, f.id)
	} else {
		seen := f.sim.rows[f.id]
		seen.Alive = false
		f.sim.rows[f.id] = seen
	}
	return err
}
func (f runSimFile) Release() error {
	err := f.sim.event("release row")
	seen := f.sim.rows[f.id]
	seen.Alive = false
	f.sim.rows[f.id] = seen
	return err
}

type runSimGroup struct {
	sim             *runSim
	identity        Identity
	done            chan runExit
	running, closed bool
}

func (s *runSim) Make(id string) (Group, error) {
	if err := s.event("make"); err != nil {
		return nil, err
	}
	g := &runSimGroup{sim: s, identity: Identity{How: "fake", Name: id, Number: "one", Certain: true}, done: make(chan runExit, 1)}
	s.groups[id] = g
	return g, nil
}
func (s *runSim) Find(id Identity) (Group, error) {
	if err := s.event("find"); err != nil {
		return nil, err
	}
	g, found := s.groups[id.Name]
	if !found || (id.How != "" && g.identity != id) {
		return nil, ErrGone
	}
	if !g.identity.Certain {
		return nil, errGroupUncertain
	}
	return g, nil
}
func (g *runSimGroup) Identity() Identity { return g.identity }
func (g *runSimGroup) Note() string       { return g.sim.groupNote }
func (g *runSimGroup) Start(*exec.Cmd) (func() error, error) {
	if err := g.sim.event("stage"); err != nil {
		return nil, err
	}
	if g.sim.onStage != nil {
		g.sim.onStage()
	}
	return func() error {
		s := g.sim
		if err := s.event("run"); err != nil {
			return err
		}
		if row, ok := s.rows[g.identity.Name]; !s.alone && !s.noLease && (!ok || row.Row.Group == nil || row.Row.State != Starting) {
			s.t.Error("command ran without its starting reservation or unchecked lease")
		}
		if s.locked {
			s.t.Error("command released under lock")
		}
		g.running = true
		s.starts++
		if s.onStart != nil {
			s.onStart(g)
		}
		return nil
	}, nil
}
func (g *runSimGroup) Held() (Memory, error) { return Memory{Local: MB}, g.sim.event("held") }
func (g *runSimGroup) Empty() (bool, error)  { return !g.running, g.sim.event("empty") }
func (g *runSimGroup) End(context.Context) error {
	if err := g.sim.event("end"); err != nil {
		return err
	}
	if g.sim.onEnd != nil {
		g.sim.onEnd(g)
	}
	if !g.sim.stay {
		g.running = false
	}
	select {
	case g.done <- runExit{}:
	default:
	}
	return nil
}
func (g *runSimGroup) Close() error {
	err := g.sim.event("close group")
	g.closed = true
	if !g.sim.stay {
		g.running = false
	}
	select {
	case g.done <- runExit{}:
	default:
	}
	return err
}

func runRequest() Request { return Request{ID: "job", Kind: Build, Side: Unix, Class: EstimateBuild} }
func (s *runSim) job(ctx context.Context, k *Keeper, request Request) (RunResult, error) {
	return k.Run(ctx, request, Command(&exec.Cmd{}))
}
func (s *runSim) endsOnTick() {
	s.onWait = func() {
		if g := s.groups["job"]; g != nil && g.running {
			select {
			case g.done <- runExit{}:
			default:
			}
		}
		// The fake wait goroutine must be scheduled even with a manual clock.
		if s.now.Sub(time.Unix(10, 0)) > 10*time.Minute {
			s.t.Fatal("job failed to finish")
		}
	}
}
func (s *runSim) dead(id string, state State, identity *Identity) {
	s.rows[id] = Seen{Row: Row{ID: id, Side: Unix, State: state, Group: identity, Expected: Memory{Local: MB}}}
}

func TestRunSequence01HolderAndDeadline(t *testing.T) {
	s, k := newRunSim(t)
	s.lockStuck = true
	s.named = Row{ID: "holder"}
	request := runRequest()
	request.Named = func(owner Row) {
		if owner.ID != "holder" {
			t.Errorf("named %q", owner.ID)
		}
	}
	result, err := s.job(context.Background(), k, request)
	if err == nil || !strings.Contains(err.Error(), "nobody could be asked") || result.End != Failed || s.starts != 0 || s.locked || len(s.rows) != 0 {
		t.Fatalf("result %+v, error %v, starts %d, rows %v", result, err, s.starts, s.rows)
	}
}

func TestRunSequence02UnreadableDeadRow(t *testing.T) {
	s, k := newRunSim(t)
	group, _ := s.Make("dead")
	s.dead("dead", "", nil)
	if err := k.Clean(context.Background()); err != nil {
		t.Fatal(err)
	}
	if len(s.rows) != 0 || !group.(*runSimGroup).closed {
		t.Fatalf("rows %v, group %v", s.rows, group)
	}
}

func TestRunSequence03UnsureThenRepaired(t *testing.T) {
	s, k := newRunSim(t)
	s.rows["damaged"] = Seen{Row: Row{ID: "damaged"}, Alive: true, Unsure: true}
	s.onWait = func() {
		row := s.rows["job"]
		if row.Row.Note != "Waiting for a memory reading" || s.starts != 0 {
			t.Fatalf("row %+v, starts %d", row, s.starts)
		}
		delete(s.rows, "damaged")
		s.endsOnTick()
	}
	result, err := s.job(context.Background(), k, runRequest())
	if err != nil || result.End != Finished || s.starts != 1 {
		t.Fatalf("%+v %v", result, err)
	}
}

func TestRunSequence04OfflineBuildAndManualAgent(t *testing.T) {
	s, k := newRunSim(t)
	s.offline = true
	result, err := s.job(context.Background(), k, runRequest())
	if err == nil || result.End != Failed || s.starts != 0 || s.now.Sub(time.Unix(10, 0)) != NobodyToAsk {
		t.Fatalf("%+v %v at %v", result, err, s.now)
	}
	s, k = newRunSim(t)
	s.offline = true
	request := runRequest()
	request.Kind, request.Manual = Agent, true
	start := s.now
	s.onStart = func(*runSimGroup) {
		if !s.alone || s.now.Sub(start) != runManualWait {
			t.Errorf("manual start at %v with lease %v", s.now.Sub(start), s.alone)
		}
		s.offline = false
	}
	s.onWait = func() {
		if row, ok := s.rows["job"]; ok {
			if row.Row.Checked || row.Row.State != Running || s.alone {
				t.Errorf("sign-in %+v lease %v", row, s.alone)
			}
			s.endsOnTick()
		}
	}
	result, err = s.job(context.Background(), k, request)
	if err != nil || result.End != Finished || s.starts != 1 || s.alone || !s.answers["job"].Yes {
		t.Fatalf("%+v %v starts %d lease %v", result, err, s.starts, s.alone)
	}
}

// Seen on a Mac on 1 January 2027: with no folder for the order of unchecked starts either, the
// agent never started.
func TestRunAgentStartsWithoutAnyFolder(t *testing.T) {
	s, k := newRunSim(t)
	s.offline = true
	s.fault = func(call string) error {
		if call == "alone" {
			return errors.New("$HOME is not defined")
		}
		return nil
	}
	request := runRequest()
	request.Kind = Agent
	s.onStart = func(*runSimGroup) { s.endsOnTick() }
	start := s.now
	result, err := s.job(context.Background(), k, request)
	if s.starts != 1 || result.End != Finished || err != nil || s.now.Sub(start) < NobodyToAsk {
		t.Fatalf("%+v %v starts %d after %v", result, err, s.starts, s.now.Sub(start))
	}
}

func TestRunSequence05VisibleExistingReservation(t *testing.T) {
	s, k := newRunSim(t)
	s.free = KeepFree + MB
	s.rows["older"] = Seen{Alive: true, Row: Row{ID: "older", State: Running, Side: Unix, Expected: Memory{Local: MB}}}
	s.onWait = func() {
		if s.starts != 0 || s.rows["job"].Row.Short != Local {
			t.Fatalf("started against existing reservation: %v", s.rows)
		}
		delete(s.rows, "older")
		s.endsOnTick()
	}
	result, err := s.job(context.Background(), k, runRequest())
	if err != nil || result.End != Finished {
		t.Fatalf("%+v %v", result, err)
	}
}

func TestRunSequence06NextStartCleansDeadGroup(t *testing.T) {
	s, k := newRunSim(t)
	group, _ := s.Make("dead")
	g := group.(*runSimGroup)
	g.running = true
	s.dead("dead", Starting, &g.identity)
	s.onStart = func(*runSimGroup) {
		if g.running || !g.closed {
			t.Error("started before dead group cleaned")
		}
	}
	s.endsOnTick()
	result, err := s.job(context.Background(), k, runRequest())
	if err != nil || result.End != Finished {
		t.Fatalf("%+v %v", result, err)
	}
}

func TestRunSequence07StoppingResetsBrake(t *testing.T) {
	s, k := newRunSim(t)
	s.free = BrakeAt - 1
	job := &runJob{k: k, row: Row{ID: "job", Kind: Build, State: Running, Side: Unix, Held: Memory{Local: MB}}}
	job.file, _ = s.Hold(job.row)
	s.rows["other"] = Seen{Alive: true, Row: Row{ID: "other", State: Stopping}}
	first := Reading{At: s.now.Add(-BrakeApart), Free: Memory{Local: s.free}}
	var next time.Time
	stop, err := job.brake(context.Background(), s.now, &first, &next)
	if err != nil || stop || !first.At.IsZero() {
		t.Fatalf("stop %v first %+v error %v", stop, first, err)
	}
	delete(s.rows, "other")
	s.now = s.now.Add(BrakeApart)
	stop, err = job.brake(context.Background(), s.now, &first, &next)
	if err != nil || stop {
		t.Fatalf("stopped on the first new reading: %v %v", stop, err)
	}
	s.now = s.now.Add(BrakeApart)
	stop, err = job.brake(context.Background(), s.now, &first, &next)
	if err != nil || !stop || s.rows["job"].Row.State != Stopping {
		t.Fatalf("stop %v row %+v error %v", stop, s.rows["job"], err)
	}
}

func TestRunSequence08DifferentIdentitySurvivesRecovery(t *testing.T) {
	s, k := newRunSim(t)
	group, _ := s.Make("dead")
	g := group.(*runSimGroup)
	g.running = true
	old := g.identity
	old.Number = "old"
	s.dead("dead", Stopping, &old)
	if err := k.Clean(context.Background()); err != nil || !g.running || g.closed || len(s.rows) != 0 {
		t.Fatalf("running %v closed %v rows %v error %v", g.running, g.closed, s.rows, err)
	}
}

func TestRunSequence09SleepRechecksBeforeGate(t *testing.T) {
	s, k := newRunSim(t)
	s.onStage = func() { s.now = s.now.Add(StaleAfter + time.Second); s.free = KeepFree }
	s.onWait = func() {
		if s.starts != 0 || !s.answers["job"].Yes || s.rows["job"].Row.Short != Local {
			t.Fatalf("gate opened on stale reading: %v", s.steps)
		}
		s.free = KeepFree + MB
		s.endsOnTick()
	}
	result, err := s.job(context.Background(), k, runRequest())
	if err != nil || result.End != Finished || strings.Count(strings.Join(s.steps, "|"), "|remember|") != 1 {
		t.Fatalf("%+v %v %v", result, err, s.steps)
	}
}

func TestRunSequence10LooseAndUnverifiedRecovery(t *testing.T) {
	s, k := newRunSim(t)
	group, _ := s.Make("loose")
	g := group.(*runSimGroup)
	g.identity.Certain = false
	s.dead("loose", Running, &g.identity)
	seen := s.rows["loose"]
	seen.Row.Loose = true
	s.rows["loose"] = seen
	if err := k.Clean(context.Background()); err != nil || s.rows["loose"].Alive || s.rows["loose"].Row.State != Recovering {
		t.Fatalf("%v %v", s.rows, err)
	}
	group, _ = s.Make("stuck")
	g = group.(*runSimGroup)
	g.running, s.stay = true, true
	s.dead("stuck", Starting, &g.identity)
	if err := k.Clean(context.Background()); err == nil || s.rows["stuck"].Alive || s.rows["stuck"].Row.State != Recovering || !g.running {
		t.Fatalf("%v %v", s.rows, err)
	}
}

func TestRunSequence11AskerCancellationAndPersonStop(t *testing.T) {
	for _, running := range []bool{false, true} {
		t.Run(fmt.Sprint(running), func(t *testing.T) {
			s, k := newRunSim(t)
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			request := runRequest()
			request.Owner = "agent"
			want := Interrupted
			if running {
				want = StoppedByYou
				stop := make(chan struct{})
				request.Stop = stop
				s.onStart = func(*runSimGroup) { close(stop) }
			} else {
				s.free = KeepFree
				s.onWait = cancel
			}
			result, err := s.job(ctx, k, request)
			if (err == nil) != running || result.End != want || len(s.rows) != 0 {
				t.Fatalf("%+v %v %v", result, err, s.rows)
			}
		})
	}
}

func TestRunSequence12QueueTimeAndPassing(t *testing.T) {
	s, k := newRunSim(t)
	s.free = KeepFree + MB
	s.rows["large"] = Seen{Alive: true, Row: Row{ID: "large", Side: Unix, State: Waiting, Asked: s.now.Add(-time.Second), Expected: Memory{Local: 2 * MB}}}
	original := s.rows["large"].Row.Asked
	s.rows["damaged"] = Seen{Alive: true, Unsure: true, Row: Row{ID: "damaged"}}
	s.onWait = func() { delete(s.rows, "damaged"); s.endsOnTick() }
	request := runRequest()
	var passes []string
	request.Passes = func(ids []string) { passes = ids }
	s.onStart = func(*runSimGroup) {
		if fmt.Sprint(s.rows["job"].Row.Passes) != "[large]" {
			t.Errorf("published passes %v", s.rows["job"].Row.Passes)
		}
	}
	result, err := s.job(context.Background(), k, request)
	if err != nil || result.End != Finished || fmt.Sprint(passes) != "[large]" || s.rows["large"].Row.Asked != original {
		t.Fatalf("%+v %v passed %v", result, err, passes)
	}
}

func TestRunSequence13OwnKeeperWritesMemoryEnd(t *testing.T) {
	s, k := newRunSim(t)
	s.onStart = func(*runSimGroup) { s.free = BrakeAt - 1 }
	var ended time.Time
	s.onEnd = func(g *runSimGroup) {
		ended = s.now
		row := s.rows[g.identity.Name].Row
		if s.locked || row.State != Stopping || row.Note != runBrakeNote {
			t.Errorf("ending with row %+v, locked %v", row, s.locked)
		}
	}
	result, err := s.job(context.Background(), k, runRequest())
	if err != nil || result.End != StoppedForMemory || result.ExitCode != 0 || s.now.Sub(ended) != BrakeSettles || s.peakWrites != 1 || len(s.rows) != 0 {
		t.Fatalf("%+v %v elapsed %v peaks %d rows %v", result, err, s.now.Sub(ended), s.peakWrites, s.rows)
	}
}

func TestRunDuplicateWaitsForFirstAnswer(t *testing.T) {
	for _, interrupted := range []bool{false, true} {
		t.Run(fmt.Sprint(interrupted), func(t *testing.T) {
			s, k := newRunSim(t)
			s.rows["job"] = Seen{Alive: true, Row: Row{ID: "job", State: Waiting}}
			s.onWait = func() {
				if !interrupted {
					s.answers["job"] = Answer{Yes: true}
				}
				delete(s.rows, "job")
			}
			result, err := s.job(context.Background(), k, runRequest())
			if s.starts != 0 || (interrupted && (result.End != Interrupted || err == nil)) ||
				(!interrupted && (!errors.Is(err, ErrStartedAlready) || !result.Answer.Yes)) {
				t.Fatalf("%+v %v starts %d", result, err, s.starts)
			}
		})
	}
}

func TestRunEveryCallFault(t *testing.T) {
	scenarios := []struct {
		name    string
		prepare func(*runSim, *Request)
	}{
		{"checked", func(s *runSim, _ *Request) { s.endsOnTick() }},
		{"brake", func(s *runSim, _ *Request) { s.onStart = func(*runSimGroup) { s.free = BrakeAt - 1 } }},
		{"recovery", func(s *runSim, _ *Request) { _, _ = s.Make("dead"); s.dead("dead", Starting, nil); s.endsOnTick() }},
		{"retained", func(s *runSim, _ *Request) { s.stay = true; s.onStart = func(*runSimGroup) { s.free = BrakeAt - 1 } }},
		{"unchecked", func(s *runSim, request *Request) {
			request.Kind, request.Manual = Agent, true
			s.offline = true
			s.onStart = func(*runSimGroup) { s.offline = false }
			s.onWait = func() {
				if s.rows["job"].Row.State == Running {
					s.endsOnTick()
				}
			}
		}},
		{"duplicate", func(s *runSim, _ *Request) {
			s.rows["job"] = Seen{Alive: true, Row: Row{ID: "job", State: Waiting}}
			s.onWait = func() {
				if s.starts == 0 {
					delete(s.rows, "job")
					return
				}
				s.endsOnTick()
			}
		}},
	}
	for _, scenario := range scenarios {
		t.Run(scenario.name, func(t *testing.T) {
			baseline, k := newRunSim(t)
			request := runRequest()
			scenario.prepare(baseline, &request)
			baseline.steps = nil
			_, _ = baseline.job(context.Background(), k, request)
			for index, label := range baseline.steps {
				t.Run(fmt.Sprintf("%02d-%s", index+1, label), func(t *testing.T) {
					s, k := newRunSim(t)
					request := runRequest()
					scenario.prepare(s, &request)
					s.steps = nil
					s.failAt = index + 1
					result, err := s.job(context.Background(), k, request)
					if (err == nil && len(result.Beside) == 0) || s.locked || s.alone {
						t.Fatalf("error %v beside %v locked %v lease %v (%v)", err, result.Beside, s.locked, s.alone, s.steps)
					}
					for id, g := range s.groups {
						row, found := s.rows[id]
						if g.running && (!found || row.Alive || row.Row.State != Recovering || row.Row.Note == "") {
							t.Errorf("running group %s has no recovery row: %v", id, row)
						}
					}
					for _, row := range s.rows {
						if row.Alive && scenario.name != "duplicate" {
							t.Errorf("retained held row %+v", row)
						}
					}
				})
			}
		})
	}
}

func TestRunRandomAdmissions(t *testing.T) {
	const seed int64 = 123029
	t.Logf("seed %d", seed)
	random := rand.New(rand.NewSource(seed))
	s, k := newRunSim(t)
	const capacity = 8 * MB
	s.free = KeepFree + capacity
	for step := 0; step < 300; step++ {
		s.now = s.now.Add(AskAgain)
		if random.Intn(3) != 0 {
			id := fmt.Sprintf("job-%04d", step)
			_, err := s.Hold(Row{ID: id, Side: Unix, Kind: Build, Expected: Memory{Local: uint64(random.Intn(5)+1) * MB}, State: Waiting})
			if err != nil {
				t.Fatal(err)
			}
		} else {
			for stepBefore := 0; stepBefore < step; stepBefore++ {
				id := fmt.Sprintf("job-%04d", stepBefore)
				if row, ok := s.rows[id]; ok && row.Row.State == Starting {
					delete(s.rows, id)
					break
				}
			}
		}
		var reserved uint64
		for _, seen := range s.rows {
			if seen.Row.State == Starting {
				reserved += seen.Row.Expected[Local]
			}
		}
		if reserved > capacity {
			t.Fatalf("step %d reserved %d", step, reserved)
		}
		for {
			rows, _ := s.Rows()
			oracle := ""
			oldestReservation := ""
			for _, seen := range rows {
				row := seen.Row
				if row.State != Waiting {
					continue
				}
				if row.Expected[Local] <= capacity-reserved {
					if oracle == "" || row.ID < oracle {
						oracle = row.ID
					}
				} else if s.now.Sub(row.Asked) >= queueBypassFor && (oldestReservation == "" || row.ID < oldestReservation) {
					oldestReservation = row.ID
				}
			}
			if oldestReservation != "" && (oracle == "" || oldestReservation < oracle) {
				oracle = ""
			}
			if oracle == "" {
				for _, seen := range rows {
					row := seen.Row
					if row.State != Waiting {
						continue
					}
					result, err := k.admit(context.Background(), runSimFile{s, row.ID}, &row, nil, false)
					if err != nil || result.answer.Yes {
						t.Fatalf("step %d: %s started without capacity: %+v %v", step, row.ID, result, err)
					}
					break
				}
				break
			}
			for _, seen := range rows {
				row := seen.Row
				if row.State != Waiting || row.ID == oracle {
					continue
				}
				result, err := k.admit(context.Background(), runSimFile{s, row.ID}, &row, nil, false)
				if err != nil || result.answer.Yes {
					t.Fatalf("step %d: %s passed %s: %+v %v", step, row.ID, oracle, result, err)
				}
			}
			row := s.rows[oracle].Row
			result, err := k.admit(context.Background(), runSimFile{s, row.ID}, &row, nil, false)
			if err != nil || !result.answer.Yes {
				t.Fatalf("step %d: eligible %s waited: %+v %v", step, oracle, result, err)
			}
			reserved += row.Expected[Local]
			if reserved > capacity {
				t.Fatalf("step %d exceeded capacity after %s", step, oracle)
			}
		}
	}
}

func TestRunWaitResultIsConsumedOnce(t *testing.T) {
	s, k := newRunSim(t)
	s.onStart = func(group *runSimGroup) { group.done <- runExit{-1, errors.New("command wait failed")} }
	result, err := s.job(context.Background(), k, runRequest())
	if result.End != Failed || result.ExitCode != -1 || err == nil || !strings.Contains(err.Error(), "command wait failed") || s.waits != 1 {
		t.Fatalf("result %+v error %v wait calls %d", result, err, s.waits)
	}
}
