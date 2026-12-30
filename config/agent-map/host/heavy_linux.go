package main

import (
	"bufio"
	"fmt"
	"io"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"runtime"
	"sync"
	"syscall"
	"time"

	"golang.org/x/sys/unix"
)

// Linux tells the largest process of a step in kilobytes.
const rssUnit = 1024

func self() string { return "/proc/self/exe" }

func measureRoom() room {
	m := numbers("/proc/meminfo", "MemAvailable", "MemTotal", "MemFree")
	r := room{free: m["MemAvailable"], total: m["MemTotal"]}
	if inWindows() {
		r.unused = m["MemFree"]
		r.held = r.free - min(r.free, r.unused)
		r.windows = hearWindows()
	}
	return r
}

// The line to Windows: one program there tells its free memory (tellRoom) from the first step of this user
// until the last one is gone. One step has it open and holds windows.line, where it writes each number for
// all. When that step ends, however it ends, the input of the program closes, which ends it, and the next
// step opens a new one.
var openLine sync.Once

// keepLine opens the line whenever nobody else has it. After a try that did not last it rests longer and
// longer, and lets the others try.
func keepLine(name string) {
	for pause := time.Second; ; {
		rest := time.Second
		if f, err := os.OpenFile(name, os.O_RDWR|os.O_CREATE, 0o600); err == nil {
			info, err := f.Stat()
			if tryLock(f) {
				start := time.Now()
				os.Chtimes(name, start, start)
				listen(f)
				if rest = pause; time.Since(start) > opens {
					rest = time.Second
				}
				pause = min(2*rest, opens)
			} else if err == nil && (&said{at: info.ModTime()}).age() > opens+mute {
				// The step that has it open was stopped (Ctrl Z): a new file, with the last number, is
				// free for the others. listen sees that and gives up the old one.
				b, _ := os.ReadFile(name)
				if os.WriteFile(name+".new", b, 0o600) == nil {
					os.Rename(name+".new", name)
				}
			}
			f.Close()
		}
		time.Sleep(rest)
	}
}

// hearWindows gives the last number, and sees to it that somebody has the line open. One from before this
// step began is not of its time.
func hearWindows() *said {
	w := &said{}
	dir, err := queueFolder()
	if err != nil {
		return w
	}
	name := filepath.Join(dir, "windows.line")
	openLine.Do(func() { go keepLine(name) })
	var at int64
	b, _ := os.ReadFile(name)
	if n, _ := fmt.Sscan(string(b), &w.free, &w.unused, &at); n != 3 || time.Unix(0, at).Before(began) {
		return &said{}
	}
	w.at = time.Unix(0, at)
	return w
}

// listen writes down what the helper for Windows says, until it ends, says nothing for ten seconds or
// another step has taken the line over. The helper lies next to this program, but a copy beside the queue is
// started, from there: Windows does not let the app be updated, moved or removed while one of its
// programs is open. When the app is just being replaced, the copy of last time does.
func listen(to *os.File) {
	exe, _ := os.Executable()
	path := filepath.Join(filepath.Dir(exe), "../director.exe")
	if own := os.Getenv("DIRECTOR_HEAVY_WINDOWS"); own != "" {
		path = own
	}
	dir := filepath.Dir(to.Name())
	own := filepath.Join(dir, "windows.exe")
	if b, err := os.ReadFile(path); err == nil && os.WriteFile(own+".new", b, 0o700) == nil {
		os.Rename(own+".new", own)
	}
	cmd := exec.Command(own, "--heavy-room")
	cmd.Dir = dir
	in, _ := cmd.StdinPipe()
	out, err := cmd.StdoutPipe()
	if err != nil || cmd.Start() != nil {
		return
	}
	defer cmd.Wait()
	defer out.Close()
	defer in.Close()
	dead := time.AfterFunc(opens, func() { cmd.Process.Kill() })
	defer dead.Stop()
	for line := bufio.NewScanner(out); line.Scan(); dead.Reset(2 * mute) {
		mine, _ := to.Stat()
		if now, err := os.Stat(to.Name()); err != nil || !os.SameFile(mine, now) {
			return
		}
		var free uint64
		if n, _ := fmt.Sscan(line.Text(), &free); n == 1 {
			// Always as long as the one before, so nobody reads half of each.
			fmt.Fprintf(io.NewOffsetWriter(to, 0), "%20d %20d %20d\n", free, numbers("/proc/meminfo", "MemFree")["MemFree"], time.Now().UnixNano())
		}
	}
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

// Linux gives every orphan to us, also one nobody saw before.
func holdStill() {}
