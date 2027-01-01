package keeper

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strconv"
	"time"

	"golang.org/x/sys/unix"
	"os/exec"
	"testing"
)

func TestFolderVerifiedLinuxHolder(t *testing.T) {
	folder := testFolder(t)
	for round := 0; round < 20; round++ {
		for _, op := range []string{"wrong-birth", "named-gate"} {
			child, _, _ := folderChild(t, folder, op)
			gate, err := folderOpenGate(folder.path)
			if err != nil {
				t.Fatal(err)
			}
			row, err := folder.gateHolder(gate)
			expectedPID := child.Process.Pid
			if op == "wrong-birth" {
				expectedPID = 0
			}
			if err != nil || row.Keeper.PID != expectedPID {
				t.Fatalf("kernel and birth check: %+v %v", row, err)
			}
			if err := folder.endGateHolder(context.Background(), gate, row); err != nil {
				t.Fatal(err)
			}
			if op == "wrong-birth" {
				taken, err := gate.try()
				if err != nil || taken {
					t.Fatalf("unverified holder lost the lock: %v %v", taken, err)
				}
				folderKill(t, child)
			} else {
				exit, ok := child.Wait().(*exec.ExitError)
				if !ok || exit.ExitCode() != -1 {
					t.Fatalf("verified holder did not exit by signal: %v", exit)
				}
			}
			if err := gate.close(); err != nil {
				t.Fatal(err)
			}
			if err := testFolderTakeAndClose(folder, "child"); err != nil {
				t.Fatal(err)
			}
		}
	}
}

func TestFolderProxyHeartbeat(t *testing.T) {
	folder := testFolder(t)
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	proxy, err := OpenProxyFolder(exe, filepath.Dir(folder.path))
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		if err := proxy.Close(); err != nil {
			t.Error(err)
		}
	}()
	handle, err := unix.PidfdOpen(proxy.process.PID, 0)
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		if err := unix.Close(handle); err != nil {
			t.Error(err)
		}
	}()
	send := func(signal unix.Signal) {
		t.Helper()
		if err := unix.PidfdSendSignal(handle, signal, nil, 0); err != nil {
			t.Fatal(err)
		}
	}
	defer func() {
		if err := unix.PidfdSendSignal(handle, unix.SIGCONT, nil, 0); err != nil {
			t.Error(err)
		}
	}()
	await := func(want bool) {
		t.Helper()
		tick := time.NewTicker(10 * time.Millisecond)
		defer tick.Stop()
		deadline := time.NewTimer(StaleAfter)
		defer deadline.Stop()
		for proxy.Unresponsive() != want {
			select {
			case <-deadline.C:
				t.Fatalf("did not observe proxy unresponsive=%v", want)
			case <-tick.C:
			}
		}
	}
	for round := 0; round < 20; round++ {
		send(unix.SIGSTOP)
		await(true)
		send(unix.SIGCONT)
		await(false)
	}
}

func TestFolderWSLProxyCrash(t *testing.T) {
	exe, root := os.Getenv("KEEPER_FOLDER_WINDOWS_EXE"), os.Getenv("KEEPER_FOLDER_WINDOWS_ROOT")
	if exe == "" || root == "" {
		t.Skip("Windows executable and native root are required")
	}
	keeper, err := FolderProcess()
	if err != nil {
		t.Fatal(err)
	}
	for round := 0; round < 20; round++ {
		proxy, err := OpenProxyFolder(exe, root)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = proxy.Close() })
		row := testFolderRow("wsl-child")
		row.Side, row.Keeper = Ubuntu, keeper
		if _, err := proxy.Hold(row); err != nil {
			t.Fatal(err)
		}
		stop := exec.Command(exe, FolderProxyMode, "end", strconv.Itoa(proxy.process.PID), proxy.process.Birth)
		if output, err := stop.CombinedOutput(); err != nil {
			t.Fatalf("end Windows half: %v %s", err, output)
		}
		select {
		case <-proxy.done:
		case <-time.After(HolderNamed):
			t.Fatal("WSL side did not observe Windows exit")
		}
		replacement, err := OpenProxyFolder(exe, root)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() {
			if err := replacement.Close(); err != nil {
				t.Error(err)
			}
		})
		bridge := replacement.Reader()
		quick, err := bridge.Quick()
		if err != nil || quick.Total[Physical] == 0 || quick.Total[Commit] == 0 ||
			!quick.At.IsZero() || len(quick.GuestHolds) != 0 || quick.GuestMost != 0 {
			t.Fatalf("native host limits through the WSL pipe: %+v %v", quick, err)
		}
		combined := NewReader(bridge)
		for _, sample := range []func() (Reading, error){combined.Read, combined.Quick} {
			memory, err := sample()
			if err != nil || memory.Total[Physical] == 0 || memory.Total[Commit] == 0 || memory.Total[Local] == 0 {
				t.Fatalf("joined host and guest limits: %+v %v", memory, err)
			}
		}
		file, err := replacement.Reopen(row)
		if err != nil {
			t.Fatal(err)
		}
		if err := file.Close(); err != nil {
			t.Fatal(err)
		}
		if err := replacement.Close(); err != nil {
			t.Fatal(err)
		}
	}
}

