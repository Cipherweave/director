package keeper

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"testing"
	"time"
)

func TestFolderRepairPreservesWriteAge(t *testing.T) {
	folder := testFolder(t)
	row := testFolderRow("repair-age")
	file, err := folder.Hold(row)
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		if err := file.Close(); err != nil {
			t.Error(err)
		}
	}()
	rows, err := folder.Rows()
	if err != nil || len(rows) != 1 || rows[0].Unsure {
		t.Fatalf("initial row: %+v %v", rows, err)
	}
	wrote := rows[0].Row.Wrote
	held := file.(*nativeFile)
	held.mu.Lock()
	err = held.file.Truncate(0)
	held.mu.Unlock()
	if err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		rows, err := folder.Rows()
		if err != nil {
			t.Fatal(err)
		}
		if len(rows) == 1 && !rows[0].Unsure {
			if !rows[0].Row.Wrote.Equal(wrote) || rows[0].Quiet < AskAgain/2 {
				t.Fatalf("repair refreshed the held row: %+v", rows[0])
			}
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatal("row was not repaired")
}

func TestFolderPendingAnswersExpire(t *testing.T) {
	folder := testFolder(t)
	answerDir := filepath.Join(folder.path, "answers")
	if err := folder.Remember("old", Answer{Yes: true}); err != nil {
		t.Fatal(err)
	}
	if err := folder.Remember("fresh", Answer{Yes: true}); err != nil {
		t.Fatal(err)
	}
	for name, age := range map[string]time.Duration{"answer-old.json": 25 * time.Hour, "pending-answer-old": 2 * time.Hour, "pending-answer-fresh": 0} {
		path := filepath.Join(answerDir, name)
		if name != "answer-old.json" {
			if err := os.WriteFile(path, []byte("pending"), 0600); err != nil {
				t.Fatal(err)
			}
		}
		past := time.Now().Add(-age)
		if err := os.Chtimes(path, past, past); err != nil {
			t.Fatal(err)
		}
	}
	reopened, err := openNativeFolder(filepath.Dir(folder.path))
	if err != nil {
		t.Fatal(err)
	}
	if _, found, err := reopened.Remembered("old"); err != nil || !found {
		t.Fatalf("saved answer: %v %v", found, err)
	}
	if _, found, err := reopened.Remembered("fresh"); err != nil || !found {
		t.Fatalf("fresh answer: %v %v", found, err)
	}
	if _, err := os.Stat(filepath.Join(answerDir, "pending-answer-old")); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("expired pending answer: %v", err)
	}
	if _, err := os.Stat(filepath.Join(answerDir, "pending-answer-fresh")); err != nil {
		t.Fatal(err)
	}
}

func TestFolderReopenUnreadable(t *testing.T) {
	folder := testFolder(t)
	row := testFolderRow("torn")
	row.Side = Ubuntu
	row.Asked = time.Now().Add(time.Hour)
	if err := os.WriteFile(folder.rowPath(row.ID), []byte("torn"), 0600); err != nil {
		t.Fatal(err)
	}
	file, err := folder.hold(row, true)
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		if err := file.Close(); err != nil {
			t.Error(err)
		}
	}()
	rows, err := folder.Rows()
	if err != nil || len(rows) != 1 || rows[0].Unsure || rows[0].Row.Keeper != row.Keeper || rows[0].Row.Asked.IsZero() || rows[0].Row.Asked.Equal(row.Asked) {
		t.Fatalf("reopened row: %+v %v", rows, err)
	}
}

func TestFolderSharedScans(t *testing.T) {
	folder := testFolder(t)
	dead, err := folder.Hold(testFolderRow("dead-fixture"))
	if err != nil {
		t.Fatal(err)
	}
	if err := dead.Release(); err != nil {
		t.Fatal(err)
	}
	var readers []*exec.Cmd
	var inputs []io.WriteCloser
	for i := 0; i < 4; i++ {
		child, input, _ := folderChild(t, folder, "scan")
		inputs = append(inputs, input)
		readers = append(readers, child)
	}
	for i := 0; i < 500; i++ {
		row := testFolderRow(fmt.Sprintf("churn-%d", i))
		file, err := folder.Hold(row)
		if err != nil {
			t.Fatal(err)
		}
		if err := file.Release(); err != nil {
			t.Fatal(err)
		}
		file, _, err = folder.Take(row.ID)
		if err != nil {
			t.Fatal(err)
		}
		if err := file.Close(); err != nil {
			t.Fatal(err)
		}
	}
	for _, input := range inputs {
		if err := input.Close(); err != nil {
			t.Fatal(err)
		}
	}
	for _, reader := range readers {
		if err := reader.Wait(); err != nil {
			t.Fatal(err)
		}
	}
}

func TestFolderWindowsTakeWithoutWSL(t *testing.T) {
	folder := testFolder(t)
	row := testFolderRow("ubuntu-dead")
	row.Side = Ubuntu
	file, err := folder.Hold(row)
	if err != nil {
		t.Fatal(err)
	}
	if err := file.Release(); err != nil {
		t.Fatal(err)
	}
	present := true
	folder.wslPresent = func() (bool, error) { return present, nil }
	if _, _, err := folder.Take(row.ID); !errors.Is(err, ErrHeld) {
		t.Fatalf("WSL active: %v", err)
	}
	present = false
	if _, _, err := folder.Take(row.ID); !errors.Is(err, ErrHeld) {
		t.Fatalf("WSL recently absent: %v", err)
	}
	folder.wslAbsent = time.Now().Add(-11 * time.Second)
	file, _, err = folder.Take(row.ID)
	if err != nil {
		t.Fatal(err)
	}
	if err := file.Close(); err != nil {
		t.Fatal(err)
	}
}

