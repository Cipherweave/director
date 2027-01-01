package keeper

import (
	"context"
	"errors"
	"fmt"
	"os"
	"strings"

	"golang.org/x/sys/unix"
)

func folderBoot() (string, error) {
	id, err := unix.Sysctl("kern.bootsessionuuid")
	return strings.ToLower(id), err
}

func (d *nativeFolder) gateHolder(g *folderGate) (Row, error) {
	if err := g.check(d.path); err != nil {
		return Row{}, err
	}
	rows, err := d.Rows()
	if err != nil {
		return Row{}, err
	}
	var holder Row
	for _, seen := range rows {
		row := seen.Row
		if !seen.Alive || seen.Unsure || row.Side != Unix || row.Lock != "has" {
			continue
		}
		current, err := darwinFolderProcess(row.Keeper.PID)
		if err != nil || current != row.Keeper {
			continue
		}
		if holder.ID != "" {
			return Row{}, nil
		}
		holder = row
	}
	return holder, nil
}

func (d *nativeFolder) endGateHolder(_ context.Context, _ *folderGate, _ Row) error { return nil }

// FolderProcess identifies the macOS keeper for row registration.
func FolderProcess() (Process, error) {
	return darwinFolderProcess(os.Getpid())
}

func darwinFolderProcess(pid int) (Process, error) {
	info, err := unix.SysctlKinfoProc("kern.proc.pid", pid)
	if err != nil {
		return Process{}, fmt.Errorf("read macOS keeper creation time: %w", err)
	}
	return Process{PID: pid, Birth: fmt.Sprintf("%d.%06d", info.Proc.P_starttime.Sec, info.Proc.P_starttime.Usec)}, nil
}

func endProxyProcess(_ Process) error {
	return errors.New("Windows proxy ending is unavailable on macOS")
}

func proxyKeeperAlive(_ Process) (bool, error) {
	return false, errors.New("Ubuntu keeper identity must be checked from Ubuntu")
}

func folderWindowsReader() (Reader, error) { return nil, ErrNoWindows }

func folderWSLPresent() (bool, error) { return true, nil }

func windowsGroupGone(_ Row) (bool, error) { return false, nil }
