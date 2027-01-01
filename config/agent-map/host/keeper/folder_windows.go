package keeper

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"os"
	"runtime"
	"strings"
	"unsafe"

	"golang.org/x/sys/windows"
)

func folderBoot() (string, error) {
	// SystemBootEnvironmentInformation starts with the boot environment GUID.
	var info [64]byte
	status, _, _ := windows.NewLazySystemDLL("ntdll.dll").NewProc("NtQuerySystemInformation").Call(
		90, uintptr(unsafe.Pointer(&info[0])), uintptr(len(info)), 0,
	)
	if status != 0 {
		return "", fmt.Errorf("NtQuerySystemInformation boot environment: 0x%x", status)
	}
	return fmt.Sprintf("%x", info[:16]), nil
}

func folderOpenRow(path string, write, create bool) (*os.File, error) {
	name, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return nil, err
	}
	access := uint32(windows.GENERIC_READ)
	share := uint32(windows.FILE_SHARE_READ | windows.FILE_SHARE_WRITE | windows.FILE_SHARE_DELETE)
	if write {
		access |= windows.GENERIC_WRITE | windows.DELETE
		share = windows.FILE_SHARE_READ
	}
	mode := uint32(windows.OPEN_EXISTING)
	if create {
		mode = windows.CREATE_NEW
	}
	h, err := windows.CreateFile(name, access, share, nil, mode,
		windows.FILE_ATTRIBUTE_NORMAL|windows.FILE_FLAG_OPEN_REPARSE_POINT, 0)
	if errors.Is(err, windows.ERROR_SHARING_VIOLATION) {
		return nil, folderBusy
	}
	if err != nil {
		return nil, err
	}
	return os.NewFile(uintptr(h), path), nil
}

func folderTryRow(f *os.File, exclusive bool) error {
	mode := uint32(windows.LOCKFILE_FAIL_IMMEDIATELY)
	if exclusive {
		mode |= windows.LOCKFILE_EXCLUSIVE_LOCK
	}
	err := windows.LockFileEx(windows.Handle(f.Fd()), mode,
		0, 1, 0, &windows.Overlapped{Offset: folderRecordLimit})
	if errors.Is(err, windows.ERROR_LOCK_VIOLATION) {
		return folderBusy
	}
	return err
}

func folderRemoveHeld(_ string, f *os.File, closeFile func() error) error {
	deleteFile := byte(1)
	return errors.Join(windows.SetFileInformationByHandle(windows.Handle(f.Fd()), windows.FileDispositionInfo, &deleteFile, 1), closeFile())
}

type folderGate struct {
	ask   chan bool
	reply chan folderGateReply
}

type folderGateReply struct {
	taken bool
	err   error
}

func folderOpenGate(dir string) (*folderGate, error) {
	name, err := windows.UTF16PtrFromString(fmt.Sprintf(`Local\DirectorKeeper-%x`, sha256.Sum256([]byte(strings.ToLower(dir)))))
	if err != nil {
		return nil, err
	}
	g := &folderGate{ask: make(chan bool), reply: make(chan folderGateReply)}
	go g.serve(name)
	if result := <-g.reply; result.err != nil {
		return nil, result.err
	}
	return g, nil
}

func (g *folderGate) serve(name *uint16) {
	// Windows mutex ownership belongs to this thread for its entire lifetime.
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	h, err := windows.CreateMutex(nil, false, name)
	if err != nil && !errors.Is(err, windows.ERROR_ALREADY_EXISTS) {
		g.reply <- folderGateReply{err: err}
		return
	}
	g.reply <- folderGateReply{}
	held := false
	for <-g.ask {
		result, err := windows.WaitForSingleObject(h, 0)
		switch result {
		case windows.WAIT_OBJECT_0, windows.WAIT_ABANDONED:
			held = err == nil
		case uint32(windows.WAIT_TIMEOUT):
		default:
			err = errors.Join(err, fmt.Errorf("unexpected keeper mutex wait result: %d", result))
		}
		g.reply <- folderGateReply{taken: held, err: err}
	}
	if held {
		err = windows.ReleaseMutex(h)
	} else {
		err = nil
	}
	g.reply <- folderGateReply{err: errors.Join(err, windows.CloseHandle(h))}
}

