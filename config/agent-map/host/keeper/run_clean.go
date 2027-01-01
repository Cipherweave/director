package keeper

import (
	"context"
	"errors"
	"fmt"
	"runtime"
	"time"
)

// Clean claims dead rows individually. Cancellation prevents a new claim;
// once claimed, cleanup is bounded independently of the caller.
func (k *Keeper) Clean(ctx context.Context) error {
	rows, err := k.folder.Rows()
	if err != nil {
		return fmt.Errorf("list recovery rows: %w", err)
	}
	var recoveryErr error
	for _, seen := range rows {
		if err := ctx.Err(); err != nil {
			return errors.Join(recoveryErr, err)
		}
		if !seen.Alive {
			recoveryErr = errors.Join(recoveryErr, k.recoverRow(seen.Row.ID))
		}
	}
	return recoveryErr
}

const recoveryUnverifiedNote = "Could not verify whether the job group is empty"

func (k *Keeper) recoverRow(id string) error {
	file, row, err := k.folder.Take(id)
	if errors.Is(err, ErrHeld) || errors.Is(err, ErrGone) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("claim dead keeper %s: %w", id, err)
	}
	if row.AnswerPending {
		ctx, cancel := context.WithTimeout(context.Background(), AskAgain)
		unlock, err := k.folder.Lock(ctx, file, nil)
		cancel()
		if err == nil {
			err = errors.Join(k.folder.Remember(id, Answer{Yes: true}), runUnlock(unlock))
		}
		if err != nil {
			return errors.Join(err, file.Release())
		}
	}
	foreign := (row.Side == Windows && runtime.GOOS != "windows") ||
		(row.Side == Ubuntu && runtime.GOOS == "windows")
	if row.State == Waiting && row.Group == nil {
		if foreign {
			gone, err := k.foreignGroupGone(row)
			if !gone {
				return errors.Join(err, file.Release())
			}
		}
		return file.Close()
	}
	if k.recovered != nil && row.Group != nil {
		k.recovered(row)
	}

	publish := row.State != Recovering || row.RecoveryAt.IsZero()
	if row.State != Recovering && !(row.State == Stopping && len(row.Held) == 0) {
		row, err = runTransition(row, Recovering)
		if err != nil {
			return errors.Join(err, file.Release())
		}
	}
	now := k.clock.Now()
	if row.RecoveryAt.IsZero() {
		row.RecoveryAt = now
	}
	if row.Version == 0 {
		row.Version, row.Kind, row.Loose = 1, Build, true

	}
	identity := Identity{Name: id}
	if row.Group != nil {
		identity = *row.Group
	}
	var writeErr error
	if publish {
		row.Note = "Waiting for the group to be empty"
		writeErr = file.Write(row)
	}
	if foreign {
		gone, proofErr := k.foreignGroupGone(row)
		if gone {
			return errors.Join(writeErr, file.Close())
		}
		return errors.Join(writeErr, proofErr, file.Release())
	}
	group, findErr := k.groups.Find(identity)
	if errors.Is(findErr, ErrGone) {
		return errors.Join(writeErr, file.Close())
	}
	if errors.Is(findErr, errGroupUncertain) && (row.Loose || row.Group == nil || !identity.Certain) {
		// The folder is scoped to a boot. A recovery time ahead of the
		// current boot clock also identifies a carried-over record.
		if recoveryExpired(row, now) {
			return errors.Join(writeErr, file.Close())
		}
		if !row.Loose || row.Note != recoveryUnverifiedNote {
			row.Loose, row.Note = true, recoveryUnverifiedNote
			writeErr = errors.Join(writeErr, file.Write(row))
		}
		return errors.Join(writeErr, file.Release())
	}
	if findErr != nil {
		return errors.Join(writeErr, fmt.Errorf("find dead group %s: %w", id, findErr), file.Release())
	}
	empty, endErr := runEnd(group)
	if empty {
		return errors.Join(writeErr, endErr, file.Close())
	}
	return errors.Join(writeErr, endErr, file.Release())
}

func recoveryExpired(row Row, now time.Time) bool {
	return !row.RecoveryAt.IsZero() && (now.Before(row.RecoveryAt) || now.Sub(row.RecoveryAt) >= 24*time.Hour)
}

func (k *Keeper) foreignGroupGone(row Row) (bool, error) {
	switch folder := k.folder.(type) {
	case *nativeFolder:
		if row.Side == Ubuntu && runtime.GOOS == "windows" {
			return folder.wslGone(), nil
		}
	case *ReconnectFolder:
		proxy, err := folder.connection()
		if err != nil {
			return false, err
		}
		return proxy.windowsGroupGone(row)
	case *ProxyFolder:
		return folder.windowsGroupGone(row)
	}
	return false, nil
}

func (p *ProxyFolder) windowsGroupGone(row Row) (bool, error) {
	if row.Side == Windows && row.Group != nil {
		reply, err := p.call(context.Background(), proxyRequest{Op: "windows-group-gone", Row: row})
		return reply.Saved, err
	}
	return false, nil
}

func (j *runJob) lookForRecovery(ctx context.Context, apart time.Duration) {
	if j.recovery != nil {
		select {
		case err := <-j.recovery:
			j.observeFault("recovery", err)
			j.recovery = nil
		default:
			return
		}
	}
	now := j.k.clock.Now()
	if now.Before(j.nextRecovery) {
		return
	}
	j.nextRecovery = now.Add(apart)
	rows, err := j.watchRows()
	if err != nil {
		j.observeFault("recovery", fmt.Errorf("list recovery rows: %w", err))
		return
	}
	var dead []string
	for _, seen := range rows {
		if !seen.Alive && seen.Row.ID != j.row.ID {
			dead = append(dead, seen.Row.ID)
		}
	}
	if len(dead) == 0 {
		return
	}
	done := make(chan error, 1)
	j.recovery = done
	j.k.recoverAsync(func() {
		var err error
		for _, id := range dead {
			if ctx.Err() != nil {
				break
			}
			err = errors.Join(err, j.k.recoverRow(id))
		}
		done <- err
	})
}

func (j *runJob) collectRecovery() {
	if j.recovery != nil {
		select {
		case err := <-j.recovery:
			j.observeFault("recovery", err)
		default:
		}
		j.recovery = nil
	}
}
