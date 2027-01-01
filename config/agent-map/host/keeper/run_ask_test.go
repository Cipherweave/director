package keeper

import (
	"context"
	"errors"
	"fmt"
	"os"
	"slices"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"
)

func TestRunAskRetriesTransientFaults(t *testing.T) {
	for _, name := range []string{"hold", "rows", "remembered", "quick", "read", "write starting", "lock"} {
		t.Run(name, func(t *testing.T) {
			s, k := newRunSim(t)
			failed := false
			s.fault = func(call string) error {
				if call == "rows" && name == "rows" && !slices.Contains(s.steps, "remembered") {
					return nil
				}
				if call == name && !failed {
					failed = true
					return errors.New("temporary " + name)
				}
				return nil
			}
			s.endsOnTick()
			result, err := s.job(context.Background(), k, runRequest())
			if !failed || err != nil || result.End != Finished || s.starts != 1 {
				t.Fatalf("result %+v error %v starts %d", result, err, s.starts)
			}
		})
	}
}

func TestRunAskUsesLastErrorAtDeadline(t *testing.T) {
	s, k := newRunSim(t)
	start := s.now
	s.fault = func(call string) error {
		if call == "quick" {
			return fmt.Errorf("sample at %s", s.now.Sub(start))
		}
		return nil
	}
	result, err := s.job(context.Background(), k, runRequest())
	if err == nil || !strings.Contains(err.Error(), "sample at 1m0s") || s.now.Sub(start) != NobodyToAsk || result.End != Failed {
		t.Fatalf("result %+v error %v elapsed %s", result, err, s.now.Sub(start))
	}
}

func TestRunAskKeepsPublishedYes(t *testing.T) {
	for _, name := range []string{"remember", "unlock"} {
		t.Run(name, func(t *testing.T) {
			s, k := newRunSim(t)
			s.fault = func(call string) error {
				if call == name {
					return errors.New("temporary " + name)
				}
				return nil
			}
			s.endsOnTick()
			result, err := s.job(context.Background(), k, runRequest())
			if err != nil || !result.Answer.Yes || result.End != Finished || len(result.Beside) == 0 || s.locked {
				t.Fatalf("result %+v error %v lock held %v", result, err, s.locked)
			}
		})
	}
}

func TestRunFinishBoundsLostWait(t *testing.T) {
	_, k := newRunSim(t)
	wait := make(chan runExit, 1)
	t.Cleanup(func() { wait <- runExit{} })
	j := runJob{k: k, started: true, wait: wait}
	result := RunResult{End: StoppedByYou}
	done := make(chan error, 1)
	go func() { done <- j.finish(&result) }()
	select {
	case err := <-done:
		if err != nil || result.ExitCode != -1 || len(j.beside) == 0 {
			t.Fatalf("result %+v faults %v err %v", result, j.beside, err)
		}
	case <-time.After(11 * time.Second):
		t.Fatal("finish still waiting after 11 seconds")
	}
}

func TestRunWatchSharesRowScans(t *testing.T) {
	s, k := newRunSim(t)
	started := s.now
	s.onStart = func(*runSimGroup) { s.steps = nil; started = s.now }
	s.onWait = func() {
		if s.starts > 0 && s.now.Sub(started) == 4*time.Second {
			s.groups["job"].done <- runExit{}
		}
	}
	result, err := s.job(context.Background(), k, runRequest())
	calls := 0
	for _, step := range s.steps {
		if step == "rows" {
			calls++
		}
	}
	if err != nil || result.End != Finished || calls != 4 {
		t.Fatalf("after start: %d row scans in four seconds, result %+v error %v", calls, result, err)
	}
}

type runScanFixture struct {
	Folder
	native Folder
	scans  int
}

func (f *runScanFixture) Rows() ([]Seen, error) {
	f.scans++
	return f.native.Rows()
}

func TestRunWatchCPU(t *testing.T) {
	count, err := strconv.Atoi(os.Getenv("DIRECTOR_WATCH_ROWS"))
	if err != nil || count < 1 {
		t.Skip("set DIRECTOR_WATCH_ROWS to enable the CPU fixture")
	}
	native := testFolder(t)
	for i := range count {
		row := testFolderRow(fmt.Sprintf("sample-%d", i))
		file, err := native.Hold(row)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = file.Close() })
	}
	s, k := newRunSim(t)
	fixture := &runScanFixture{Folder: s, native: native}
	k.folder = fixture
	k.history = nil
	s.free = BrakeAt - 1
	group, err := s.Make("watch")
	if err != nil {
		t.Fatal(err)
	}
	j := runJob{k: k, group: group, row: Row{ID: "watch", State: Running, Kind: Build, Side: Unix, Checked: true}, wait: make(chan runExit)}
	j.file, _ = s.Hold(j.row)
	defer j.file.Close()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	stop := s.now.Add(10 * time.Minute)
	s.onWait = func() {
		if !s.now.Before(stop) {
			cancel()
		}
	}
	if end, err := j.watch(ctx, ctx); end != Interrupted || err != nil {
		t.Fatalf("watch returned %v, %v", end, err)
	}
	t.Logf("rows=%d simulated_minutes=10 scans=%d", count, fixture.scans)
}

