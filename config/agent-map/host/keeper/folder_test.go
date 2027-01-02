package keeper

import (
	"bufio"
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

func testFolder(t *testing.T) *nativeFolder {
	t.Helper()
	folder, err := openNativeFolder(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	return folder
}

func testFolderRow(id string) Row {
	return Row{Version: 1, ID: id, State: Starting, Side: Unix, Kind: Build, Keeper: Process{PID: os.Getpid(), Birth: "fixture"}}
}

func TestFolderChild(t *testing.T) {
	args := os.Args
	for len(args) > 0 && args[0] != "--" {
		args = args[1:]
	}
	if len(args) != 3 {
		return
	}
	folder, err := openNativeFolder(args[2])
	if err != nil {
		t.Fatal(err)
	}
	switch args[1] {
	case "row":
		_, err = folder.Hold(testFolderRow("child"))
	case "gate":
		_, err = folder.Lock(context.Background(), nil, nil)
	case "named-gate", "wrong-birth":
		var file File
		row := testFolderRow("child")
		row.Keeper, err = FolderProcess()
		if runtime.GOOS == "windows" {
			row.Side = Windows
		}
		if err == nil {
			if args[1] == "wrong-birth" {
				row.Keeper.Birth += "-wrong"
			}
			file, err = folder.Hold(row)
		}
		if err == nil {
			_, err = folder.Lock(context.Background(), file, nil)
		}
	case "scan":
		fmt.Println("folder-ready")
		last := map[string]bool{}
		stop := make(chan error, 1)
		go func() { _, err := io.Copy(io.Discard, os.Stdin); stop <- err }()
		for {
			select {
			case err := <-stop:
				if err != nil {
					t.Fatal(err)
				}
				return
			default:
			}
			rows, err := folder.Rows()
			if err != nil {
				t.Fatal(err)
			}
			now := map[string]bool{}
			for _, row := range rows {
				if strings.HasPrefix(row.Row.ID, "dead-") && row.Alive {
					if last[row.Row.ID] {
						t.Fatalf("dead row reported alive twice: %s", row.Row.ID)
					}
					now[row.Row.ID] = true
				}
			}
			last = now
		}
	case "take":
		// The parent starts both contenders before releasing either.
		fmt.Println("folder-ready")
		if _, err := io.ReadFull(os.Stdin, make([]byte, 1)); err != nil {
			t.Fatal(err)
		}
		_, _, err := folder.Take("child")
		switch {
		case errors.Is(err, ErrHeld):
			fmt.Println("held")
			return
		case err != nil:
			t.Fatal(err)
		}
		fmt.Println("taken")
		if _, err := io.Copy(io.Discard, os.Stdin); err != nil {
			t.Fatal(err)
		}
		return
	case "alone":
		_, err = folder.Alone(context.Background())
	case "answer":
		err = folder.Remember("replayed", Answer{Never: true})
	default:
		t.Fatalf("unknown child operation %q", args[1])
	}
	if err != nil {
		t.Fatal(err)
	}
	fmt.Println("folder-ready")
	if args[1] == "row" || args[1] == "gate" || args[1] == "named-gate" || args[1] == "wrong-birth" || args[1] == "alone" {
		if _, err := io.Copy(io.Discard, os.Stdin); err != nil {
			t.Fatal(err)
		}
	}
}

func folderChild(t *testing.T, folder *nativeFolder, op string) (*exec.Cmd, io.WriteCloser, *bufio.Reader) {
	t.Helper()
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command(exe, "-test.run=^TestFolderChild$", "--", op, filepath.Dir(folder.path))
	input, err := cmd.StdinPipe()
	if err != nil {
		t.Fatal(err)
	}
	output, err := cmd.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	cmd.Stderr = os.Stderr
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if cmd.ProcessState == nil {
			if err := cmd.Process.Kill(); err != nil && !errors.Is(err, os.ErrProcessDone) {
				t.Error(err)
			}
			if err := cmd.Wait(); err != nil {
				var exit *exec.ExitError
				if !errors.As(err, &exit) {
					t.Error(err)
				}
			}
		}
	})
	reader := bufio.NewReader(output)
	line, err := reader.ReadString('\n')
	if err != nil || strings.TrimSpace(line) != "folder-ready" {
		t.Fatalf("child did not become ready: %q %v", line, err)
	}
	return cmd, input, reader
}

