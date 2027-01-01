package keeper

import (
	"context"
	"errors"
	"fmt"
	"time"
)

const runBrakeNote = "Stopping for memory"

const monitoringNote = "Monitoring hit an error and the job continued"

func (j *runJob) observeFault(key string, err error) {
	if err == nil {
		return
	}
	if j.faults == nil {
		j.faults, j.told = make(map[string]bool), make(map[string]bool)
	}
	// The job itself is watched only from its start: before it a look may come too early.
	if j.started && !j.told[key] && j.request.Fault != nil {
		j.told[key] = true
		j.request.Fault(key, err)
	}
	if !j.faults[key] {
		j.faults[key] = true
		j.beside = append(j.beside, err)
	}
	if j.started {
		j.notePending, j.faultAt = true, j.k.clock.Now()
	}
}

func (j *runJob) loseRow() {
	j.rowLost = true
	if j.file != nil {
		j.observeFault("row release", j.file.Release())
		j.file = nil
	}
	j.observeFault("row lost", errors.New("another keeper holds the request row; the job continued without a row"))
}

func (j *runJob) watch(ctx, waitCtx context.Context) (End, error) {
	k := j.k
	j.watching = true
	nextWrite, nextSignIn := k.clock.Now().Add(WriteEvery), k.clock.Now().Add(WriteEvery)
	aloneUntil := k.clock.Now().Add(AloneFor)
	remembered := j.row.Checked
	j.measure()
	var first Reading
	var nextReading time.Time
	for {
		if ctx.Err() != nil {
			select {
			case <-j.request.Stop:
				return StoppedByYou, nil
			default:
				return Interrupted, nil
			}
		}
		select {
		case waitErr := <-j.wait:
			j.exit, j.wait = waitErr, nil
			return Finished, nil
		default:
		}
		now := k.clock.Now()
		if !remembered && !j.rowLost && !now.Before(nextSignIn) {
			if j.file == nil {
				file, err := k.folder.Hold(j.row)
				switch {
				case err == nil:
					j.file = file
				case errors.Is(err, ErrHeld):
					j.loseRow()
				default:
					j.observeFault("sign in", fmt.Errorf("sign in unchecked job: %w", err))
				}
			}
			if j.file != nil {
				err := j.rememberUnchecked(ctx)
				j.observeFault("sign in", err)
				remembered = err == nil
				j.answerPending = !remembered
				j.row.AnswerPending = !remembered
			}
			nextSignIn = now.Add(WriteEvery)
		}
		if j.alone != nil && (j.file != nil || j.rowLost || !now.Before(aloneUntil)) {
			j.alone()
			j.alone = nil
		}
		j.lookForRecovery(ctx, 2*time.Second)
		if !now.Before(nextWrite) {
			j.measure()
			nextWrite = now.Add(WriteEvery)
		}
		if j.overRequestedLimit() {
			return StoppedForMemory, nil
		}
		if j.file != nil {
			stop, err := j.brake(ctx, now, &first, &nextReading)
			j.observeFault("brake", err)
			if stop {
				return StoppedForMemory, nil
			}
		}
		if err := k.clock.Wait(waitCtx, AskAgain); err != nil && waitCtx.Err() == nil {
			j.observeFault("clock", err)
			timer := time.NewTimer(AskAgain)
			select {
			case <-timer.C:
			case <-waitCtx.Done():
			}
			timer.Stop()
		}
	}
}

// The unlocked observers share a snapshot. A brake decision under the lock
// always takes its own reading.
func (j *runJob) watchRows() ([]Seen, error) {
	if !j.watching {
		return j.k.folder.Rows()
	}
	now := j.k.clock.Now()
	if j.rowsAt.IsZero() || now.Before(j.rowsAt) || now.Sub(j.rowsAt) >= WriteEvery {
		j.rows, j.rowsErr = j.k.folder.Rows()
		j.rowsAt = now
	}
	return j.rows, j.rowsErr
}

