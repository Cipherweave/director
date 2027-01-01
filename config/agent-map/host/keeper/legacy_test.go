package keeper

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestLegacyLockAndLiveReservation(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("DIRECTOR_HEAVY_FOLDER", dir)
	root, err := OpenFolder(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	f := WithLegacy(root, Unix)
	row, err := os.OpenFile(filepath.Join(dir, "1.step"), os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		t.Fatal(err)
	}
	defer row.Close()
	if _, err := row.WriteString(`{"Began":17,"Need":1073741824,"Memory":1048576,"Name":"test"}`); err != nil {
		t.Fatal(err)
	}
	if ok, err := legacyTryLock(row); err != nil || !ok {
		t.Fatalf("old owner: %v %v", ok, err)
	}
	turn, err := os.OpenFile(filepath.Join(dir, "turn.lock"), os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		t.Fatal(err)
	}
	defer turn.Close()
	if ok, err := legacyTryLock(turn); err != nil || !ok {
		t.Fatalf("old gate: %v %v", ok, err)
	}
	rows, err := f.Rows()
	if err != nil || len(rows) != 1 || !rows[0].Alive || rows[0].Unsure || rows[0].Row.Expected[Local] != 1<<30 {
		t.Fatalf("legacy rows %+v %v", rows, err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 80*time.Millisecond)
	defer cancel()
	if unlock, err := f.Lock(ctx, nil, nil); !errors.Is(err, context.DeadlineExceeded) {
		if unlock != nil {
			unlock()
		}
		t.Fatalf("acquired before old owner: %v", err)
	}
	turn.Close()
	ctx2, cancel2 := context.WithTimeout(context.Background(), time.Second)
	defer cancel2()
	unlock, err := f.Lock(ctx2, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	if err := unlock(); err != nil {
		t.Fatal(err)
	}
	row.Close()
	if rows, err := f.Rows(); err != nil || len(rows) != 0 {
		t.Fatalf("stale old row %+v %v", rows, err)
	}
}
