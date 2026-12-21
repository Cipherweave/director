package main

import (
	"os"
	"os/exec"
	"os/signal"
	"runtime"
	"strconv"
	"strings"
	"syscall"
	"time"

	"golang.org/x/sys/unix"
)

// A step is three processes: this one (it waited, now it measures), a keeper, and the command.
// This one killed: the keeper ends the command and all it started, then goes. The keeper killed:
// this one does it. Both hold the lock of the step's file, so the turn ends when all of it is gone.

func tryLock(f *os.File) bool {
	for {
		err := unix.Flock(int(f.Fd()), unix.LOCK_EX|unix.LOCK_NB)
		if err != unix.EINTR {
			return err == nil
		}
	}
}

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

// catch hears the signals that would end this program, except those it was started to ignore (nohup).
func catch() chan os.Signal {
	heard := make(chan os.Signal, 8)
	for _, s := range []os.Signal{syscall.SIGTERM, syscall.SIGHUP, syscall.SIGINT, syscall.SIGQUIT} {
		if !signal.Ignored(s) {
			signal.Notify(heard, s)
		}
	}
	return heard
}

// endAll ends everything below this process. Orphans arrive here, so it goes on until none is left.
func endAll(reap bool) {
	for end := time.Now().Add(5 * time.Second); time.Now().Before(end); time.Sleep(5 * time.Millisecond) {
		rest := children(os.Getpid())
		if len(rest) == 0 {
			return
		}
		for _, pid := range rest {
			unix.Kill(pid, unix.SIGKILL)
			if reap {
				unix.Wait4(pid, nil, unix.WNOHANG, nil)
			}
		}
	}
}

func runStep(path string, args []string, q *queue) int {
	// The keeper is told when the thread that started it ends, so that one is kept.
	runtime.LockOSThread()
	unix.Prctl(unix.PR_SET_CHILD_SUBREAPER, 1, 0, 0, 0)
	terminal := false
	if tty, err := os.OpenFile("/dev/tty", os.O_RDWR, 0); err == nil {
		terminal = true
		tty.Close()
	}
	cmd := exec.Command("/proc/self/exe", append([]string{"--heavy-run", path}, args...)...)
	cmd.Args[0] = os.Args[0]
	cmd.Stdin, cmd.Stdout, cmd.Stderr = os.Stdin, os.Stdout, os.Stderr
	if q != nil {
		cmd.ExtraFiles = []*os.File{q.file}
	}
	// In a terminal the command stays in this group, so typing and Ctrl C reach it. Elsewhere it gets
	// its own group: a signal to ours arrives once, through this program, and not twice.
	cmd.SysProcAttr = &syscall.SysProcAttr{Pdeathsig: syscall.SIGUSR1, Setpgid: !terminal}
	heard := catch()
	if err := cmd.Start(); err != nil {
		diagnostic("start", err)
		return 126
	}
	keeper := cmd.Process.Pid
	ended := make(chan struct{})
	go func() {
		for {
			select {
			case <-ended:
				return
			case s := <-heard:
				if !terminal {
					unix.Kill(-keeper, s.(syscall.Signal))
				} else if s != syscall.SIGINT && s != syscall.SIGQUIT {
					for _, pid := range children(keeper) {
						unix.Kill(pid, s.(syscall.Signal))
					}
				}
			}
		}
	}()
	measured := make(chan struct{})
	if q != nil {
		go func() {
			defer close(measured)
			var prev map[int]sample
			q.follow(ended, func() (memory uint64, cores float64) {
				var rows []point
				rows, prev = below(keeper, prev, nil)
				for _, r := range rows {
					memory += r.Memory
					cores += r.CPU / 100
				}
				return
			})
		}()
	} else {
		close(measured)
	}
	cmd.Wait()
	close(ended)
	<-measured
	if q != nil {
		var u unix.Rusage
		if unix.Getrusage(unix.RUSAGE_CHILDREN, &u) == nil {
			q.used = float64(u.Utime.Nano()+u.Stime.Nano()) / 1e9
			// The system's own number for the largest process: a step can end between two looks.
			q.me.High = max(q.me.High, uint64(u.Maxrss)*1024)
		}
	}
	status := cmd.ProcessState.Sys().(syscall.WaitStatus)
	if status.Signaled() {
		endAll(true)
		return 128 + int(status.Signal())
	}
	return status.ExitStatus()
}

// keep runs the command at low priority and gives back its exit code, 128 + n after signal n.
func keep(path string, args []string) int {
	runtime.LockOSThread()
	orphaned := make(chan os.Signal, 1)
	signal.Notify(orphaned, syscall.SIGUSR1)
	catch() // Heard and left alone: the command gets them too and decides.
	unix.Prctl(unix.PR_SET_CHILD_SUBREAPER, 1, 0, 0, 0)
	unix.CloseOnExec(3)
	// Both belong to this thread, and the command gets them from it.
	if n, err := unix.Getpriority(unix.PRIO_PROCESS, 0); err == nil && 20-n < 10 {
		unix.Setpriority(unix.PRIO_PROCESS, 0, 10)
		unix.Syscall(unix.SYS_IOPRIO_SET, 1, 0, 2<<13|7)
	}
	cmd := exec.Command(path)
	cmd.Args = args
	cmd.Stdin, cmd.Stdout, cmd.Stderr = os.Stdin, os.Stdout, os.Stderr
	cmd.SysProcAttr = &syscall.SysProcAttr{Pdeathsig: syscall.SIGKILL}
	if err := cmd.Start(); err != nil {
		diagnostic("start", err)
		return 126
	}
	code := make(chan int, 1)
	go func() {
		for {
			var status unix.WaitStatus
			pid, err := unix.Wait4(-1, &status, 0, nil)
			if err == unix.EINTR {
				continue
			}
			if err != nil {
				return
			}
			if pid == cmd.Process.Pid {
				if status.Signaled() {
					code <- 128 + int(status.Signal())
				} else {
					code <- status.ExitStatus()
				}
			}
		}
	}()
	select {
	case <-orphaned:
		endAll(false)
		return 137
	case n := <-code:
		return n
	}
}