func folderKill(t *testing.T, cmd *exec.Cmd) {
	t.Helper()
	if err := cmd.Process.Kill(); err != nil {
		t.Fatal(err)
	}
	var exit *exec.ExitError
	if err := cmd.Wait(); !errors.As(err, &exit) {
		t.Fatalf("expected killed child, got %v", err)
	}
}

func TestFolderDeadRowTwoCleaners(t *testing.T) {
	folder := testFolder(t)
	for round := 0; round < 20; round++ {
		holder, _, _ := folderChild(t, folder, "row")
		rows, err := folder.Rows()
		if err != nil || len(rows) != 1 || !rows[0].Alive || rows[0].Unsure {
			t.Fatalf("held row: %+v %v", rows, err)
		}
		if _, _, err := folder.Take("child"); !errors.Is(err, ErrHeld) {
			t.Fatalf("take live row: %v", err)
		}
		folderKill(t, holder)
		rows, err = folder.Rows()
		if err != nil || len(rows) != 1 || rows[0].Alive || rows[0].Unsure {
			t.Fatalf("dead row: %+v %v", rows, err)
		}
		first, firstIn, firstOut := folderChild(t, folder, "take")
		second, secondIn, secondOut := folderChild(t, folder, "take")
		for _, input := range []io.WriteCloser{firstIn, secondIn} {
			if _, err := io.WriteString(input, "x"); err != nil {
				t.Fatal(err)
			}
		}
		read := func(out *bufio.Reader) string {
			t.Helper()
			line, err := out.ReadString('\n')
			if err != nil {
				t.Fatal(err)
			}
			return strings.TrimSpace(line)
		}
		winner, loser := first, second
		a, b := read(firstOut), read(secondOut)
		if a == "held" && b == "taken" {
			winner, loser = second, first
		} else if a != "taken" || b != "held" {
			t.Fatalf("want one claim and one ErrHeld, got %q and %q", a, b)
		}
		if err := loser.Wait(); err != nil {
			t.Fatal(err)
		}
		folderKill(t, winner)
		taken, recovered, err := folder.Take("child")
		if err != nil || recovered.ID != rows[0].Row.ID || recovered.Keeper != rows[0].Row.Keeper ||
			!recovered.Asked.Equal(rows[0].Row.Asked) {
			t.Fatalf("take after dead cleaner: %+v %v", recovered, err)
		}
		if err := taken.Close(); err != nil {
			t.Fatal(err)
		}
	}
}

func TestFolderAbandonedGate(t *testing.T) {
	folder := testFolder(t)
	for round := 0; round < 20; round++ {
		holder, _, _ := folderChild(t, folder, "gate")
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Millisecond)
		_, err := folder.Lock(ctx, nil, nil)
		cancel()
		if !errors.Is(err, context.DeadlineExceeded) {
			t.Fatalf("contending lock: %v", err)
		}
		folderKill(t, holder)
		ctx, cancel = context.WithTimeout(context.Background(), time.Second)
		unlock, err := folder.Lock(ctx, nil, nil)
		cancel()
		if err != nil {
			t.Fatalf("abandoned lock: %v", err)
		}
		if err := unlock(); err != nil {
			t.Fatal(err)
		}
	}
}

func TestFolderReplayAndBadID(t *testing.T) {
	folder := testFolder(t)
	if err := folder.Remember("replayed", Answer{Yes: true}); err != nil {
		t.Fatal(err)
	}
	child, _, _ := folderChild(t, folder, "answer")
	if err := child.Wait(); err != nil {
		t.Fatal(err)
	}
	answer, saved, err := folder.Remembered("replayed")
	if err != nil || !saved || !answer.Yes || answer.Never {
		t.Fatalf("replay: %+v %v %v", answer, saved, err)
	}
	for _, id := range []string{"", "../outside", "name:stream", "foo.", "slash\\back", "Caps"} {
		if _, err := folder.Hold(testFolderRow(id)); err == nil {
			t.Fatalf("accepted invalid ID %q", id)
		}
	}
}