func (g *folderGate) try() (bool, error) {
	g.ask <- true
	result := <-g.reply
	return result.taken, result.err
}

func (g *folderGate) check(_ string) error { return nil }

func (g *folderGate) close() error {
	g.ask <- false
	return (<-g.reply).err
}

// FolderProcess identifies the Windows keeper for row registration.
func FolderProcess() (Process, error) {
	var created, exited, kernel, user windows.Filetime
	if err := windows.GetProcessTimes(windows.CurrentProcess(), &created, &exited, &kernel, &user); err != nil {
		return Process{}, fmt.Errorf("read Windows keeper creation time: %w", err)
	}
	return Process{PID: os.Getpid(), Birth: fmt.Sprintf("%08x%08x", created.HighDateTime, created.LowDateTime)}, nil
}

func endProxyProcess(process Process) error {
	return endWindowsProcess(process, func() (bool, error) { return true, nil })
}

func endWindowsProcess(process Process, matches func() (bool, error)) (err error) {
	h, err := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION|windows.PROCESS_TERMINATE|windows.SYNCHRONIZE, false, uint32(process.PID))
	if errors.Is(err, windows.ERROR_INVALID_PARAMETER) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("open Windows half: %w", err)
	}
	defer func() { err = errors.Join(err, windows.CloseHandle(h)) }()
	var created, exited, kernel, user windows.Filetime
	if err := windows.GetProcessTimes(h, &created, &exited, &kernel, &user); err != nil {
		return fmt.Errorf("verify Windows half creation time: %w", err)
	}
	if fmt.Sprintf("%08x%08x", created.HighDateTime, created.LowDateTime) != process.Birth {
		return nil // the exact process has exited
	}
	state, err := windows.WaitForSingleObject(h, 0)
	if err != nil || state == windows.WAIT_OBJECT_0 {
		return err
	}
	if state != uint32(windows.WAIT_TIMEOUT) {
		return fmt.Errorf("unexpected Windows half wait result: %d", state)
	}
	if verified, err := matches(); err != nil || !verified {
		return err
	}
	if err := windows.TerminateProcess(h, 1); err != nil {
		return fmt.Errorf("end Windows half: %w", err)
	}
	state, err = windows.WaitForSingleObject(h, uint32(StaleAfter.Milliseconds()))
	if state != windows.WAIT_OBJECT_0 || err != nil {
		return errors.Join(fmt.Errorf("Windows half exit could not be confirmed (wait result %d)", state), err)
	}
	return nil
}

const folderProofByte = folderRecordLimit + 1

func (f *nativeFile) lockProof() error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.file == nil {
		return errors.New("keeper row closed before recording mutex owner")
	}
	return windows.LockFileEx(windows.Handle(f.file.Fd()), windows.LOCKFILE_EXCLUSIVE_LOCK|windows.LOCKFILE_FAIL_IMMEDIATELY,
		0, 1, 0, &windows.Overlapped{Offset: folderProofByte})
}

func (f *nativeFile) unlockProof() error {
	f.mu.Lock()
	if f.file == nil {
		f.mu.Unlock()
		return nil
	}
	err := windows.UnlockFileEx(windows.Handle(f.file.Fd()), 0, 1, 0, &windows.Overlapped{Offset: folderProofByte})
	f.mu.Unlock()
	if err != nil {
		// The row must release the proof even if the explicit unlock failed.
		f.stop()
		f.mu.Lock()
		defer f.mu.Unlock()
		if f.file != nil {
			return errors.Join(err, f.release())
		}
	}
	return err
}

