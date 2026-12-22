//go:build !windows

package main

import (
	"io"
	"os"
	"os/exec"
	"os/signal"
	"strconv"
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

func runStep(path string, args []string, q *queue, limit uint64) int {
	adopt()
	terminal := false
	if tty, err := os.OpenFile("/dev/tty", os.O_RDWR, 0); err == nil {
		terminal = true
		tty.Close()
	}
	cmd := exec.Command(self(), append([]string{"--heavy-run", strconv.FormatUint(limit, 10), path}, args...)...)
	cmd.Args[0] = os.Args[0]
	cmd.Stdin, cmd.Stdout, cmd.Stderr = os.Stdin, os.Stdout, os.Stderr
	// On this pipe the keeper says that the step went over its limit.
	word, tell, err := os.Pipe()
	if err != nil {
		diagnostic("pipe", err)
		return 126
	}
	defer word.Close()
	cmd.ExtraFiles = []*os.File{tell}
	if q != nil {
		cmd.ExtraFiles = append(cmd.ExtraFiles, q.file)
	}
	// In a terminal the command stays in this group, so typing and Ctrl C reach it. Elsewhere it gets
	// its own group: a signal to ours arrives once, through this program, and not twice.
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: !terminal}
	begun := bindKeeper(cmd)
	heard := catch()
	err = cmd.Start()
	tell.Close()
	if err != nil {
		diagnostic("start", err)
		return 126
	}
	keeper := cmd.Process.Pid
	begun(keeper)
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
	over := false
	if q != nil || limit > 0 {
		go func() {
			defer close(measured)
			var prev map[int]sample
			q.follow(ended, limit, func() (memory, swapped uint64, cores float64) {
				var rows []point
				rows, prev = below(keeper, prev, nil)
				for _, r := range rows {
					memory += r.Memory
					swapped += r.Swapped
					cores += r.CPU / 100
				}
				return
			}, func() {
				// The keeper ends all of it, as when this program is gone.
				over = true
				stopKeeper(keeper)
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
			q.me.High = max(q.me.High, uint64(u.Maxrss)*rssUnit)
		}
	}
	status := cmd.ProcessState.Sys().(syscall.WaitStatus)
	if status.Signaled() {
		endAll(true)
	}
	if said, _ := io.ReadAll(word); over || len(said) > 0 {
		return q.stopped(limit)
	}
	if status.Signaled() {
		return 128 + int(status.Signal())
	}
	return status.ExitStatus()
}

// keep runs the command at low priority and gives back its exit code, 128 + n after signal n.
func keep(limit uint64, path string, args []string) int {
	orphaned := ownerGone()
	catch() // Heard and left alone: the command gets them too and decides.
	adopt()
	unix.CloseOnExec(3)
	unix.CloseOnExec(4)
	scope := ""
	if limit > 0 {
		scope = ownScope(limit)
	}
	bePolite()
	cmd := exec.Command(path)
	cmd.Args = args
	cmd.Stdin, cmd.Stdout, cmd.Stderr = os.Stdin, os.Stdout, os.Stderr
	bindStep(cmd)
	undo := firstToGo()
	err := cmd.Start()
	undo()
	if err != nil {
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
	n := 0
	select {
	case <-orphaned:
		endAll(false)
		return 137
	case <-pastLimit(scope):
	case n = <-code:
	}
	// The kernel ends one process. The rest cannot do its work without that, so it goes too.
	if overLimit(scope) {
		endAll(false)
		unix.Write(3, []byte("over"))
		return 137
	}
	return n
}