func TestFolderHolderWatch(t *testing.T) {
	const tick = 5 * time.Millisecond
	watch := holderWatch{interval: tick, namedAfter: 30 * time.Millisecond, endAfter: 50 * time.Millisecond}
	start := time.Now()
	now := start
	var holder Row
	var named, ended []Row
	var findErr, endErr error
	var attempts int
	sample := func() {
		watch.poll(now, func(row Row) { named = append(named, row) }, func() (Row, time.Time, error) {
			return holder, now, findErr
		}, func(row Row) error {
			attempts++
			if endErr == nil {
				ended = append(ended, row)
			}
			return endErr
		})
		now = now.Add(tick)
	}
	for i := 0; i < 30; i++ {
		holder = Row{ID: fmt.Sprintf("waiter-%d", i), LockAt: now}
		for n := 0; n < 4; n++ {
			sample()
		}
	}
	if len(named) != 0 || len(ended) != 0 {
		t.Fatalf("holder named or ended during the queue: %d %d", len(named), len(ended))
	}
	// Reuse an ID, first with a new acquisition, then after an observation error.
	holder.LockAt = now
	for i := 0; i < 6; i++ {
		sample()
	}
	findErr = errors.New("temporary lookup failure")
	sample()
	findErr = nil
	endErr = errors.New("temporary end failure")
	for i := 0; i < 11; i++ {
		sample()
	}
	if len(named) != 1 || attempts != 1 || len(ended) != 0 {
		t.Fatalf("stalled holder before retry: %d %d %d", len(named), attempts, len(ended))
	}
	endErr = nil
	sample()
	if len(ended) != 1 || !sameFolderHolder(ended[0], holder) {
		t.Fatalf("wrong holder or no retry: %+v", ended)
	}
}

func TestFolderHolderWatchProcesses(t *testing.T) {
	if runtime.GOOS == "darwin" {
		t.Skip("no safe holder identity on macOS")
	}
	folder := testFolder(t)
	gate, err := folderOpenGate(folder.path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := gate.close(); err != nil {
			t.Error(err)
		}
	})
	const tick = 5 * time.Millisecond
	watch := holderWatch{interval: tick, namedAfter: 30 * time.Millisecond, endAfter: 50 * time.Millisecond}
	now := time.Now()
	var last Row
	var names, ends int
	sample := func() {
		watch.poll(now, func(Row) { names++ }, func() (Row, time.Time, error) { row, err := folder.gateHolder(gate); return row, now, err }, func(row Row) error {
			ends++
			return folder.endGateHolder(context.Background(), gate, row)
		})
		now = now.Add(tick)
	}
	for i := 0; i < 30; i++ {
		child, _, _ := folderChild(t, folder, "named-gate")
		row, err := folder.gateHolder(gate)
		if err != nil || row.Keeper.PID != child.Process.Pid {
			t.Fatalf("current holder: %+v %v", row, err)
		}
		if i > 0 {
			if err := folder.endGateHolder(context.Background(), gate, last); err != nil {
				t.Fatal(err)
			}
			if current, err := folder.gateHolder(gate); err != nil || !sameFolderHolder(current, row) {
				t.Fatalf("previous observation ended successor: %+v %v", current, err)
			}
		}
		last = row
		for n := 0; n < 4; n++ {
			sample()
		}
		if names != 0 || ends != 0 {
			t.Fatal("busy queue named or ended a fresh holder")
		}
		folderKill(t, child)
		if err := testFolderTakeAndClose(folder, "child"); err != nil {
			t.Fatal(err)
		}
	}
	hung, _, _ := folderChild(t, folder, "named-gate")
	for n := 0; n < 11; n++ {
		sample()
	}
	if names != 1 || ends != 1 {
		t.Fatalf("stalled real holder: named=%d ended=%d", names, ends)
	}
	ctx, cancel := context.WithTimeout(context.Background(), StaleAfter)
	defer cancel()
	unlock, err := folder.Lock(ctx, nil, nil)
	if err != nil {
		t.Fatal("stalled holder did not release gate:", err)
	}
	if err := unlock(); err != nil {
		t.Fatal(err)
	}
	if err := hung.Wait(); err == nil {
		t.Fatal("stalled holder was not ended")
	}
}

func TestFolderReplaysOldAnswerWithinBoot(t *testing.T) {
	root := t.TempDir()
	d, err := openNativeFolder(root)
	if err != nil {
		t.Fatal(err)
	}
	if err = d.Remember("old", Answer{Yes: true}); err != nil {
		t.Fatal(err)
	}
	aged := time.Now().Add(-25 * time.Hour)
	if err = os.Chtimes(filepath.Join(d.answerDir(), "answer-old.json"), aged, aged); err != nil {
		t.Fatal(err)
	}
	d, err = openNativeFolder(root)
	if err != nil {
		t.Fatal(err)
	}
	if _, found, err := d.Remembered("old"); err != nil || !found {
		t.Fatalf("first answer no longer replayable in the same boot: found=%v error=%v", found, err)
	}
}
