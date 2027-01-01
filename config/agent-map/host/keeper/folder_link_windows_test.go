package keeper

import (
	"os"
	"path/filepath"
	"strconv"
	"testing"
	"time"

	"golang.org/x/sys/windows"
)

func TestFolderHeldOldAnswerDoesNotBlockOpen(t *testing.T) {
	folder := testFolder(t)
	for _, id := range []string{"held", "removable"} {
		if err := folder.Remember(id, Answer{Yes: true}); err != nil {
			t.Fatal(err)
		}
		past := time.Now().Add(-48 * time.Hour)
		if err := os.Chtimes(filepath.Join(folder.answerDir(), "answer-"+id+".json"), past, past); err != nil {
			t.Fatal(err)
		}
	}
	path, err := windows.UTF16PtrFromString(filepath.Join(folder.answerDir(), "answer-held.json"))
	if err != nil {
		t.Fatal(err)
	}
	handle, err := windows.CreateFile(path, windows.GENERIC_READ, windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE, nil, windows.OPEN_EXISTING, 0, 0)
	if err != nil {
		t.Fatal(err)
	}
	defer windows.CloseHandle(handle)
	if _, err := OpenFolder(filepath.Dir(folder.path)); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(folder.answerDir(), "answer-removable.json")); err != nil {
		t.Fatalf("unheld old answer was lost: %v", err)
	}
}

// Invoked by the WSL test against the exact fixture child it started.
func TestFolderWindowsFixtureProcess(t *testing.T) {
	if len(os.Args) < 4 || os.Args[len(os.Args)-4] != "--" {
		t.Skip("WSL fixture invocation only")
	}
	args := os.Args[len(os.Args)-3:]
	pid, err := strconv.Atoi(args[1])
	if err != nil {
		t.Fatal(err)
	}
	alive, err := windowsGateBirthMatches(Process{PID: pid, Birth: args[2]})
	if err != nil {
		t.Fatal(err)
	}
	switch args[0] {
	case "gone":
		if alive {
			t.Fatal("fixture process still alive")
		}
	case "suspend":
		if !alive {
			t.Fatal("fixture process identity could not be verified")
		}
		handle, err := windows.OpenProcess(0x0800, false, uint32(pid))
		if err != nil {
			t.Fatal(err)
		}
		defer windows.CloseHandle(handle)
		suspend := windows.NewLazySystemDLL("ntdll.dll").NewProc("NtSuspendProcess")
		if status, _, err := suspend.Call(uintptr(handle)); status != 0 {
			t.Fatalf("NtSuspendProcess status %x: %v", status, err)
		}
	default:
		t.Fatal("unknown fixture operation")
	}
}

func TestFolderWindowsScanDuringUbuntuDisconnect(t *testing.T) {
	folder := testFolder(t)
	row := testFolderRow("ubuntu-connection-gap")
	row.Side = Ubuntu
	file, err := folder.Hold(row)
	if err != nil {
		t.Fatal(err)
	}
	if err := file.Release(); err != nil {
		t.Fatal(err)
	}
	rows, err := folder.Rows()
	if err != nil || len(rows) != 1 || !rows[0].Unsure {
		t.Fatalf("native Windows scan treated a disconnected Ubuntu row as free: %+v %v", rows, err)
	}
}

func TestWindowsForeignGroupAbsenceChecksKeeperBirth(t *testing.T) {
	process, err := FolderProcess()
	if err != nil {
		t.Fatal(err)
	}
	row := Row{Keeper: process, Group: &Identity{Name: "missing-job", How: "job object", Number: "0123456789abcdef0123456789abcdef", Certain: true}}
	if gone, err := windowsGroupGone(row); err != nil || gone {
		t.Fatalf("live keeper: gone=%v err=%v", gone, err)
	}
	row.Keeper.Birth = "different-process-instance"
	if gone, err := windowsGroupGone(row); err != nil || !gone {
		t.Fatalf("old keeper and absent Windows job: gone=%v err=%v", gone, err)
	}
}
