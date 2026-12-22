package main

import (
	"os"
	"os/exec"
	"os/signal"
	"runtime"
	"strconv"
	"strings"
	"syscall"

	"golang.org/x/sys/unix"
)

// Linux tells the largest process of a step in kilobytes.
const rssUnit = 1024

func self() string { return "/proc/self/exe" }

func readRoom() room {
	m := numbers("/proc/meminfo", "MemAvailable", "MemTotal")
	return room{free: m["MemAvailable"], total: m["MemTotal"], cores: runtime.NumCPU()}
}

// busySeconds is the processor time the whole computer has used, waiting left out.
func busySeconds() float64 {
	b, _ := os.ReadFile("/proc/stat")
	line, _, _ := strings.Cut(string(b), "\n")
	sum := 0.0
	// user nice system idle iowait irq softirq steal
	for i, s := range strings.Fields(line) {
		if n, err := strconv.ParseFloat(s, 64); err == nil && i != 4 && i != 5 && i < 9 {
			sum += n
		}
	}
	return sum / 100
}

// bindKeeper: the keeper hears when this process ends. The kernel means the thread that started
// it, so that one is kept.
func bindKeeper(cmd *exec.Cmd) func(pid int) {
	runtime.LockOSThread()
	cmd.SysProcAttr.Pdeathsig = syscall.SIGUSR1
	return func(int) {}
}

func ownerGone() <-chan os.Signal {
	gone := make(chan os.Signal, 1)
	signal.Notify(gone, syscall.SIGUSR1)
	return gone
}

// stopKeeper tells the keeper to end the step, as the kernel does when this process ends.
func stopKeeper(pid int) { unix.Kill(pid, unix.SIGUSR1) }

// bindStep: the command never outlives its keeper.
func bindStep(cmd *exec.Cmd) {
	runtime.LockOSThread()
	cmd.SysProcAttr = &syscall.SysProcAttr{Pdeathsig: syscall.SIGKILL}
}

// bePolite lowers the priority. Both belong to this thread, and the command gets them from it.
func bePolite() {
	runtime.LockOSThread()
	if n, err := unix.Getpriority(unix.PRIO_PROCESS, 0); err == nil && 20-n < 10 {
		unix.Setpriority(unix.PRIO_PROCESS, 0, 10)
		unix.Syscall(unix.SYS_IOPRIO_SET, 1, 0, 2<<13|7)
	}
}