func TestFolderCorruptAndRepair(t *testing.T) {
	folder := testFolder(t)
	for round := 0; round < 20; round++ {
		for _, damage := range []string{`{"id":`, "rubbish\n"} {
			row := testFolderRow("damaged")
			file, err := folder.Hold(row)
			if err != nil {
				t.Fatal(err)
			}
			held := file.(*nativeFile)
			t.Cleanup(func() {
				if err := held.Close(); err != nil {
					t.Error(err)
				}
			})
			held.mu.Lock()
			err = held.file.Truncate(0)
			if err == nil {
				_, err = held.file.WriteAt([]byte(damage), 0)
			}
			rows, readErr := folder.Rows()
			held.mu.Unlock()
			if err != nil || readErr != nil || len(rows) != 1 || !rows[0].Unsure || !rows[0].Alive {
				t.Fatalf("damage: %+v %v %v", rows, err, readErr)
			}
			deadline := time.NewTimer(2 * time.Second)
			ticker := time.NewTicker(10 * time.Millisecond)
			for rows[0].Unsure {
				select {
				case <-deadline.C:
					t.Fatal("held row was not repaired")
				case <-ticker.C:
					rows, err = folder.Rows()
					if err != nil || len(rows) != 1 {
						t.Fatalf("repair: %+v %v", rows, err)
					}
				}
			}
			deadline.Stop()
			ticker.Stop()
			if err := held.Close(); err != nil {
				t.Fatal(err)
			}
		}
	}
}

func TestFolderMissingAndOld(t *testing.T) {
	folder := testFolder(t)
	root := filepath.Dir(folder.path)
	oldPath := filepath.Join(root, "keeper-boot-fixture")
	if err := os.Mkdir(oldPath, 0700); err != nil {
		t.Fatal(err)
	}
	oldInfo, err := os.Stat(oldPath)
	if err != nil {
		t.Fatal(err)
	}
	old := &nativeFolder{path: oldPath, info: oldInfo}
	file, err := old.Hold(testFolderRow("old"))
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		if err := file.Close(); err != nil {
			t.Error(err)
		}
	}()
	if _, err := openNativeFolder(root); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(oldPath); err != nil {
		t.Fatal("old folder with held row was removed:", err)
	}
	if err := file.Release(); err != nil {
		t.Fatal(err)
	}
	if _, err := openNativeFolder(root); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(oldPath); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("old empty folder was retained: %v", err)
	}
	if err := os.RemoveAll(folder.path); err != nil {
		t.Fatal(err)
	}
	if _, err := folder.Rows(); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("missing folder returned %v", err)
	}
}

func TestMain(m *testing.M) {
	if len(os.Args) >= 2 && os.Args[1] == FolderProxyMode {
		if err := RunFolderProxyMode(os.Args[2:], os.Stdin, os.Stdout); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		os.Exit(0)
	}
	_ = os.Unsetenv(KeeperParentEnv) // the tests may run inside a job of Director itself
	os.Exit(m.Run())
}

func TestFolderProxyReopen(t *testing.T) {
	folder := testFolder(t)
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	for round := 0; round < 20; round++ {
		start := func() *ProxyFolder {
			t.Helper()
			proxy, err := OpenProxyFolder(exe, filepath.Dir(folder.path))
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() {
				if err := proxy.Close(); err != nil {
					t.Error(err)
				}
			})
			return proxy
		}
		proxy := start()
		row := testFolderRow("ubuntu")
		row.Side = Ubuntu
		if _, err := proxy.Hold(row); err != nil {
			t.Fatal(err)
		}
		if err := proxy.Close(); err != nil {
			t.Fatal(err)
		}
		rows, err := folder.Rows()
		if err != nil || len(rows) != 1 || rows[0].Alive || rows[0].Row.Keeper != row.Keeper || rows[0].Row.Side != Ubuntu {
			t.Fatalf("retained proxy row: %+v %v", rows, err)
		}
		replacement := start()
		held, err := replacement.Reopen(row)
		if err != nil {
			t.Fatal(err)
		}
		if err := held.Close(); err != nil {
			t.Fatal(err)
		}
		if err := replacement.Close(); err != nil {
			t.Fatal(err)
		}
	}
}

