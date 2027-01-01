//go:build !windows

package main

import (
	"os/signal"
	"syscall"
)

func ignoreKeeperPipe() { signal.Ignore(syscall.SIGPIPE) }
