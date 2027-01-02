package keeper

import (
	"context"
	"errors"
	"fmt"
	"os"
	"time"
)

var ErrStartedAlready = errors.New("started already")

// Request contains public row labels and the history key. Manual applies only
// to an agent the person opened by hand. Stop distinguishes a person's stop
// from cancellation because the asker went away.
type Request struct {
	ID, Name, Owner, Project, Job string
	Kind                          Kind
	Side                          Side
	Keeper                        Process
	Partner                       *Process
	Class                         EstimateClass
	Manual                        bool
	Unchecked                     bool
	Stop                          <-chan struct{}
	Named                         func(Row)
	Passes                        func([]string)
	Changed                       func(Row)
	// Fault tells the first failure of each kind of look at a running job.
	Fault       func(kind string, err error)
	Log         string
	MemoryLimit uint64
}

type RunResult struct {
	Answer   Answer
	End      End
	Beside   []error // monitoring and cleanup failures alongside the job outcome
	ExitCode int     // -1 before execution, or if no exit code is available
}

type runJob struct {
	k             *Keeper
	request       Request
	row           Row
	file          File
	group         Group
	alone         func()
	started       bool
	answerPending bool
	requester     Row
	wait          <-chan runExit
	exit          runExit
	command       Launch
	peak          uint64
	measured      bool
	beside        []error
	faults, told  map[string]bool
	recovery      <-chan error
	nextRecovery  time.Time
	nextHeartbeat time.Time
	rowLost       bool
	notePending   bool
	faultAt       time.Time
	noteBefore    string
	watching      bool
	rowsAt        time.Time
	rows          []Seen
	rowsErr       error
}

func (k *Keeper) Run(ctx context.Context, request Request, command Launch) (result RunResult, err error) {
	result = RunResult{End: Failed, ExitCode: -1}
	if command == nil || !groupID.MatchString(request.ID) ||
		(request.Kind != Agent && request.Kind != Build) ||
		(request.Side != Windows && request.Side != Ubuntu && request.Side != Unix) {
		return result, errors.New("invalid keeper request or command")
	}
	ctx, cancel := context.WithCancel(ctx)
	stopped := make(chan struct{})
	defer func() { cancel(); <-stopped }()
	go func() {
		defer close(stopped)
		select {
		case <-request.Stop:
			cancel()
		case <-ctx.Done():
		}
	}()
	j := runJob{k: k, request: request}
	defer func() {
		if errors.Is(err, errDuplicateInterrupted) {
			result.End = Interrupted
		}
		if ctx.Err() != nil && result.End == Failed {
			result.End = Interrupted
			select {
			case <-request.Stop:
				result.End = StoppedByYou
			default:
			}
		}
		err = errors.Join(err, j.finish(&result))
		cancel()
		j.collectRecovery()
		result.Beside = append(result.Beside, j.beside...)
	}()

	outer := j.outerRow(ctx)
	if request.Kind == Build {
		j.requester = outer
	}
	if request.Kind == Build && outer.Kind == Build {
		setLaunchParent(command, outer.ID)
		return runNested(ctx, request, command)
	}
	setLaunchParent(command, request.ID)
	amount := uint64(request.Class)
	if k.history != nil {
		// The learned size only helps the estimate: without it the one of the class counts.
		if learned, err := k.history.Expected(request.Project, request.Job, request.Class); err != nil {
			j.observeFault("expected memory", err)
		} else {
			amount = learned
		}
	}
	expected := make(Memory)
	for _, limit := range ruleLimits {
		if ruleApplies(request.Side, limit) {
			expected[limit] = amount
		}
	}
	j.row, err = runTransition(Row{Version: 1, ID: request.ID, Name: request.Name,
		Kind: request.Kind, Side: request.Side, Owner: request.Owner, Log: request.Log, Keeper: request.Keeper,
		Partner: request.Partner, Expected: expected, Asked: k.clock.Now()}, Waiting)
	if err != nil {
		return result, err
	}
	j.changed(j.row)
	var admission runAdmission
	if request.Unchecked && request.Kind == Agent {
		admission, err = j.startUnchecked(ctx)
	} else {
		admission, err = j.ask(ctx, false)
	}
	result.Answer = admission.answer
	if err != nil {
		return result, err
	}
	if err := ctx.Err(); err != nil {
		return result, err
	}
	j.group, err = k.groups.Make(request.ID)
	if err != nil {
		return result, fmt.Errorf("make group: %w", err)
	}
	if request.MemoryLimit != 0 {
		if group, ok := j.group.(interface{ SetMemoryLimit(uint64) error }); ok {
			if err := group.SetMemoryLimit(request.MemoryLimit); err != nil {
				return result, fmt.Errorf("set requested job memory limit: %w", err)
			}
		}
	}
	identity := j.group.Identity()
	if outer.Group != nil {
		inside, checkErr := runInside(k.groups, *outer.Group, identity)
		j.observeFault("containment", checkErr)
		if inside {
			j.row.Inside = outer.ID
		}
	}
	j.row.Group, j.row.Loose = &identity, !identity.Certain
	j.row.AnswerPending = j.answerPending
	groupNote := ""
	if noted, ok := j.group.(interface{ Note() string }); ok {
		groupNote = noted.Note()
		if groupNote != "" {
			j.row.Note = groupNote
		}
	}
	if err := j.write(j.row); err != nil {
		return result, err
	}

	j.command = command
	release, err := command.Stage(j.group)
	if err != nil {
		return result, fmt.Errorf("stage command: %w", err)
	}
	// Start reaping the staged command before cleanup can close its gate.
	defer func() {
		if !j.started {
			j.wait = k.waitCommand(command, nil)
		}
	}()
	if err := ctx.Err(); err != nil {
		return result, err
	}
	// A staged job only goes back in the queue with its gate closed.
	for j.row.Checked && !j.fresh(admission.at) {
		if err := j.move(Waiting); err != nil {
			return result, err
		}
		admission, err = j.ask(ctx, true)
		if err != nil {
			return result, err
		}
	}
	if err := ctx.Err(); err != nil {
		return result, err
	}
	select {
	case <-request.Stop:
		cancel()
		return result, context.Canceled
	default:
	}
	if j.requesterGone() {
		return result, errDuplicateInterrupted
	}
	if err := release(); err != nil {
		return result, fmt.Errorf("release command: %w", err)
	}
	j.started = true
	watchCtx, wake := context.WithCancel(ctx)
	defer wake()
	j.wait = k.waitCommand(command, wake)
	j.row, err = runTransition(j.row, Running)
	if err != nil {
		return result, err
	}
	if groupNote != "" {
		j.row.Note = groupNote
	}
	result.End, err = j.watch(ctx, watchCtx)
	return result, err
}

