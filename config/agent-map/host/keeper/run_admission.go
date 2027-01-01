package keeper

import (
	"context"
	"errors"
	"fmt"
	"time"
)

const runManualWait = 2 * time.Second

// whyAfter: a failed check says why only after this. The link to Windows needs a moment at each start.
const whyAfter = 2 * time.Second
const runLocalShortNote = "Waiting for local memory"

// ErrAdmissionUnavailable is a build ending after a minute without a check.
var ErrAdmissionUnavailable = errors.New("nobody could be asked")

var errMissingReading = errors.New("memory reading is unavailable")

func (j *runJob) ask(ctx context.Context, recheck bool) (runAdmission, error) {
	if j.row.State != Waiting {
		return runAdmission{}, fmt.Errorf("%w: cannot ask from %q", errRunTransition, j.row.State)
	}
	k := j.k
	budget := NobodyToAsk
	manual := j.request.Kind == Agent && j.request.Manual
	if manual {
		budget = runManualWait
	}
	var unavailableSince time.Time
	var unavailable error
	why := func(note string) string {
		if unavailableSince.IsZero() || k.clock.Now().Sub(unavailableSince) < whyAfter {
			return j.row.Note
		}
		return note
	}
	for {
		if err := ctx.Err(); err != nil {
			return runAdmission{}, err
		}
		if j.requesterGone() {
			return runAdmission{}, errDuplicateInterrupted
		}
		if j.file == nil {
			file, err := k.folder.Hold(j.row)
			switch {
			case errors.Is(err, ErrHeld):
				return j.duplicate(ctx)
			case err == nil:
				j.file = file
			default:
				unavailable = fmt.Errorf("hold request row: %w", err)
				j.observeFault("admission retry", unavailable)
				_ = j.refreshWaiting("", why("Waiting for a memory check: "+AdmissionProblem(unavailable)))
			}
		}
		j.lookForRecovery(ctx, time.Second)
		if j.file != nil {
			remaining := budget
			if !unavailableSince.IsZero() {
				remaining -= k.clock.Now().Sub(unavailableSince)
			}
			attempt, cancel := context.WithTimeout(ctx, max(remaining, time.Millisecond))
			admission, err := j.tryAdmission(attempt, recheck)
			cancel()
			switch {
			case admission.repeated:
				return admission, errors.Join(ErrStartedAlready, err)
			case admission.answer.Yes:
				j.answerPending = j.row.AnswerPending
				j.observeFault("admission", err)
				if j.request.Passes != nil && len(admission.passes) != 0 {
					j.request.Passes(admission.passes)
				}
				return admission, nil
			case admission.answer.Never:
				j.observeFault("admission", err)
				return admission, fmt.Errorf("%s: needs %d bytes, has %d", admission.answer.Short,
					admission.answer.Needs, admission.answer.Has)
			case err == nil:
				unavailable = nil
			case errors.Is(err, errRunTransition):
				return admission, err
			default:
				unavailable = err
				if heartbeatErr := j.refreshWaiting(j.row.Short, why(waitingForReading(err))); heartbeatErr != nil {
					unavailable = errors.Join(err, heartbeatErr)
				}
				j.observeFault("admission retry", unavailable)
			}
		}
		now := k.clock.Now()
		switch {
		case unavailable == nil:
			unavailableSince = time.Time{}
		case unavailableSince.IsZero():
			// A slow call only establishes unavailability when it fails.
			unavailableSince = now
		case now.Sub(unavailableSince) >= budget:
			if j.request.Kind != Agent {
				return runAdmission{}, fmt.Errorf("%w: %w", ErrAdmissionUnavailable, unavailable)
			}
			done, err := k.folder.Alone(ctx)
			if ctx.Err() != nil {
				if done != nil {
					done()
				}
				return runAdmission{}, ctx.Err()
			}
			// It only keeps two unchecked starts apart. Without a place for that the agent starts too.
			j.observeFault("unchecked start", err)
			j.alone = done
			row, err := runTransition(j.row, Starting)
			if err != nil {
				return runAdmission{}, err
			}
			row.Checked, row.Note = false, "Started without a memory check: "+AdmissionProblem(unavailable)
			if err := j.write(row); err != nil {
				j.observeFault("unchecked admission", err)
				if j.file != nil {
					j.observeFault("unchecked release", j.file.Release())
				}
				j.file, j.row = nil, row
			}
			j.answerPending = true
			return runAdmission{answer: Answer{Yes: true}}, nil
		}
		if err := k.clock.Wait(ctx, AskAgain); err != nil {
			return runAdmission{}, err
		}
	}
}