func (d *nativeFolder) gateHolder(_ *folderGate) (Row, error) {
	rows, err := d.Rows()
	if err != nil {
		return Row{}, err
	}
	var found Row
	for _, seen := range rows {
		row := seen.Row
		if !seen.Alive || seen.Unsure || row.Lock != "has" || windowsGateProcess(row).PID <= 1 {
			continue
		}
		held, err := d.hasProof(row.ID)
		if err != nil {
			return Row{}, err
		}
		if held {
			exact, err := windowsGateBirthMatches(windowsGateProcess(row))
			if err != nil {
				return Row{}, err
			}
			if !exact {
				continue
			}
			if found.ID != "" {
				return Row{}, nil
			}
			found = row
		}
	}
	return found, nil
}

func windowsGateProcess(row Row) Process {
	if row.Side == Windows {
		return row.Keeper
	}
	if row.Side == Ubuntu && row.Partner != nil {
		return *row.Partner
	}
	return Process{}
}

func (d *nativeFolder) hasProof(id string) (held bool, err error) {
	file, err := folderOpenRow(d.rowPath(id), false, false)
	if errors.Is(err, os.ErrNotExist) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	defer func() { err = errors.Join(err, file.Close()) }()
	err = windows.LockFileEx(windows.Handle(file.Fd()), windows.LOCKFILE_FAIL_IMMEDIATELY,
		0, 1, 0, &windows.Overlapped{Offset: folderProofByte})
	if errors.Is(err, windows.ERROR_LOCK_VIOLATION) {
		return true, nil
	}
	return false, err
}

func (d *nativeFolder) endGateHolder(ctx context.Context, gate *folderGate, row Row) error {
	current, err := d.gateHolder(gate)
	process := windowsGateProcess(row)
	if err != nil || !sameFolderHolder(current, row) || windowsGateProcess(current) != process || process.PID <= 1 || process.PID == os.Getpid() {
		return err
	}
	return endWindowsProcess(process, func() (bool, error) {
		current, err := d.gateHolder(gate)
		return sameFolderHolder(current, row) && windowsGateProcess(current) == process, errors.Join(err, ctx.Err())
	})
}

func proxyKeeperAlive(_ Process) (bool, error) {
	return false, errors.New("Ubuntu keeper identity must be checked from Ubuntu")
}

func windowsGateBirthMatches(process Process) (bool, error) {
	matched, err := windowsBirthMatches(process)
	if errors.Is(err, windows.ERROR_ACCESS_DENIED) {
		return false, nil
	}
	return matched, err
}

func windowsBirthMatches(process Process) (matched bool, err error) {
	h, err := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION|windows.SYNCHRONIZE, false, uint32(process.PID))
	if errors.Is(err, windows.ERROR_INVALID_PARAMETER) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	defer func() { err = errors.Join(err, windows.CloseHandle(h)) }()
	var created, exited, kernel, user windows.Filetime
	if err := windows.GetProcessTimes(h, &created, &exited, &kernel, &user); err != nil {
		return false, err
	}
	state, err := windows.WaitForSingleObject(h, 0)
	return state == uint32(windows.WAIT_TIMEOUT) &&
		fmt.Sprintf("%08x%08x", created.HighDateTime, created.LowDateTime) == process.Birth, err
}

func folderWindowsReader() (Reader, error) {
	return NewWindowsReader()
}

func folderWSLPresent() (bool, error) {
	held, err := wslMemory()
	return held != nil, err
}

func folderUnlockRow(f *os.File) error {
	return windows.UnlockFileEx(windows.Handle(f.Fd()), 0, 1, 0, &windows.Overlapped{Offset: folderRecordLimit})
}

func unsupportedFolderLock(err error) error {
	if errors.Is(err, windows.ERROR_INVALID_FUNCTION) || errors.Is(err, windows.ERROR_NOT_SUPPORTED) {
		return ErrFolderLocks
	}
	return err
}
