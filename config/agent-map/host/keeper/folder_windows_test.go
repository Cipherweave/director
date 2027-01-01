package keeper

import (
	"context"
	"os"
	"path/filepath"
	"time"

	"golang.org/x/sys/windows"
	"os/exec"
	"testing"
)

func TestFolderVerifiedWindowsHolder(t *testing.T) {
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
				t.Fatalf("mutex proof and birth check: %+v %v", row, err)
			}
			if err := folder.endGateHolder(context.Background(), gate, row); err != nil {
				t.Fatal(err)
			}
			if op == "wrong-birth" {
				taken, err := gate.try()
				if err != nil || taken {
					t.Fatalf("unverified holder lost the mutex: %v %v", taken, err)
				}
				folderKill(t, child)
			} else {
				if _, ok := child.Wait().(*exec.ExitError); !ok {
					t.Fatal("verified holder did not exit")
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

func TestFolderWindowsDeleteAndHeartbeat(t *testing.T) {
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
		// During exceptional exit the watchdog may already have ended this helper.
		if err := proxy.Close(); err != nil && !proxy.Unresponsive() {
			t.Error(err)
		}
	}()
	row := testFolderRow("windows-proxy")
	row.Side = Windows
	file, err := proxy.Hold(row)
	if err != nil {
		t.Fatal(err)
	}
	handle, err := windows.OpenProcess(0x0800, false, uint32(proxy.process.PID))
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		if err := windows.CloseHandle(handle); err != nil {
			t.Error(err)
		}
	}()
	dll := windows.NewLazySystemDLL("ntdll.dll")
	suspend, resume := dll.NewProc("NtSuspendProcess"), dll.NewProc("NtResumeProcess")
	apply := func(proc *windows.LazyProc) {
		t.Helper()
		if result, _, err := proc.Call(uintptr(handle)); result != 0 {
			t.Fatalf("change test proxy suspension: status 0x%x, %v", result, err)
		}
	}
	await := func(want bool) {
		t.Helper()
		tick := time.NewTicker(10 * time.Millisecond)
		defer tick.Stop()
		deadline := time.NewTimer(StaleAfter)
		defer deadline.Stop()
		for proxy.Unresponsive() != want {
			select {
			case <-deadline.C:
				t.Fatalf("did not observe Windows proxy unresponsive=%v", want)
			case <-tick.C:
			}
		}
	}
	for round := 0; round < 20; round++ {
		if err := os.Remove(folder.rowPath(row.ID)); err == nil {
			t.Fatal("Windows deleted a held row")
		}
		apply(suspend)
		await(true)
		apply(resume)
		await(false)
	}
	apply(suspend)
	await(true)
	select {
	case <-proxy.done:
	case <-time.After(HolderEnded + 3*time.Second):
		apply(resume)
		t.Fatal("watchdog did not confirm Windows half exit")
	}
	if err := proxy.Err(); err == nil {
		t.Fatal("watchdog exit was not distinguishable from a normal proxy close")
	}
	if err := file.Release(); err == nil {
		t.Fatal("old connection unexpectedly accepted a release")
	}
	rows, err := folder.Rows()
	if err != nil || len(rows) != 1 || rows[0].Alive || rows[0].Unsure {
		t.Fatalf("watchdog retained row: %+v %v", rows, err)
	}
	if err := testFolderTakeAndClose(folder, row.ID); err != nil {
		t.Fatal(err)
	}
}

func TestFolderProxyReader(t *testing.T) {
	folder := testFolder(t)
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	proxy, err := OpenProxyFolder(exe, filepath.Dir(folder.path))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := proxy.Close(); err != nil {
			t.Error(err)
		}
	})
	reader := proxy.Reader()
	full, err := reader.Read()
	if err != nil || full.At.IsZero() || full.Total[Physical] == 0 || full.Total[Commit] == 0 {
		t.Fatalf("full Windows reading: %+v %v", full, err)
	}
	quick, err := reader.Quick()
	if err != nil || !quick.At.IsZero() || quick.Total[Physical] != full.Total[Physical] ||
		quick.Total[Commit] == 0 || len(quick.GuestHolds) != 0 || quick.GuestMost != 0 {
		t.Fatalf("Windows brake limits: %+v %v", quick, err)
	}
	for _, limit := range []Limit{Physical, Commit} {
		if available, ok := quick.Free[limit]; !ok || available > quick.Total[limit] {
			t.Fatalf("invalid quick limit %q: %+v", limit, quick)
		}
	}
}

func TestFolderRejectsStorageWithoutLocks(t *testing.T) {
	root := os.Getenv("DIRECTOR_TEST_UNC_ROOT")
	if root == "" {
		t.Skip("requires an isolated Windows UNC folder with no byte range locks")
	}
	_, err := OpenFolder(root)
	if err == nil {
		t.Fatal("opened a folder that cannot lock files")
	}
	if err.Error() != "The admission folder is on a drive that cannot lock files" {
		t.Fatalf("unexpected admission error: %v", err)
	}
	if err := filepath.WalkDir(root, func(_ string, d os.DirEntry, err error) error {
		if err == nil && !d.IsDir() {
			t.Error("folder probe left a file behind")
		}
		return err
	}); err != nil {
		t.Fatal(err)
	}
}
