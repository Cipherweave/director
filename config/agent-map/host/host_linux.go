package main

import (
	"io"
	"net"
	"os"
	"os/exec"
	"runtime"
	"syscall"

	"golang.org/x/sys/unix"
)

// execHost starts the Windows helper in this process's place. A test counts it instead.
var execHost = syscall.Exec

func connect(socket string) (io.ReadWriteCloser, error) {
	if os.Getenv("DIRECTOR_RELAY") != "" {
		c, err := dialRelay()
		if err == nil {
			return c, nil
		}
		relayFallback("call", err)
	}
	if host := os.Getenv("DIRECTOR_WINDOWS"); host != "" {
		// Each start of a Windows program is checked by the antivirus: only when no relay answered.
		return nil, execHost(host, append([]string{host}, os.Args[1:]...), os.Environ())
	}
	return net.Dial("unix", socket)
}

// A lock of the open file, not of the process: closing another handle never lets go of it.
const setLock = unix.F_OFD_SETLK

// adopt makes orphans of the program come to this process.
func adopt() bool { return unix.Prctl(unix.PR_SET_CHILD_SUBREAPER, 1, 0, 0, 0) == nil }

// remaining: every process below this one is a child of it sooner or later, so the system knows.
func remaining(live bool) bool { return live }

// bind prepares the program's start. A chat's program must not outlive its owner, or the chat would
// look free while it runs. The kernel ties this to the starting thread, so that one is kept.
func bind(cmd *exec.Cmd, chat bool) func(pid int) {
	if chat {
		runtime.LockOSThread()
		cmd.SysProcAttr = &syscall.SysProcAttr{Pdeathsig: syscall.SIGKILL}
	}
	return func(int) {}
}