type runExit struct {
	code int
	err  error
}

func runLaunchWait(command Launch, wake context.CancelFunc) <-chan runExit {
	done := make(chan runExit, 1)
	go func() {
		code, err := command.Wait()
		done <- runExit{code, err}
		if wake != nil {
			wake()
		}
	}()
	return done
}

func (j *runJob) fresh(at time.Time) bool {
	age := j.k.clock.Now().Sub(at)
	return age >= 0 && age <= StaleAfter
}

func (j *runJob) write(row Row) error {
	if j.file != nil {
		if err := j.file.Write(row); err != nil {
			if j.started && errors.Is(err, os.ErrNotExist) {
				if native, ok := j.file.(*nativeFile); ok {
					return j.restoreRow(native, row)
				}
			}
			if j.started && (errors.Is(err, ErrHeld) || runFileReplaced(j.file)) {
				j.loseRow()
			}
			return fmt.Errorf("write keeper row: %w", err)
		}
	}
	j.row = row
	j.changed(row)
	return nil
}

func (j *runJob) changed(row Row) {
	if j.request.Changed != nil {
		j.request.Changed(row)
	}
}

func (j *runJob) restoreRow(old *nativeFile, row Row) error {
	ctx, cancel := context.WithTimeout(context.Background(), AskAgain)
	defer cancel()
	unlock, err := old.folder.Lock(ctx, nil, nil)
	if err != nil {
		return fmt.Errorf("lock to restore keeper row: %w", err)
	}
	old.mu.Lock()
	row.Asked = old.row.Asked
	old.mu.Unlock()
	row.Note = "Restored the missing keeper row"
	file, err := old.folder.hold(row, false)
	if err == nil {
		j.file, j.row = file, row
		err = old.Release()
	} else if errors.Is(err, ErrHeld) {
		j.loseRow()
	}
	return errors.Join(err, runUnlock(unlock))
}

// A replaced path can never be written through the old file handle.
func runFileReplaced(file File) bool {
	native, ok := file.(*nativeFile)
	if !ok {
		return false
	}
	native.mu.Lock()
	defer native.mu.Unlock()
	if native.file == nil {
		return false
	}
	open, err := native.file.Stat()
	if err != nil {
		return false
	}
	current, err := os.Lstat(native.folder.rowPath(native.row.ID))
	return err == nil && !os.SameFile(open, current)
}

func (j *runJob) move(state State) error {
	row, err := runTransition(j.row, state)
	if err != nil {
		return err
	}
	return j.write(row)
}