func TestFolderReadOnlyRoot(t *testing.T) {
	root := t.TempDir()
	if err := os.Chmod(root, 0500); err != nil {
		t.Fatal(err)
	}
	defer func() {
		if err := os.Chmod(root, 0700); err != nil {
			t.Error(err)
		}
	}()
	if os.Geteuid() == 0 {
		t.Skip("root bypasses owner write permissions")
	}
	if _, err := OpenFolder(root); !errors.Is(err, os.ErrPermission) {
		t.Fatalf("read-only folder open: %v", err)
	}
}

func TestUnixAdmissionIgnoresLegacyLockFile(t *testing.T) {
	d := testFolder(t)
	legacy := filepath.Join(d.path, "admission.lock")
	if err := os.WriteFile(legacy, nil, 0600); err != nil {
		t.Fatal(err)
	}
	first, err := d.Lock(context.Background(), nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer first()
	if err := os.Remove(legacy); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 100*time.Millisecond)
	defer cancel()
	second, err := d.Lock(ctx, nil, nil)
	if err == nil {
		defer second()
		t.Fatal("two simultaneous exclusive admission locks")
	}
	if !errors.Is(err, context.DeadlineExceeded) {
		t.Fatal(err)
	}
}

func TestUnixRunningRowRestored(t *testing.T) {
	d := testFolder(t)
	row := testFolderRow("running")
	row.State = Running
	row.Since = time.Unix(20, 0)
	file, err := d.Hold(row)
	if err != nil {
		t.Fatal(err)
	}
	defer file.Release()
	j := runJob{k: New(Parts{Folder: d}), row: row, file: file, started: true}
	if err := os.Remove(d.rowPath(row.ID)); err != nil {
		t.Fatal(err)
	}
	writeErr := j.write(row)
	rows, err := d.Rows()
	if err != nil {
		t.Fatal(err)
	}
	defer j.file.Release()
	if writeErr != nil || len(rows) != 1 || rows[0].Row.ID != row.ID || !rows[0].Row.Since.Equal(row.Since) || rows[0].Row.Note != "Restored the missing keeper row" {
		t.Fatalf("running row absent and loss undetected after heartbeat, write failed=%v", writeErr != nil)
	}
}

func TestLinuxPassesExpiredForeignReservation(t *testing.T) {
	d := testFolder(t)
	row := testFolderRow("deadwin")
	row.Side = Windows
	row.State = Running
	row.Expected = Memory{Physical: 600 * MB, Commit: 600 * MB}
	row.Group = &Identity{How: "job object", Name: row.ID, Number: "unused", Certain: true}
	file, err := d.Hold(row)
	if err != nil {
		t.Fatal(err)
	}
	if err = file.Release(); err != nil {
		t.Fatal(err)
	}
	k := New(Parts{Folder: d, Groups: NewGroups(), Clock: runFixedClock{at: time.Unix(10, 0)}})
	cleanErr := k.Clean(context.Background())
	rows, err := d.Rows()
	if err != nil {
		t.Fatal(err)
	}
	ask := Row{ID: "guest", Side: Ubuntu, Expected: Memory{Local: 400 * MB}}
	limits := Memory{Physical: KeepFree + 700*MB, Commit: KeepFree + 700*MB, Local: KeepFree + 700*MB}
	if answer := (MemoryRules{}).Decide(ask, rows, Reading{Total: limits, Free: limits}); answer.Yes || cleanErr != nil {
		t.Fatalf("foreign reservation was not retained: rows=%d err=%v answer=%+v", len(rows), cleanErr, answer)
	}
	k.clock = runFixedClock{at: time.Unix(10, 0).Add(25 * time.Hour)}
	if err := k.Clean(context.Background()); err != nil {
		t.Fatal(err)
	}
	rows, err = d.Rows()
	if err != nil || len(rows) != 1 {
		t.Fatalf("foreign recovery record should remain until absence is proven: %v, %v", rows, err)
	}
	rows[0].Quiet = 25 * time.Hour // the boot clock used to read the persisted heartbeat
	if answer := (MemoryRules{}).Decide(ask, rows, Reading{Total: limits, Free: limits}); !answer.Yes {
		t.Fatalf("expired foreign reservation still counted: %+v", answer)
	}
}

func TestUnixAnswerCapKeepsNewest(t *testing.T) {
	d := testFolder(t)
	if err := d.Remember("first", Answer{Yes: true}); err != nil {
		t.Fatal(err)
	}
	first := filepath.Join(d.answerDir(), "answer-first.json")
	past := time.Now().Add(-48 * time.Hour)
	if err := os.Chtimes(first, past, past); err != nil {
		t.Fatal(err)
	}
	if err := d.Remember("recent", Answer{Yes: true}); err != nil {
		t.Fatal(err)
	}
	recent := filepath.Join(d.answerDir(), "answer-recent.json")
	for i := range 9998 {
		if err := os.Link(recent, filepath.Join(d.answerDir(), "answer-test-"+strconv.Itoa(i)+".json")); err != nil {
			t.Fatal(err)
		}
	}
	if err := d.Remember("last", Answer{Yes: true}); err != nil {
		t.Fatal(err)
	}
	entries, err := os.ReadDir(d.answerDir())
	if err != nil || len(entries) != 10000 {
		t.Fatalf("answer count %d: %v", len(entries), err)
	}
	if _, found, err := d.Remembered("first"); err != nil || found {
		t.Fatalf("oldest answer found=%v err=%v", found, err)
	}
	if _, found, err := d.Remembered("last"); err != nil || !found {
		t.Fatalf("newest answer found=%v err=%v", found, err)
	}
}