func TestRunLockedBrakeReadsFreshRows(t *testing.T) {
	s, k := newRunSim(t)
	s.free = BrakeAt - 1
	j := runJob{k: k, watching: true, row: Row{ID: "job", Kind: Build, Side: Unix, State: Running}}
	j.file, _ = s.Hold(j.row)
	if _, err := j.watchRows(); err != nil {
		t.Fatal(err)
	}
	s.rows["other"] = Seen{Alive: true, Row: Row{ID: "other", State: Stopping}}
	first := Reading{At: s.now.Add(-BrakeApart), Free: Memory{Local: s.free}}
	var next time.Time
	if stop, err := j.brake(context.Background(), s.now, &first, &next); stop || err != nil || !first.At.IsZero() {
		t.Fatalf("stop %v, error %v, first %+v", stop, err, first)
	}
}

type runNativeUnlockFault struct {
	Folder
	native Folder
	mine   *nativeFile
}

func (f runNativeUnlockFault) Lock(ctx context.Context, _ File, _ func(Row)) (func() error, error) {
	unlock, err := f.native.Lock(ctx, f.mine, nil)
	if err != nil {
		return nil, err
	}
	return func() error {
		// Make the native unlock's row update fail validation. The gate
		// must still close even when writing the unlocked row fails.
		f.mine.mu.Lock()
		version := f.mine.row.Version
		f.mine.row.Version = 0
		f.mine.mu.Unlock()
		err := unlock()
		f.mine.mu.Lock()
		f.mine.row.Version = version
		f.mine.mu.Unlock()
		return err
	}, nil
}

