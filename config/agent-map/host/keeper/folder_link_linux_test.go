package keeper

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"golang.org/x/sys/unix"
)

func TestFolderCleanupContinues(t *testing.T) {
	folder := testFolder(t)
	root := filepath.Dir(folder.path)
	old := filepath.Join(root, "keeper-boot-stale")
	if err := os.Mkdir(old, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("absent", filepath.Join(old, "admission.lock")); err != nil {
		t.Fatal(err)
	}
	if _, err := OpenFolder(root); err != nil {
		t.Fatal(err)
	}
}

func TestFolderReconnect(t *testing.T) {
	testFolderReconnect(t, false)
}

func TestFolderReconnectWSL(t *testing.T) {
	testFolderReconnect(t, true)
}

func testFolderReconnect(t *testing.T, wsl bool) {
	var exe, root string
	if wsl {
		exe, root = os.Getenv("KEEPER_FOLDER_WINDOWS_EXE"), os.Getenv("KEEPER_FOLDER_WINDOWS_ROOT")
		if exe == "" || root == "" {
			t.Skip("Windows executable and native root are required")
		}
	} else {
		var err error
		exe, err = os.Executable()
		if err != nil {
			t.Fatal(err)
		}
		root = t.TempDir()
	}
	launcher := filepath.Join(t.TempDir(), "fixture-proxy")
	script := "#!/bin/sh\nexec '" + strings.ReplaceAll(exe, "'", "'\"'\"'") + "' \"$@\"\n"
	if err := os.WriteFile(launcher, []byte(script), 0700); err != nil {
		t.Fatal(err)
	}
	folder := OpenReconnectFolder(launcher, root, t.TempDir())
	defer folder.Close()
	observer, err := OpenProxyFolder(exe, root)
	if err != nil {
		t.Fatal(err)
	}
	defer observer.Close()

	row := testFolderRow("reconnect")
	row.Side = Ubuntu
	row.Keeper, err = FolderProcess()
	if err != nil {
		t.Fatal(err)
	}
	var file File
	await := func(fn func() bool) {
		t.Helper()
		deadline := time.Now().Add(5 * time.Second)
		for !fn() {
			if time.Now().After(deadline) {
				t.Fatal("keeper did not return within five seconds")
			}
			time.Sleep(100 * time.Millisecond)
		}
	}
	await(func() bool {
		file, err = folder.Hold(row)
		if err != nil && !errors.Is(err, ErrNoWindows) {
			t.Fatal(err)
		}
		return err == nil
	})
	checkReserved := func() {
		t.Helper()
		rows, err := observer.Rows()
		if err != nil || len(rows) != 1 || (!rows[0].Alive && !rows[0].Unsure) {
			t.Fatalf("lost reservation: %+v %v", rows, err)
		}
		if f, _, err := observer.Take(row.ID); !errors.Is(err, ErrHeld) {
			if f != nil {
				_ = f.Release()
			}
			t.Fatalf("second taker: %v", err)
		}
	}
	fixtureProcess := func(action string, p *ProxyFolder) {
		t.Helper()
		if wsl {
			cmd := exec.Command(exe, "-test.run=^TestFolderWindowsFixtureProcess$", "--", action, strconv.Itoa(p.process.PID), p.process.Birth)
			if output, err := cmd.CombinedOutput(); err != nil {
				t.Fatalf("%s %v: %s", action, err, output)
			}
			return
		}
		alive, err := proxyKeeperAlive(p.process)
		if err != nil || alive != (action == "suspend") {
			t.Fatalf("%s: process alive=%v err=%v", action, alive, err)
		}
		if action == "suspend" {
			handle, err := unix.PidfdOpen(p.process.PID, 0)
			if err != nil {
				t.Fatal(err)
			}
			defer unix.Close(handle)
			if err := unix.PidfdSendSignal(handle, unix.SIGSTOP, nil, 0); err != nil {
				t.Fatal(err)
			}
		}
	}
	kill := func(p *ProxyFolder) {
		t.Helper()
		if output, err := exec.Command(exe, FolderProxyMode, "end", strconv.Itoa(p.process.PID), p.process.Birth).CombinedOutput(); err != nil {
			t.Fatalf("end proxy: %s %v", output, err)
		}
	}
	var slowestReconnect time.Duration
	for round := range 20 {
		row.Name = strconv.Itoa(round)
		unlock, err := folder.Lock(context.Background(), file, nil)
		if err != nil {
			t.Fatal(err)
		}
		old := folder.active.Load()
		if err := file.Write(row); err != nil {
			t.Fatal(err)
		}
		ctx, cancel := context.WithCancel(context.Background())
		t.Cleanup(cancel)
		type resumedWrite struct {
			at  time.Time
			err error
		}
		resumed := make(chan resumedWrite, 1)
		go func(row Row) {
			tick := time.NewTicker(100 * time.Millisecond)
			defer tick.Stop()
			for {
				select {
				case <-ctx.Done():
					return
				case <-tick.C:
				}
				ended := false
				select {
				case <-old.done:
					ended = true
				default:
				}
				err := file.Write(row)
				if (err == nil && ended) || (err != nil && !errors.Is(err, ErrNoWindows)) {
					resumed <- resumedWrite{at: time.Now(), err: err}
					return
				}
			}
		}(row)
		start := time.Now()
		kill(old)
		await(func() bool {
			checkReserved()
			select {
			case result := <-resumed:
				if result.err != nil {
					t.Fatal(result.err)
				}
				slowestReconnect = max(slowestReconnect, result.at.Sub(start))
				return true
			default:
				return false
			}
		})
		cancel()
		fixtureProcess("gone", old)
		if folder.active.Load() == old || !errors.Is(unlock(), ErrNoWindows) {
			t.Fatal("old admission lock survived proxy exit")
		}
		rows, err := observer.Rows()
		if err != nil || len(rows) != 1 || rows[0].Row.Name != row.Name || rows[0].Row.Note != "connecting again" {
			t.Fatalf("replacement row: %+v %v", rows, err)
		}
		if wsl {
			memory, err := NewReader(folder.Reader()).Quick()
			if err != nil || memory.Total[Physical] == 0 || memory.Total[Commit] == 0 || memory.Total[Local] == 0 {
				t.Fatalf("reader after reconnect: %+v %v", memory, err)
			}
		}
	}
	t.Logf("20 replacements with writes scheduled every 100 ms, slowest resumed write %s after requesting termination", slowestReconnect)
	old := folder.active.Load()
	fixtureProcess("suspend", old)
	start := time.Now()
	if err := file.Write(row); !errors.Is(err, ErrNoWindows) || time.Since(start) > 2*time.Second {
		t.Fatalf("write to suspended proxy: %s %v", time.Since(start), err)
	}
	// Leave the child suspended for twelve seconds unless the watchdog
	// terminates it, and keep watching the reservation from another proxy.
	for time.Since(start) < 12*time.Second {
		checkReserved()
		time.Sleep(100 * time.Millisecond)
	}
	await(func() bool { return file.Write(row) == nil })
	fixtureProcess("gone", old)

	old = folder.active.Load()
	if err := os.Rename(launcher, launcher+".away"); err != nil {
		t.Fatal(err)
	}
	kill(old)
	for start := time.Now(); time.Since(start) < 5*time.Second; {
		checkReserved()
		callStart := time.Now()
		if _, err := folder.Rows(); !errors.Is(err, ErrNoWindows) || time.Since(callStart) > 2*time.Second {
			t.Fatalf("Rows with missing executable: %s %v", time.Since(callStart), err)
		}
		time.Sleep(100 * time.Millisecond)
	}
	if err := os.Rename(launcher+".away", launcher); err != nil {
		t.Fatal(err)
	}
	await(func() bool { return file.Write(row) == nil })
	fixtureProcess("gone", old)

	if err := file.Close(); err != nil {
		t.Fatal(err)
	}
	last := folder.active.Load()
	if err := folder.Close(); err != nil {
		t.Fatal(err)
	}
	fixtureProcess("gone", last)
	if _, err := folder.Rows(); !errors.Is(err, ErrNoWindows) {
		t.Fatalf("closed folder Rows: %v", err)
	}
}

func TestFolderTornUbuntuReservation(t *testing.T) {
	folder := testFolder(t)
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	p, err := OpenProxyFolder(exe, filepath.Dir(folder.path))
	if err != nil {
		t.Fatal(err)
	}
	defer p.Close()
	row := testFolderRow("torn-reservation")
	row.Side = Ubuntu
	row.Keeper, err = FolderProcess()
	if err != nil {
		t.Fatal(err)
	}
	file, err := p.Hold(row)
	if err != nil {
		t.Fatal(err)
	}
	if err := file.Release(); err != nil {
		t.Fatal(err)
	}
	if err := os.Truncate(folder.rowPath(row.ID), 0); err != nil {
		t.Fatal(err)
	}
	if file, _, err := p.Take(row.ID); !errors.Is(err, ErrHeld) {
		if file != nil {
			_ = file.Release()
		}
		t.Fatalf("taker claimed a torn live Ubuntu row: %v", err)
	}
	if file, _, err := folder.Take(row.ID); !errors.Is(err, ErrHeld) {
		if file != nil {
			_ = file.Release()
		}
		t.Fatalf("native taker claimed a torn live Ubuntu row: %v", err)
	}
	file, err = p.Reopen(row)
	if err != nil {
		t.Fatal(err)
	}
	if err := file.Close(); err != nil {
		t.Fatal(err)
	}
}

func BenchmarkFolderRowsWSL(b *testing.B) {
	exe, root := os.Getenv("KEEPER_FOLDER_WINDOWS_EXE"), os.Getenv("KEEPER_FOLDER_WINDOWS_ROOT")
	if exe == "" || root == "" {
		b.Skip("Windows executable and native root are required")
	}
	for _, count := range []int{10, 30, 60} {
		b.Run(fmt.Sprint(count), func(b *testing.B) {
			benchFolderRows(b, count, func(root string) Folder {
				p, err := OpenProxyFolder(exe, root)
				if err != nil {
					b.Fatal(err)
				}
				b.Cleanup(func() {
					if err := p.Close(); err != nil {
						b.Error(err)
					}
				})
				return p
			}, root)
		})
	}
}

func TestProxySlowRequestKeepsPeer(t *testing.T) {
	root := t.TempDir()
	marker := filepath.Join(root, "delay")
	if err := os.WriteFile(marker, nil, 0600); err != nil {
		t.Fatal(err)
	}
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	launcher := filepath.Join(root, "slow-proxy")
	script := "#!/bin/sh\nwhile IFS= read -r line; do\n" +
		"case \"$line\" in *'\"Op\":\"rows\"'*) if [ -f \"$KEEPER_DELAY_FILE\" ]; then rm \"$KEEPER_DELAY_FILE\"; sleep 1; fi;; esac\n" +
		"printf '%s\\n' \"$line\"\ndone | exec \"$KEEPER_TEST_EXE\" \"$@\"\n"
	if err := os.WriteFile(launcher, []byte(script), 0700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("KEEPER_DELAY_FILE", marker)
	t.Setenv("KEEPER_TEST_EXE", exe)
	p, err := OpenProxyFolder(launcher, root)
	if err != nil {
		t.Fatal(err)
	}
	defer p.Close()
	if _, err := p.Rows(); !errors.Is(err, ErrNoWindows) {
		t.Fatalf("slow request: %v", err)
	}
	deadline := time.Now().Add(4 * time.Second)
	for {
		if _, err := p.Rows(); err == nil {
			return
		} else if time.Now().After(deadline) {
			t.Fatalf("same peer failed to answer after the slow request: %v", err)
		}
	}
}

func TestProxySlowBootDoesNotDiscardConnection(t *testing.T) {
	root := t.TempDir()
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("KEEPER_TEST_EXE", exe)
	launcher := filepath.Join(root, "slow-start")
	script := "#!/bin/sh\nsleep 2.5\nexec \"$KEEPER_TEST_EXE\" \"$@\"\n"
	if err := os.WriteFile(launcher, []byte(script), 0700); err != nil {
		t.Fatal(err)
	}

	proxy, err := OpenProxyFolder(launcher, root)
	if err != nil {
		t.Fatalf("slow Windows startup discarded a usable connection: %v", err)
	}
	defer proxy.Close()
	if _, err := proxy.Rows(); err != nil {
		t.Fatalf("first read after slow startup: %v", err)
	}
}
