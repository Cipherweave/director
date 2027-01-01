package keeper

import (
	"context"
	"errors"
	"fmt"
	"time"
)

// RunClock supplies the same sleep-aware time base used by Reader.
type RunClock interface {
	Now() time.Time
	Wait(context.Context, time.Duration) error
}

// RunHistory supplies the estimate and retains the peak of each completed run.
type RunHistory interface {
	Expected(project, job string, class EstimateClass) (uint64, error)
	Record(project, job string, peak uint64) error
}

// Parts are the keeper's platform and policy dependencies.
type Parts struct {
	Folder    Folder
	Groups    Groups
	Reader    Reader
	Rules     Rules
	Clock     RunClock
	History   RunHistory
	Recovered func(Row)
}

type Keeper struct {
	folder       Folder
	groups       Groups
	reader       Reader
	rules        Rules
	clock        RunClock
	history      RunHistory
	recovered    func(Row)
	recoverAsync func(func())
	waitCommand  func(Launch, context.CancelFunc) <-chan runExit
}

func New(parts Parts) *Keeper {
	return &Keeper{folder: parts.Folder, groups: parts.Groups, reader: parts.Reader,
		rules: parts.Rules, clock: parts.Clock, history: parts.History, recovered: parts.Recovered, recoverAsync: func(work func()) { go work() }, waitCommand: runLaunchWait}
}

const runGone State = "gone"

var errRunTransition = errors.New("invalid keeper transition")

var runTransitions = map[State]map[State]bool{
	"":         {Waiting: true, Recovering: true},
	Waiting:    {Starting: true, Stopping: true, Recovering: true, runGone: true},
	Starting:   {Waiting: true, Running: true, Stopping: true, Recovering: true},
	Running:    {Stopping: true, Recovering: true},
	Stopping:   {Recovering: true, runGone: true},
	Recovering: {runGone: true},
}

func runTransition(row Row, to State) (Row, error) {
	if !runTransitions[row.State][to] {
		return row, fmt.Errorf("%w %q to %q", errRunTransition, row.State, to)
	}
	row.State, row.Since = to, time.Now()
	return row, nil
}

type runAdmission struct {
	answer   Answer
	at       time.Time
	passes   []string
	repeated bool
	eligible bool
}

// admit takes one snapshot. The reservation becomes visible before the answer
// is recorded and before another keeper can ask.
func (k *Keeper) admit(ctx context.Context, file File, row *Row, named func(Row), recheck bool) (_ runAdmission, err error) {
	unlock, err := k.lockAdmission(ctx, file, *row, named)
	if err != nil {
		return runAdmission{}, fmt.Errorf("lock admission: %w", err)
	}
	defer func() { err = errors.Join(err, runUnlock(unlock)) }()

	first, found, err := k.folder.Remembered(row.ID)
	if err != nil {
		return runAdmission{}, fmt.Errorf("read first answer: %w", err)
	}
	if found && !recheck {
		return runAdmission{answer: first, repeated: true}, nil
	}
	result, err := k.sampleAdmission(*row)
	if err != nil {
		return runAdmission{}, err
	}
	answer := result.answer
	updated := *row
	switch {
	case answer.Yes:
		if !result.eligible {
			updated.Short = ""
			updated.Note = "Waiting for an earlier request"
			updated.Passes = nil
			result.answer = Answer{}
		} else {
			updated, err = runTransition(updated, Starting)
			if err != nil {
				return runAdmission{}, err
			}
			updated.Short, updated.Note, updated.Checked = "", "", true
			updated.Passes = result.passes
		}
	case answer.Missing:
		updated.Short, updated.Note = answer.Short, "Waiting for a memory reading"
	default:
		updated.Short, updated.Note = answer.Short, ""
	}

	if err := file.Write(updated); err != nil {
		return runAdmission{}, fmt.Errorf("write admission state: %w", err)
	}
	*row = updated
	if !found && (result.answer.Yes || result.answer.Never) {
		if err := k.folder.Remember(row.ID, result.answer); err != nil {
			if result.answer.Yes {
				updated.AnswerPending = true
				*row = updated
				err = errors.Join(err, file.Write(updated))
			}
			return result, fmt.Errorf("remember admission: %w", err)
		}
	}
	return result, nil
}

func (k *Keeper) sampleAdmission(row Row) (runAdmission, error) {
	rows, err := k.folder.Rows()
	if err != nil {
		return runAdmission{}, fmt.Errorf("read keeper rows: %w", err)
	}
	reading, err := k.reader.Read()
	if err != nil {
		return runAdmission{}, fmt.Errorf("read available memory: %w", err)
	}
	if reading.At.IsZero() {
		return runAdmission{}, errors.New("memory reading has no timestamp")
	}
	result := runAdmission{answer: k.rules.Decide(row, rows, reading), at: reading.At}
	if result.answer.Yes {
		next, passes := k.rules.Next(rows, reading)
		result.eligible, result.passes = next == row.ID, passes
	}
	return result, nil
}

func runUnlock(unlock func() error) error {
	if err := unlock(); err != nil {
		return fmt.Errorf("release keeper lock: %w", err)
	}
	return nil
}

// While the folder waits for a holder, keep this waiting row current. Stop the
// writer and collect its error before returning the lock to the caller.
func (k *Keeper) lockAdmission(ctx context.Context, file File, row Row, named func(Row)) (func() error, error) {
	attempt, cancel := context.WithCancel(ctx)
	heartbeat := make(chan error, 1)
	go func() {
		ticker := time.NewTicker(WriteEvery)
		defer ticker.Stop()
		for {
			select {
			case <-attempt.Done():
				heartbeat <- nil
				return
			case <-ticker.C:
				if err := file.Write(row); err != nil {
					heartbeat <- fmt.Errorf("refresh waiting keeper row: %w", err)
					cancel()
					return
				}
			}
		}
	}()
	unlock, err := k.folder.Lock(attempt, file, named)
	cancel()
	if heartbeatErr := <-heartbeat; heartbeatErr != nil {
		if unlock != nil {
			heartbeatErr = errors.Join(heartbeatErr, runUnlock(unlock))
		}
		return nil, errors.Join(err, heartbeatErr)
	}
	return unlock, err
}
