package main

import (
	"fmt"
	"io"
	"os"
	"os/exec"
	"runtime"
	"strconv"
	"syscall"

	"golang.org/x/sys/unix"
)

// macOS tells the largest process of a step in bytes.
const rssUnit = 1

// readRoom uses the system's own share of memory that new programs can have, as the app does.
func readRoom() room {
	total, _ := unix.SysctlUint64("hw.memsize")
	percent, err := unix.SysctlUint32("kern.memorystatus_level")
	if err != nil || percent > 100 {
		percent = 0
	}
	return room{free: total / 100 * uint64(percent), total: total, cores: runtime.NumCPU()}
}

// ownerMark names the keeper's handle that closes when the step's owner ends.
const ownerMark = "DIRECTOR_HEAVY_OWNER"

// Kept, so that it is never collected: the keeper acts when it closes.
var keeperLine *os.File

func bindKeeper(cmd *exec.Cmd) func(pid int) {
	attend()
	begun := func(pid int) {
		if cmd.SysProcAttr.Setpgid {
			kin.Lock()
			kin.groups[pid] = true
			kin.Unlock()
		}
	}
	read, write, err := os.Pipe()
	if err != nil {
		diagnostic("keeper", err)
		return begun
	}
	keeperLine = write
	cmd.ExtraFiles = append(cmd.ExtraFiles, read)
	cmd.Env = append(os.Environ(), fmt.Sprintf("%s=%d", ownerMark, 2+len(cmd.ExtraFiles)))
	return begun
}

func ownerGone() <-chan os.Signal {
	gone := make(chan os.Signal, 1)
	fd, err := strconv.Atoi(os.Getenv(ownerMark))
	os.Unsetenv(ownerMark)
	if err == nil && fd > 2 {
		unix.CloseOnExec(fd)
		line := os.NewFile(uintptr(fd), "owner")
		go func() {
			io.Copy(io.Discard, line)
			gone <- syscall.SIGKILL
		}()
	}
	return gone
}

// stopKeeper closes the keeper's line, as happens when this process ends. Without a line the keeper
// is killed, and its owner ends the rest.
func stopKeeper(pid int) {
	if keeperLine != nil {
		keeperLine.Close()
		return
	}
	unix.Kill(pid, unix.SIGKILL)
}

// bindStep: when the keeper is killed, its owner ends the command, which it knows by then.
func bindStep(*exec.Cmd) {
	// In a terminal the group is the person's whole command line, not only this step.
	if group := unix.Getpgrp(); group == os.Getpid() {
		kin.Lock()
		kin.groups[group] = true
		kin.Unlock()
	}
	attend()
}

// bePolite lowers the priority. The command gets both from this process.
func bePolite() {
	if n, err := unix.Getpriority(unix.PRIO_PROCESS, 0); err == nil && n < 10 {
		unix.Setpriority(unix.PRIO_PROCESS, 0, 10)
	}
	slowDisk()
}

// A Mac has no memory limit for a group of programs: a step is only measured there.
func ownScope(uint64) string           { return "" }
func overLimit(string) bool            { return false }
func pastLimit(string) <-chan struct{} { return nil }
func firstToGo() func()                { return func() {} }