func TestRunAdmissionUnlockErrorLeavesNativeLockFree(t *testing.T) {
	row := Row{ID: "job", State: Waiting, Asked: time.Unix(10, 0), Side: Unix, Expected: Memory{Local: MB}}
	fake := &runAdmissionFake{row: row}
	folder := testFolder(t)
	file, err := folder.Hold(testFolderRow("unlock-fixture"))
	if err != nil {
		t.Fatal(err)
	}
	defer file.Close()
	k := New(Parts{Folder: runNativeUnlockFault{Folder: runAdmissionStored{Folder: fake}, native: folder, mine: file.(*nativeFile)}, Reader: fake, Rules: MemoryRules{}, Clock: runFixedClock{at: row.Asked}})
	result, err := k.admit(context.Background(), fake, &row, nil, false)
	if !result.answer.Yes || row.State != Starting || err == nil || !strings.Contains(err.Error(), "keeper row lacks a version") {
		t.Fatalf("admission %+v row %+v error %v", result, row, err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	unlock, err := folder.Lock(ctx, nil, nil)
	if err != nil {
		t.Fatalf("native lock could not be acquired again: %v", err)
	}
	if err := unlock(); err != nil {
		t.Fatal(err)
	}
}

type runAdmissionStored struct{ Folder }

func (runAdmissionStored) Remember(string, Answer) error { return nil }

func TestRunAskRejectsWrongStateImmediately(t *testing.T) {
	s, k := newRunSim(t)
	j := runJob{k: k, row: Row{ID: "job", State: Stopping}}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	s.onWait = cancel
	if _, err := j.ask(ctx, false); !errors.Is(err, errRunTransition) || len(s.steps) != 0 {
		t.Fatalf("error %v, calls %v", err, s.steps)
	}
}

func TestRunUnavailableReadingDeadline(t *testing.T) {
	s, k := newRunSim(t)
	k.reader = ReaderFuncs{Fast: s.Quick, All: func() (Reading, error) {
		return Reading{At: s.now, Total: Memory{Local: KeepFree + 10*MB}}, nil
	}}
	start := s.now
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	s.onWait = func() {
		if s.now.Sub(start) > 2*NobodyToAsk {
			cancel()
		}
	}
	_, err := s.job(ctx, k, runRequest())
	if errors.Is(err, context.Canceled) || s.now.Sub(start) > NobodyToAsk+AskAgain {
		t.Fatalf("missing required counter still waiting at %s: %v", s.now.Sub(start), err)
	}
}

func TestRunRetainsAnswerOnFullDisk(t *testing.T) {
	s, k := newRunSim(t)
	s.fault = func(call string) error {
		if call == "remember" {
			return syscall.ENOSPC
		}
		return nil
	}
	s.endsOnTick()
	_, err := s.job(context.Background(), k, runRequest())
	if s.starts != 1 || s.rows["job"].Alive || !s.rows["job"].Row.AnswerPending {
		t.Fatalf("starts=%d, expected a retained pending row after ENOSPC, returned %v", s.starts, err)
	}
	s.fault = nil
	if err := k.Clean(context.Background()); err != nil || !s.answers["job"].Yes || len(s.rows) != 0 {
		t.Fatalf("recovery failed to replay the answer before removing the row: %v, %v, %v", err, s.answers, s.rows)
	}
}

func TestRunManualMissingReadingStartsUnchecked(t *testing.T) {
	s, k := newRunSim(t)
	k.reader = ReaderFuncs{Fast: s.Quick, All: func() (Reading, error) {
		return Reading{At: s.now, Total: Memory{Local: KeepFree + 10*MB}}, nil
	}}
	request := runRequest()
	request.Kind, request.Manual = Agent, true
	start := s.now
	s.endsOnTick()
	s.onStart = func(*runSimGroup) {
		if s.rows["job"].Row.Checked || s.now.Sub(start) != runManualWait {
			t.Errorf("expected unchecked launch after %s, got %+v at %s", runManualWait, s.rows["job"], s.now.Sub(start))
		}
	}
	result, err := s.job(context.Background(), k, request)
	if err != nil || result.End != Finished || s.starts != 1 {
		t.Fatalf("result=%+v err=%v starts=%d", result, err, s.starts)
	}
}

// A chat that comes back after an update, or one an agent opens, is not opened by hand. Without
// Windows it stood there for good.
func TestAgentStartsUncheckedAfterAMinute(t *testing.T) {
	s, k := newRunSim(t)
	s.fault = func(call string) error {
		if call == "hold" {
			return ErrNoWindows
		}
		return nil
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	start := s.now
	s.onWait = func() {
		if s.starts != 0 || s.now.Sub(start) > 2*NobodyToAsk {
			cancel()
		}
	}
	var unchecked bool
	req := runRequest()
	req.Kind = Agent
	req.Changed = func(row Row) { unchecked = unchecked || (row.State == Running && !row.Checked) }
	_, err := s.job(ctx, k, req)
	if waited := s.now.Sub(start); s.starts != 1 || waited < NobodyToAsk || waited > NobodyToAsk+2*time.Second {
		t.Fatalf("starts=%d after %s: %v", s.starts, waited, err)
	}
	if !unchecked {
		t.Error("the row does not say that nobody was asked")
	}
}

// The link to Windows needs a moment at each start: until then nobody knows that it cannot be asked.
func TestNoReasonBeforeWindowsHadAMoment(t *testing.T) {
	for _, late := range []time.Duration{AskAgain, 10 * time.Second} {
		s, k := newRunSim(t)
		start := s.now
		s.fault = func(call string) error {
			if call == "hold" && s.now.Sub(start) < late {
				return ErrNoWindows
			}
			return nil
		}
		s.endsOnTick()
		var said []time.Duration
		req := runRequest()
		req.Changed = func(row Row) {
			if strings.Contains(row.Note, ErrNoWindows.Error()) {
				said = append(said, s.now.Sub(start))
			}
		}
		if _, err := s.job(context.Background(), k, req); err != nil || s.starts != 1 {
			t.Fatalf("starts=%d: %v", s.starts, err)
		}
		if late < whyAfter && len(said) != 0 {
			t.Errorf("ready after %s, and still it said that Windows cannot be asked", late)
		}
		if late > whyAfter && (len(said) == 0 || said[0] < whyAfter || said[0] > whyAfter+2*AskAgain) {
			t.Errorf("not ready for %s: the reason came at %v", late, said)
		}
	}
}

func TestRunOneSlowFailedReadDoesNotEndBuild(t *testing.T) {
	s, k := newRunSim(t)
	attempts := 0
	k.reader = ReaderFuncs{Fast: s.Quick, All: func() (Reading, error) {
		attempts++
		if attempts == 1 {
			s.now = s.now.Add(NobodyToAsk + AskAgain)
			return Reading{}, errors.New("one slow read")
		}
		return s.Read()
	}}
	s.endsOnTick()
	result, err := s.job(context.Background(), k, runRequest())
	if err != nil || result.End != Finished || s.starts != 1 {
		t.Fatalf("after one slow read: result %+v, starts %d, err %v", result, s.starts, err)
	}
}
