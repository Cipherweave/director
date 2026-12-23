package main

import (
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"os/signal"
	"syscall"

	"golang.org/x/sys/unix"
)

func connect(socket string) (io.ReadWriteCloser, error) { return net.Dial("unix", socket) }

// macOS has no public lock of the open file. This one belongs to the process, and is lost when any
// handle of the file closes: only claim opens it, once.
const setLock = unix.F_SETLK

func adopt() bool { return true }

// remaining: the system knows only our direct children, and the guard is always one of them.
// A program that ended after the last reap is in no table any more, but its end is still to be told.
func remaining(bool) bool { return untold != 0 || len(children(os.Getpid())) > 0 }

func self() string {
	exe, err := os.Executable()
	if err != nil {
		return os.Args[0]
	}
	return exe
}

// Kept, so that it is never collected: the guard acts when it closes.
var guardLine io.WriteCloser

// bind prepares the program's start: in a session of its own, by which its orphans are known. A
// chat's program must not outlive its owner, or the chat would look free while it runs. Nothing in
// macOS ends it with us, so a guard waits until our end closes its input, however that comes.
func bind(cmd *exec.Cmd, chat bool) func(pid int) {
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	kin.Lock()
	kin.token = os.Getenv("DIRECTOR_CALLER")
	kin.Unlock()
	if chat {
		guard := exec.Command(self(), guardMode)
		guard.Dir, guard.Env = "/", []string{}
		guard.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
		line, err := guard.StdinPipe()
		if err == nil {
			err = guard.Start()
		}
		if err != nil {
			diagnostic("guard", err)
		} else {
			guardLine = line
			kin.Lock()
			kin.guard = guard.Process.Pid
			kin.Unlock()
		}
	}
	return func(pid int) {
		kin.Lock()
		kin.sessions[pid] = true
		kin.Unlock()
		if guardLine != nil {
			start, _ := birth(pid)
			fmt.Fprintln(guardLine, pid, start)
		}
	}
}

const guardMode = "--guard"

func init() {
	if len(os.Args) != 2 || os.Args[1] != guardMode {
		return
	}
	signal.Ignore(syscall.SIGHUP, syscall.SIGINT, syscall.SIGTERM)
	var pid int
	var start uint64
	fmt.Fscan(os.Stdin, &pid, &start)
	io.Copy(io.Discard, os.Stdin)
	if now, ok := birth(pid); ok && pid > 1 && now == start {
		syscall.Kill(pid, syscall.SIGKILL)
	}
	os.Exit(0)
}
