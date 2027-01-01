package main

import (
	"golang.org/x/sys/windows"
	"os"
	"os/exec"
	"os/signal"
)

func lowerPriority() {
	_ = windows.SetPriorityClass(windows.CurrentProcess(), windows.BELOW_NORMAL_PRIORITY_CLASS)
}
func signalCode(*os.ProcessState) int { return 1 }

func heavySignals() (<-chan struct{}, func()) {
	sig := make(chan os.Signal, 1)
	signal.Notify(sig, os.Interrupt)
	return stepSignal(sig)
}

func prepareBuild(*exec.Cmd) func(int) { return func(int) {} }
