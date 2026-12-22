package main

import "syscall"

// Ends with the test program, also when that is killed: nothing of a test stays behind.
func endsWithUs() *syscall.SysProcAttr {
	return &syscall.SysProcAttr{Setsid: true, Pdeathsig: syscall.SIGKILL}
}

// ownSession starts a command in a session of its own.
const ownSession = "setsid"
