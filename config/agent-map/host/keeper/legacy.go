package keeper

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// These records are read only while an older owner still holds its file.
type legacyFolder struct {
	Folder
	dir  string
	side Side
}

func WithLegacy(f Folder, side Side) Folder {
	dir := os.Getenv("DIRECTOR_HEAVY_FOLDER")
	if !filepath.IsAbs(dir) {
		cache, _ := os.UserCacheDir()
		if cache == "" {
			return f
		}
		dir = filepath.Join(cache, "director-heavy")
	}
	return legacyFolder{f, dir, side}
}

func (f legacyFolder) active() ([]Seen, error) {
	entries, err := os.ReadDir(f.dir)
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var rows []Seen
	for _, entry := range entries {
		name, ok := strings.CutSuffix(entry.Name(), ".step")
		if !ok || !entry.Type().IsRegular() || !groupID.MatchString(name) {
			continue
		}
		file, err := os.OpenFile(filepath.Join(f.dir, entry.Name()), os.O_RDWR, 0)
		if errors.Is(err, os.ErrNotExist) {
			continue
		}
		if err != nil {
			return nil, err
		}
		dead, lockErr := legacyTryLock(file)
		var step struct {
			Name, Owner  string
			Began        int64
			Need, Memory uint64
		}
		var decodeErr error
		if !dead && lockErr == nil {
			decodeErr = json.NewDecoder(io.LimitReader(file, 64<<10)).Decode(&step)
		}
		file.Close()
		if lockErr != nil {
			return nil, lockErr
		}
		if dead {
			continue
		}
		row := Row{ID: "legacy-" + string(f.side) + "-" + name, Kind: Build, Side: f.side, Name: step.Name, Owner: step.Owner, State: Running, Checked: true, Note: "Running from the previous version"}
		if step.Began > 0 {
			row.Since = time.Unix(step.Began, 0)
		}
		need := step.Need
		if need == 0 {
			need = uint64(EstimateBuild)
		}
		row.Expected, row.Held = Memory{}, Memory{}
		for _, limit := range ruleLimits {
			if ruleApplies(f.side, limit) {
				row.Expected[limit], row.Held[limit] = need, step.Memory
			}
		}
		rows = append(rows, Seen{Row: row, Alive: true, Unsure: decodeErr != nil})
	}
	return rows, nil
}

func (f legacyFolder) Rows() ([]Seen, error) {
	rows, err := f.Folder.Rows()
	if err != nil {
		return nil, err
	}
	old, err := f.active()
	return append(rows, old...), err
}

func (f legacyFolder) Lock(ctx context.Context, mine File, named func(Row)) (func() error, error) {
	old, err := f.active()
	if err != nil {
		return nil, err
	}
	if len(old) == 0 {
		return f.Folder.Lock(ctx, mine, named)
	}
	gate, err := os.OpenFile(filepath.Join(f.dir, "turn.lock"), os.O_RDWR|os.O_CREATE, 0600)
	if err != nil {
		return nil, err
	}
	tick := time.NewTicker(20 * time.Millisecond)
	defer tick.Stop()
	for {
		taken, err := legacyTryLock(gate)
		if err != nil {
			return nil, errors.Join(err, gate.Close())
		}
		if taken {
			break
		}
		select {
		case <-ctx.Done():
			return nil, errors.Join(ctx.Err(), gate.Close())
		case <-tick.C:
		}
	}
	unlock, err := f.Folder.Lock(ctx, mine, named)
	if err != nil {
		return nil, errors.Join(err, gate.Close())
	}
	return func() error { return errors.Join(unlock(), gate.Close()) }, nil
}
