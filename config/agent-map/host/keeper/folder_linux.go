package keeper

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"os"
	"strconv"
	"strings"

	"golang.org/x/sys/unix"
)

func folderBoot() (string, error) {
	body, err := os.ReadFile("/proc/sys/kernel/random/boot_id")
	return strings.TrimSpace(string(body)), err
}

// FolderProcess identifies the Linux keeper for row registration.
func FolderProcess() (Process, error) {
	pid := os.Getpid()
	birth, err := folderBirth(pid)
	return Process{PID: pid, Birth: birth}, err
}

func folderBirth(pid int) (string, error) {
	body, err := os.ReadFile(fmt.Sprintf("/proc/%d/stat", pid))
	if err != nil {
		return "", err
	}
	tail := strings.LastIndexByte(string(body), ')')
	fields := strings.Fields(string(body[tail+1:]))
	if tail < 0 || len(fields) <= 19 {
		return "", errors.New("incomplete keeper process stat")
	}
	boot, err := folderBoot()
	if err != nil {
		return "", err
	}
	return boot + "-" + fields[19], nil
}

func (g *folderGate) ownerPID() (pid int, err error) {
	var info unix.Stat_t
	if err := unix.Fstat(int(g.file.Fd()), &info); err != nil {
		return 0, fmt.Errorf("identify admission lock file: %w", err)
	}
	f, err := os.Open("/proc/locks")
	if err != nil {
		return 0, fmt.Errorf("read kernel lock owners: %w", err)
	}
	defer func() { err = errors.Join(err, f.Close()) }()
	scan := bufio.NewScanner(f)
	for scan.Scan() {
		fields := strings.Fields(scan.Text())
		if len(fields) < 8 || fields[1] != "FLOCK" || fields[3] != "WRITE" {
			continue
		}
		parts := strings.Split(fields[5], ":")
		if len(parts) != 3 {
			continue
		}
		major, e1 := strconv.ParseUint(parts[0], 16, 32)
		minor, e2 := strconv.ParseUint(parts[1], 16, 32)
		inode, e3 := strconv.ParseUint(parts[2], 10, 64)
		if e1 == nil && e2 == nil && e3 == nil && inode == info.Ino &&
			uint32(major) == unix.Major(uint64(info.Dev)) && uint32(minor) == unix.Minor(uint64(info.Dev)) {
			return strconv.Atoi(fields[4])
		}
	}
	return 0, scan.Err()
}

func (d *nativeFolder) gateHolder(g *folderGate) (Row, error) {
	pid, err := g.ownerPID()
	if err != nil || pid <= 1 {
		return Row{}, err
	}
	birth, err := folderBirth(pid)
	if errors.Is(err, os.ErrNotExist) {
		return Row{}, nil
	}
	if err != nil {
		return Row{}, fmt.Errorf("read admission holder identity: %w", err)
	}
	rows, err := d.Rows()
	if err != nil {
		return Row{}, err
	}
	var match Row
	for _, row := range rows {
		if row.Alive && !row.Unsure && row.Row.Side == Unix && row.Row.Lock == "has" &&
			row.Row.Keeper == (Process{PID: pid, Birth: birth}) {
			if match.ID != "" {
				return Row{}, nil
			}
			match = row.Row
		}
	}
	return match, nil
}

func (d *nativeFolder) endGateHolder(ctx context.Context, g *folderGate, row Row) (err error) {
	current, err := d.gateHolder(g)
	if err != nil || !sameFolderHolder(current, row) || current.Keeper != row.Keeper || row.Keeper.PID == os.Getpid() {
		return err
	}
	handle, err := unix.PidfdOpen(row.Keeper.PID, 0)
	if errors.Is(err, unix.ESRCH) || errors.Is(err, unix.ENOSYS) || errors.Is(err, unix.EPERM) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("open admission holder identity: %w", err)
	}
	defer func() { err = errors.Join(err, unix.Close(handle)) }()
	// Recheck kernel ownership and the recorded birth after binding to the PID.
	current, err = d.gateHolder(g)
	if err != nil || current.Keeper != row.Keeper || !sameFolderHolder(current, row) {
		return err
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	if err := unix.PidfdSendSignal(handle, unix.SIGKILL, nil, 0); err != nil && !errors.Is(err, unix.ESRCH) {
		return fmt.Errorf("end stalled admission holder: %w", err)
	}
	// The caller must obtain the kernel lock before moving on.
	return nil
}

func endProxyProcess(process Process) (err error) {
	handle, err := unix.PidfdOpen(process.PID, 0)
	if errors.Is(err, unix.ESRCH) {
		return nil
	}
	if err != nil {
		return err
	}
	defer func() { err = errors.Join(err, unix.Close(handle)) }()
	birth, err := folderBirth(process.PID)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	if birth != process.Birth {
		return nil // the exact process has exited
	}
	if err := unix.PidfdSendSignal(handle, unix.SIGKILL, nil, 0); err != nil && !errors.Is(err, unix.ESRCH) {
		return err
	}
	n, err := unix.Poll([]unix.PollFd{{Fd: int32(handle), Events: unix.POLLIN}}, int(StaleAfter.Milliseconds()))
	if n != 1 || err != nil {
		return errors.Join(errors.New("proxy exit could not be confirmed"), err)
	}
	return nil
}

func proxyKeeperAlive(process Process) (bool, error) {
	birth, err := folderBirth(process.PID)
	if errors.Is(err, os.ErrNotExist) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	return birth == process.Birth, nil
}

func folderWindowsReader() (Reader, error) { return nil, ErrNoWindows }

func folderWSLPresent() (bool, error) { return true, nil }

func windowsGroupGone(_ Row) (bool, error) { return false, nil }
