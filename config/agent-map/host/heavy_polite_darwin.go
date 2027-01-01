package main

import "golang.org/x/sys/unix"

// lowerPriority is for this process: the command gets both from it.
func lowerPriority() {
	if n, err := unix.Getpriority(unix.PRIO_PROCESS, 0); err == nil && n < 10 {
		_ = unix.Setpriority(unix.PRIO_PROCESS, 0, 10)
	}
	slowDisk()
}