func (j *runJob) measure() {
	rows, rowsErr := j.watchRows()
	j.observeFault("held rows", rowsErr)
	held, err := j.group.Held()
	held = runExclusiveHeld(j.row.ID, held, rows)
	j.row.Held = held
	if err != nil && (!j.row.Loose || !errors.Is(err, errGroupMemoryUnavailable)) {
		j.observeFault("measure", fmt.Errorf("measure running group: %w", err))
	}
	limit := Local
	if j.row.Side == Windows {
		limit = Commit
	}
	if bytes, ok := held[limit]; ok {
		j.peak, j.measured = max(j.peak, bytes), true
	}
	row := j.row
	if j.notePending {
		if row.Note != monitoringNote {
			j.noteBefore = row.Note
		}
		row.Note = monitoringNote
	} else if row.Note == monitoringNote && j.k.clock.Now().Sub(j.faultAt) >= QuietAfter {
		// Every look came around again since and none failed.
		row.Note = j.noteBefore
	}
	err = j.write(row)
	if err == nil {
		j.notePending = false
	}
	j.observeFault("row", err)
}

func (j *runJob) brake(ctx context.Context, now time.Time, first *Reading, next *time.Time) (bool, error) {
	if now.Before(*next) {
		return false, nil
	}
	*next = now.Add(BrakeApart)
	reading, low, err := j.quickBrake()
	if err != nil || !low {
		*first = Reading{}
		if err == nil && j.request.Kind == Agent && runCalm(reading) {
			*next = now.Add(BrakeCalm)
		}
		return false, err
	}
	if first.At.IsZero() || reading.At.Sub(first.At) < BrakeApart {
		rows, err := j.watchRows()
		if err != nil || runStopping(rows) {
			*first = Reading{}
			return false, err
		}
		if first.At.IsZero() || reading.At.Before(first.At) {
			*first = reading
		}
		return false, nil
	}
	previous := *first
	*first = Reading{}
	return j.readBrake(ctx, previous, first)
}

func runCalm(reading Reading) bool {
	for _, free := range reading.Free {
		if free < BrakeNear {
			return false
		}
	}
	return true
}

func (j *runJob) quickBrake() (Reading, bool, error) {
	reading, err := j.k.reader.Quick()
	if err != nil {
		return Reading{}, false, fmt.Errorf("read memory for brake: %w", err)
	}
	if reading.At.IsZero() {
		return Reading{}, false, errors.New("brake reading has no timestamp")
	}
	for _, free := range reading.Free {
		if free < BrakeAt {
			return reading, true, nil
		}
	}
	return reading, false, nil
}

func runStopping(rows []Seen) bool {
	for _, seen := range rows {
		if !seen.Unsure && seen.Row.State == Stopping && ((seen.Alive && seen.Quiet < QuietAfter) || len(seen.Row.Held) == 0) {
			return true
		}
	}
	return false
}

func (j *runJob) readBrake(ctx context.Context, previous Reading, first *Reading) (_ bool, err error) {
	k := j.k
	attempt, cancel := context.WithTimeout(ctx, AskAgain)
	defer cancel()
	unlock, err := k.folder.Lock(attempt, j.file, j.request.Named)
	if err != nil {
		return false, fmt.Errorf("lock brake: %w", err)
	}
	defer func() { err = errors.Join(err, runUnlock(unlock)) }()
	rows, err := k.folder.Rows()
	if err != nil || runStopping(rows) {
		return false, err
	}
	reading, low, err := j.quickBrake()
	if err != nil || !low {
		return false, err
	}
	id, short, stop := k.rules.Brake(previous, reading, rows)
	*first = reading
	if !stop || id != j.row.ID {
		return false, nil
	}
	row, err := runTransition(j.row, Stopping)
	if err != nil {
		return false, err
	}
	row.Note, row.Short = runBrakeNote, short
	if err := j.write(row); err != nil {
		return false, err
	}
	return true, nil
}

func (j *runJob) rememberUnchecked(ctx context.Context) (err error) {
	attempt, cancel := context.WithTimeout(ctx, AskAgain)
	defer cancel()
	unlock, err := j.k.folder.Lock(attempt, j.file, j.request.Named)
	if err != nil {
		return fmt.Errorf("lock unchecked answer: %w", err)
	}
	defer func() { err = errors.Join(err, runUnlock(unlock)) }()
	if err := j.k.folder.Remember(j.row.ID, Answer{Yes: true}); err != nil {
		return fmt.Errorf("remember unchecked answer: %w", err)
	}
	return nil
}

func (j *runJob) overRequestedLimit() bool {
	if j.request.MemoryLimit == 0 {
		return false
	}
	limit := Local
	if j.row.Side == Windows {
		limit = Commit
	}
	return j.row.Held[limit] > j.request.MemoryLimit
}