func TestFolderClaimReleaseAndClock(t *testing.T) {
	folder := testFolder(t)
	row := testFolderRow("clock")
	row.Asked = time.Now().Add(24 * time.Hour)
	file, err := folder.Hold(row)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := folder.Hold(row); !errors.Is(err, ErrHeld) {
		t.Fatalf("repeat hold: %v", err)
	}
	rows, err := folder.Rows()
	if err != nil || len(rows) != 1 || rows[0].Row.Asked.IsZero() || rows[0].Row.Asked.Equal(row.Asked) {
		t.Fatalf("folder clock did not replace caller time: %+v %v", rows, err)
	}
	asked := rows[0].Row.Asked
	row.Asked = row.Asked.Add(-72 * time.Hour)
	if err := file.Write(row); err != nil {
		t.Fatal(err)
	}
	if err := file.Release(); err != nil {
		t.Fatal(err)
	}
	taken, recovered, err := folder.Take(row.ID)
	if err != nil || !recovered.Asked.Equal(asked) {
		t.Fatalf("claim and preserve Ask time: %+v %v", recovered, err)
	}
	if _, _, err := folder.Take(row.ID); !errors.Is(err, ErrHeld) {
		t.Fatalf("second claim: %v", err)
	}
	if err := taken.Close(); err != nil {
		t.Fatal(err)
	}
	if _, _, err := folder.Take(row.ID); !errors.Is(err, ErrGone) {
		t.Fatalf("claim removed row: %v", err)
	}
}

func TestFolderAlone(t *testing.T) {
	folder := testFolder(t)
	done, err := folder.Alone(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Millisecond)
	_, err = folder.Alone(ctx)
	cancel()
	if !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("parallel unchecked lock: %v", err)
	}
	done()
	done, err = folder.Alone(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	done()
}

func TestFolderUnlockError(t *testing.T) {
	for _, viaProxy := range []bool{false, true} {
		name := "native"
		if viaProxy {
			name = "proxy"
		}
		t.Run(name, func(t *testing.T) {
			local := testFolder(t)
			var folder Folder = local
			if viaProxy {
				exe, err := os.Executable()
				if err != nil {
					t.Fatal(err)
				}
				proxy, err := OpenProxyFolder(exe, filepath.Dir(local.path))
				if err != nil {
					t.Fatal(err)
				}
				t.Cleanup(func() {
					if err := proxy.Close(); err != nil {
						t.Error(err)
					}
				})
				folder = proxy
			}
			file, err := folder.Hold(testFolderRow("unlock-error"))
			if err != nil {
				t.Fatal(err)
			}
			ctx, cancel := context.WithTimeout(context.Background(), StaleAfter)
			defer cancel()
			unlock, err := folder.Lock(ctx, file, nil)
			if err != nil {
				t.Fatal(err)
			}
			if err := file.Release(); err != nil {
				t.Error(err)
			}
			first := unlock()
			if first == nil || unlock() != first {
				t.Fatalf("unlock failure must be returned consistently: %v", first)
			}
			unlock, err = local.Lock(ctx, nil, nil)
			if err != nil {
				t.Fatal("gate remained held after unlock error:", err)
			}
			if err := unlock(); err != nil {
				t.Fatal(err)
			}
		})
	}
}

func testFolderTakeAndClose(folder Folder, id string) error {
	file, _, err := folder.Take(id)
	if err != nil {
		return err
	}
	return file.Close()
}