func (j *runJob) finish(result *RunResult) error {
	var err, waitFailure error
	var waitUntil time.Time
	if j.group != nil {
		if j.row.State == Waiting || j.row.State == Starting || j.row.State == Running {
			row, stopErr := runTransition(j.row, Stopping)
			if stopErr == nil {
				row.Note = "Ending the job group"
				stopErr = j.write(row)
				if stopErr != nil {
					stopErr = errors.Join(stopErr, j.write(row))
				}
			}
			err = errors.Join(err, stopErr)
		}
		empty, endErr := j.end()
		waitUntil = time.Now().Add(10 * time.Second)
		err = errors.Join(err, endErr)
		if !empty && j.command != nil {
			if killErr := j.command.Kill(); killErr != nil && !errors.Is(killErr, os.ErrProcessDone) {
				err = errors.Join(err, fmt.Errorf("end command leader: %w", killErr))
			}
		}
		if j.row.Note == runBrakeNote && empty {
			err = errors.Join(err, j.k.clock.Wait(context.Background(), BrakeSettles))
		}
		if !empty && j.file != nil {
			row := j.row
			var transitionErr error
			if row.State != Stopping || len(row.Held) != 0 {
				row, transitionErr = runTransition(row, Recovering)
			}
			row.Note = "Waiting for the group to be empty"
			if transitionErr == nil {
				transitionErr = j.write(row)
				if transitionErr != nil {
					transitionErr = errors.Join(transitionErr, j.write(row))
				}
			}
			err = errors.Join(err, transitionErr, j.file.Release())
			j.file = nil
		}
	}
	if j.wait != nil {
		waitFor := 10 * time.Second
		if !waitUntil.IsZero() {
			waitFor = max(time.Until(waitUntil), 0)
		}
		timer := time.NewTimer(waitFor)
		select {
		case j.exit = <-j.wait:
		case <-timer.C:
			j.exit = runExit{code: -1}
			j.observeFault("wait timeout", errors.New("the leader did not finish waiting within 10 seconds after group shutdown"))
		}
		timer.Stop()
	}
	if j.started {
		result.ExitCode = j.exit.code
		if j.exit.err != nil {
			failure := fmt.Errorf("wait for command: %w", j.exit.err)
			if j.exit.code >= 0 {
				j.observeFault("wait", failure)
			} else {
				if result.End == Finished {
					result.End = Failed
				}
				waitFailure = failure
			}
		}
	}
	if j.file != nil {
		if j.row.State == Waiting && j.row.Note == "" {
			row := j.row
			row.Note = "Request ended before starting"
			err = errors.Join(err, j.write(row))
		}
		if _, transitionErr := runTransition(j.row, runGone); transitionErr != nil {
			err = errors.Join(err, transitionErr)
		}
		if j.started && j.answerPending {
			saveErr := j.rememberUnchecked(context.Background())
			if saveErr != nil {
				row, transitionErr := runTransition(j.row, Recovering)
				if transitionErr == nil {
					row.AnswerPending, row.Note = true, "Waiting to save the answer"
					transitionErr = j.write(row)
				}
				err = errors.Join(err, saveErr, transitionErr, j.file.Release())
			} else {
				err = errors.Join(err, j.file.Close())
			}
		} else {
			err = errors.Join(err, j.file.Close())
		}
	}
	if j.alone != nil {
		j.alone()
	}
	if j.measured && j.started && j.k.history != nil {
		ctx, cancel := context.WithTimeout(context.Background(), AskAgain)
		defer cancel()
		unlock, lockErr := j.k.folder.Lock(ctx, nil, nil)
		if lockErr != nil {
			err = errors.Join(err, fmt.Errorf("lock memory history: %w", lockErr))
		} else {
			if recordErr := j.k.history.Record(j.request.Project, j.request.Job, j.peak); recordErr != nil {
				err = errors.Join(err, fmt.Errorf("record peak memory: %w", recordErr))
			}
			err = errors.Join(err, runUnlock(unlock))
		}
	}
	j.observeFault("finish", err)
	return waitFailure
}

func runEnd(group Group) (bool, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 2*Politely)
	defer cancel()
	endErr := group.End(ctx)
	if errors.Is(endErr, ErrGone) {
		endErr = nil
	}
	empty, emptyErr := group.Empty()
	// End has seen it empty: a doubt of one more look takes nothing back.
	if errors.Is(emptyErr, ErrGone) || (endErr == nil && errors.Is(emptyErr, errGroupUncertain)) {
		empty, emptyErr = true, nil
	}
	err := errors.Join(endErr, emptyErr, group.Close())
	if !empty && err == nil {
		err = errors.New("group is still occupied after ending")
	}
	if err != nil {
		err = fmt.Errorf("end and verify group: %w", err)
	}
	return empty && emptyErr == nil, err
}

// Continue publishing the stop while graceful termination is in progress.
func (j *runJob) end() (bool, error) {
	type stopped struct {
		empty bool
		err   error
	}
	done := make(chan stopped, 1)
	go func() { empty, err := runEnd(j.group); done <- stopped{empty, err} }()
	tick := time.NewTicker(WriteEvery)
	defer tick.Stop()
	var heartbeatErr error
	for {
		select {
		case result := <-done:
			return result.empty, errors.Join(result.err, heartbeatErr)
		case <-tick.C:
			if err := j.write(j.row); err != nil && heartbeatErr == nil {
				heartbeatErr = err
			}
		}
	}
}
