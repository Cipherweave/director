package main

import "golang.org/x/sys/unix"

// lowerPriority is for this thread, which prepareBuild kept for the start: the command gets both.
func lowerPriority() {
	if n, err := unix.Getpriority(unix.PRIO_PROCESS, 0); err == nil && 20-n < 10 {
		_ = unix.Setpriority(unix.PRIO_PROCESS, 0, 10)
		_, _, _ = unix.Syscall(unix.SYS_IOPRIO_SET, 1, 0, 2<<13|7)
	}
}