func TestFolderAloneOwnerDies(t *testing.T) {
	folder := testFolder(t)
	for round := 0; round < 20; round++ {
		holder, _, _ := folderChild(t, folder, "alone")
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Millisecond)
		_, err := folder.Alone(ctx)
		cancel()
		if !errors.Is(err, context.DeadlineExceeded) {
			t.Fatalf("unchecked holder failed to exclude the waiter: %v", err)
		}
		folderKill(t, holder)
		ctx, cancel = context.WithTimeout(context.Background(), StaleAfter)
		done, err := folder.Alone(ctx)
		if err != nil {
			cancel()
			t.Fatal(err)
		}
		cancel()
		// Context cancellation alone must release the gate, before done is used.
		ctx, cancel = context.WithTimeout(context.Background(), StaleAfter)
		next, err := folder.Alone(ctx)
		if err != nil {
			cancel()
			t.Fatal(err)
		}
		next()
		done()
		cancel()
	}
}

func TestFolderQuietAndRelease(t *testing.T) {
	local := testFolder(t)
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	proxy, err := OpenProxyFolder(exe, filepath.Dir(local.path))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := proxy.Close(); err != nil {
			t.Error(err)
		}
	})
	for index, folder := range []Folder{local, proxy} {
		row := testFolderRow(fmt.Sprintf("quiet-%d", index))
		row.Name = "fixture"
		row.Expected = Memory{Local: 42}
		file, err := folder.Hold(row)
		if err != nil {
			t.Fatal(err)
		}
		read := func() Seen {
			t.Helper()
			rows, err := folder.Rows()
			if err != nil || len(rows) != 1 || rows[0].Unsure {
				t.Fatalf("read quiet row: %+v %v", rows, err)
			}
			return rows[0]
		}
		first := read()
		// Age a saved record by a minute in the folder's own clock domain.
		// The native handle excludes other writers on Windows, so use Write
		// to reset age and a controlled boot-time stamp to check a released row.
		if err := file.Release(); err != nil {
			t.Fatal(err)
		}
		if after := read(); after.Alive || after.Quiet < first.Quiet || after.Row.Name != row.Name ||
			after.Row.Expected[Local] != 42 || !after.Row.Asked.Equal(first.Row.Asked) {
			t.Fatalf("release changed the record: before %+v, after %+v", first, after)
		}
		path := local.rowPath(row.ID)
		body, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		var record Row
		if err := folderDecode(bytes.NewReader(body), &record); err != nil {
			t.Fatal(err)
		}
		record.Wrote = record.Wrote.Add(-time.Minute)
		aged, err := folderEncode(record)
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, aged, 0600); err != nil {
			t.Fatal(err)
		}
		if got := read(); got.Quiet < time.Minute {
			t.Fatalf("quiet age did not come from the stored clock: %v", got.Quiet)
		}
		taken, saved, err := folder.Take(row.ID)
		if err != nil {
			t.Fatal(err)
		}
		if err := taken.Write(saved); err != nil {
			t.Fatal(err)
		}
		if got := read(); got.Quiet >= time.Minute || !got.Row.Asked.Equal(first.Row.Asked) {
			t.Fatalf("write did not reset quiet age while preserving Asked: %+v", got)
		}
		if err := taken.Close(); err != nil {
			t.Fatal(err)
		}
	}
}

func TestRowsDropsFileRemovedAfterEnumeration(t *testing.T) {
	folder, err := OpenFolder(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	d := folder.(*nativeFolder)
	id := "0123456789abcdef0123456789abcdef"
	if err := os.WriteFile(d.rowPath(id), nil, 0600); err != nil {
		t.Fatal(err)
	}
	rows, err := d.rowsWith(func(id string) (Seen, error) {
		if err := os.Remove(d.rowPath(id)); err != nil {
			return Seen{}, err
		}
		return d.readRow(id)
	})
	if err != nil || len(rows) != 0 {
		t.Fatalf("removed row still blocks admission: %+v, %v", rows, err)
	}
}