func (j *runJob) tryAdmission(ctx context.Context, recheck bool) (runAdmission, error) {
	k := j.k
	if !recheck {
		answer, found, err := k.folder.Remembered(j.row.ID)
		if err != nil {
			return runAdmission{}, fmt.Errorf("read first answer: %w", err)
		}
		if found {
			return runAdmission{answer: answer, repeated: true}, nil
		}
	}
	quick, err := k.reader.Quick()
	if err != nil {
		return runAdmission{}, fmt.Errorf("read memory before admission: %w", err)
	}
	if quick.At.IsZero() {
		return runAdmission{}, errors.New("memory reading has no timestamp")
	}
	short := runQuickShort(j.row, quick)
	if short != "" {
		note := ""
		if short == Local {
			note = runLocalShortNote
		}
		return runAdmission{}, j.refreshWaiting(short, note)
	}
	sample, err := k.sampleAdmission(j.row)
	if err != nil {
		return runAdmission{}, err
	}
	if sample.answer.Never || sample.eligible {
		result, err := k.admit(ctx, j.file, &j.row, j.request.Named, recheck)
		j.changed(j.row)
		j.nextHeartbeat = k.clock.Now().Add(WriteEvery)
		if result.answer.Missing {
			err = errors.Join(err, errMissingReading)
		}
		return result, err
	}
	note := ""
	if sample.answer.Missing {
		return runAdmission{}, errors.Join(errMissingReading, j.refreshWaiting(sample.answer.Short, waitingForReading(errMissingReading)))
	} else if sample.answer.Yes {
		note = "Waiting for an earlier request"
	}
	return runAdmission{}, j.refreshWaiting(sample.answer.Short, note)
}

func runQuickShort(row Row, quick Reading) Limit {
	for _, limit := range ruleLimits {
		if !ruleApplies(row.Side, limit) {
			continue
		}
		if total, ok := quick.Total[limit]; ok && (total < KeepFree || row.Expected[limit] > ruleSubtract(total, KeepFree)) {
			// A permanent refusal must be decided and recorded under the lock.
			return ""
		}
	}
	for _, limit := range ruleLimits {
		if !ruleApplies(row.Side, limit) || (row.Side == Ubuntu && limit != Local) {
			continue
		}
		if free, ok := quick.Free[limit]; ok && (free < KeepFree || row.Expected[limit] > ruleSubtract(free, KeepFree)) {
			return limit
		}
	}
	return ""
}

func (j *runJob) refreshWaiting(short Limit, note string) error {
	now := j.k.clock.Now()
	if short == j.row.Short && note == j.row.Note && now.Before(j.nextHeartbeat) {
		return nil
	}
	row := j.row
	row.Short, row.Note = short, note
	if err := j.write(row); err != nil {
		return err
	}
	j.nextHeartbeat = now.Add(WriteEvery)
	return nil
}

func (j *runJob) duplicate(ctx context.Context) (runAdmission, error) {
	k := j.k
	lastGood := k.clock.Now()
	for {
		if err := ctx.Err(); err != nil {
			return runAdmission{}, err
		}
		admission, err := j.readDuplicate()
		switch {
		case admission.repeated, errors.Is(err, errDuplicateInterrupted):
			return admission, err
		case err == nil:
			lastGood = k.clock.Now()
		default:
			j.observeFault("duplicate retry", err)
			if k.clock.Now().Sub(lastGood) >= NobodyToAsk {
				return runAdmission{}, fmt.Errorf("could not read the original request: %w", err)
			}
		}
		if err := k.clock.Wait(ctx, AskAgain); err != nil {
			return runAdmission{}, err
		}
	}
}

func (j *runJob) readDuplicate() (runAdmission, error) {
	folder := j.k.folder
	answer, found, err := folder.Remembered(j.row.ID)
	if err != nil {
		return runAdmission{}, fmt.Errorf("read duplicate answer: %w", err)
	}
	if found {
		return runAdmission{answer: answer, repeated: true}, ErrStartedAlready
	}
	rows, err := folder.Rows()
	if err != nil {
		return runAdmission{}, fmt.Errorf("read duplicate row: %w", err)
	}
	for _, seen := range rows {
		if seen.Row.ID == j.row.ID && seen.Alive {
			return runAdmission{}, nil
		}
	}
	answer, found, err = folder.Remembered(j.row.ID)
	if err != nil {
		return runAdmission{}, fmt.Errorf("read final duplicate answer: %w", err)
	}
	if found {
		return runAdmission{answer: answer, repeated: true}, ErrStartedAlready
	}
	return runAdmission{}, errDuplicateInterrupted
}

var errDuplicateInterrupted = errors.New("the original request was interrupted")

// startUnchecked is the explicit start requested by the person opening a chat.
func (j *runJob) startUnchecked(ctx context.Context) (runAdmission, error) {
	if err := ctx.Err(); err != nil {
		return runAdmission{}, err
	}
	row, err := runTransition(j.row, Starting)
	if err != nil {
		return runAdmission{}, err
	}
	row.Note = "Started without a memory check"
	j.file, err = j.k.folder.Hold(row)
	if errors.Is(err, ErrHeld) {
		return j.duplicate(ctx)
	}
	j.observeFault("unchecked row", err)
	j.row = row
	j.changed(row)
	return runAdmission{answer: Answer{Yes: true}}, nil
}

// AdmissionProblem describes a missing check without exposing local paths or subprocess output.
func AdmissionProblem(err error) string {
	switch {
	case errors.Is(err, ErrFolderLocks):
		return ErrFolderLocks.Error()
	case errors.Is(err, ErrNoWindows):
		return ErrNoWindows.Error()
	case errors.Is(err, ErrFolderUnavailable):
		return ErrFolderUnavailable.Error()
	default:
		return "local memory or the admission list could not be checked"
	}
}

func waitingForReading(err error) string {
	if errors.Is(err, ErrNoWindows) || errors.Is(err, ErrFolderLocks) || errors.Is(err, ErrFolderUnavailable) {
		return "Waiting for a memory reading: " + AdmissionProblem(err)
	}
	return "Waiting for a memory reading"
}
