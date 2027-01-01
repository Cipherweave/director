//go:build !windows

package main

import (
	"os"
	"os/exec"
	"os/signal"
	"syscall"
)

// signalCode is what a shell says of a program that a signal ended.
func signalCode(state *os.ProcessState) int {
	if state != nil {
		if wait, ok := state.Sys().(syscall.WaitStatus); ok && wait.Signaled() {
			return 128 + int(wait.Signal())
		}
	}
	return 1
}

func heavySignals() (<-chan struct{}, func()) {
	sig := make(chan os.Signal, 1)
	for _, s := range []os.Signal{os.Interrupt, syscall.SIGHUP, syscall.SIGTERM, syscall.SIGQUIT} {
		if !signal.Ignored(s) {
			signal.Notify(sig, s)
		}
	}
	return stepSignal(sig)
}

func prepareBuild(cmd *exec.Cmd) func(int) { return bind(cmd, true) }
