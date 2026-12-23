package main

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"runtime"
	"syscall"
	"time"

	"golang.org/x/sys/unix"
)

// Linux tells the largest process of a step in kilobytes.
const rssUnit = 1024

func self() string { return "/proc/self/exe" }

func readRoom() room {
	m := numbers("/proc/meminfo", "MemAvailable", "MemTotal", "MemFree")
	r := room{free: m["MemAvailable"], total: m["MemTotal"]}
	if inWindows() {
		r.held, r.windows = r.free-min(r.free, m["MemFree"]), windowsFree
	}
	return r
}

var windowsAsked time.Time
var windowsSaid uint64

// windowsFree asks the helper for Windows that lies next to this program, every ten seconds at most.
// 0: no answer.
func windowsFree() uint64 {
	if time.Since(windowsAsked) < 10*time.Second {
		return windowsSaid
	}
	exe, _ := os.Executable()
	path := filepath.Join(filepath.Dir(exe), "../director.exe")
	if own := os.Getenv("DIRECTOR_HEAVY_WINDOWS"); own != "" {
		path = own
	}
	ctx, stop := context.WithTimeout(context.Background(), 2*time.Second)
	defer stop()
	out, _ := exec.CommandContext(ctx, path, "--heavy-room").Output()
	windowsAsked, windowsSaid = time.Now(), 0
	fmt.Sscan(string(out), &windowsSaid)
	return windowsSaid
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
