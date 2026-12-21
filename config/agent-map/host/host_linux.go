package main

import (
	"encoding/json"
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"os/signal"
	"runtime"
	"strings"
	"syscall"
	"time"

	"github.com/creack/pty"
	"golang.org/x/sys/unix"
)

// execHost starts the Windows helper in this process's place. A test counts it instead.
var execHost = syscall.Exec

func connect(socket string) (io.ReadWriteCloser, error) {
	if os.Getenv("DIRECTOR_RELAY") != "" {
		c, err := dialRelay()
		if err == nil {
			return c, nil
		}
		relayFallback("call", err)
	}
	if host := os.Getenv("DIRECTOR_WINDOWS"); host != "" {
		// Each start of a Windows program is checked by the antivirus: only when no relay answered.
		return nil, execHost(host, append([]string{host}, os.Args[1:]...), os.Environ())
	}
	return net.Dial("unix", socket)
}

// Only direct, unreaped children can be signalled. Orphans become ours through subreaping.
var untold int

func reap(pid int) (live, exited bool) {
	for {
		var status unix.WaitStatus
		n, err := unix.Wait4(-1, &status, unix.WNOHANG, nil)
		if err == unix.EINTR {
			continue
		}
		if n <= 0 {
			return n == 0, exited
		}
		if n == untold {
			untold = 0
			if status.Signaled() {
				endedSignal(strings.TrimPrefix(unix.SignalName(status.Signal()), "SIG"))
			} else {
				endedCode(status.ExitStatus())
			}
		}
		if n == pid {
			if status.Exited() {
				diagnostic("program exit", syscall.Errno(status.ExitStatus()))
			}
			exited = true
		}
	}
}

func stop() bool {
	start := time.Now()
	for {
		live, _ := reap(0)
		if !live {
			return true
		}
		if time.Since(start) > 3*time.Second {
			return false
		}
		sig := syscall.SIGTERM
		if time.Since(start) > time.Second {
			sig = syscall.SIGKILL
		}
		for _, n := range children(os.Getpid()) {
			syscall.Kill(n, sig)
		}
		time.Sleep(25 * time.Millisecond)
	}
}

// claim takes this chat's byte of the lock file for as long as this helper lives: the kernel lets
// go of it at the end, however that comes. False only when another program has the chat.
func claim(path string, at int64, signals <-chan os.Signal) bool {
	file, err := os.OpenFile(path, os.O_RDWR|os.O_CREATE, 0o600)
	if err != nil {
		fmt.Fprintln(os.Stderr, "The chat could not be locked:", err)
		return true
	}
	// Not closed and not inherited: the lock ends with this process, never with a child of it.
	for limit := time.Now().Add(refuseAfter); ; {
		err = unix.FcntlFlock(file.Fd(), unix.F_OFD_SETLK, &unix.Flock_t{Type: unix.F_WRLCK, Whence: io.SeekStart, Start: at, Len: 1})
		if err == nil {
			lock, lockAt = file, at
			return true
		}
		if err != unix.EAGAIN && err != unix.EACCES && err != unix.EINTR {
			fmt.Fprintln(os.Stderr, "The chat could not be locked:", err)
			return true
		}
		if time.Now().After(limit) {
			return false
		}
		select {
		case <-signals:
			os.Exit(1)
		case <-time.After(100 * time.Millisecond):
		}
	}
}

// Kept here so that the file is never collected, which would close it.
var lock *os.File
var lockAt int64

// moveLock follows the program into another conversation, so that one cannot be opened twice either.
func moveLock(at int64) {
	if lock == nil || at == lockAt {
		return
	}
	set := func(kind int16, at int64) error {
		return unix.FcntlFlock(lock.Fd(), unix.F_OFD_SETLK, &unix.Flock_t{Type: kind, Whence: io.SeekStart, Start: at, Len: 1})
	}
	if set(unix.F_WRLCK, at) == nil {
		set(unix.F_UNLCK, lockAt)
		lockAt = at
	}
}

func run(mode string, args []string) bool {
	signals := make(chan os.Signal, 1)
	signal.Notify(signals, syscall.SIGTERM, syscall.SIGHUP, syscall.SIGINT)
	if unix.Prctl(unix.PR_SET_CHILD_SUBREAPER, 1, 0, 0, 0) != nil {
		return false
	}
	guestSession := args[0] == "guest"
	if guestSession {
		if !guest(&args) {
			return false
		}
	}
	if mode == "interactive" {
		args = alone(args)
	}
	if mode == "interactive" && guestSession {
		// Hooks reach the app through this owner, not through a new Windows program each.
		if r := openRelay(); r != nil {
			defer r.end()
		}
	}
	cmd := exec.Command(args[0], args[1:]...)
	if chatting(mode) {
		if path, at := chatLock(args); path != "" && !claim(path, at, signals) {
			fmt.Fprintln(os.Stderr, refused)
			os.Exit(refusedExit)
		}
		// The program must not outlive its owner, or the chat would look free while it runs.
		// The kernel ties this to the starting thread, so that one is kept.
		runtime.LockOSThread()
		cmd.SysProcAttr = &syscall.SysProcAttr{Pdeathsig: syscall.SIGKILL}
	}
	var input, output *os.File
	if mode == "pty" || (mode == "shell" || mode == "interactive") {
		cols, rows := initialSize(mode)
		terminal, err := pty.StartWithSize(cmd, &pty.Winsize{Rows: rows, Cols: cols})
		if err != nil {
			return false
		}
		input, output = terminal, terminal
	} else {
		r, w, e := os.Pipe()
		if e != nil {
			return false
		}
		input = w
		output, w, e = os.Pipe()
		if e != nil {
			return false
		}
		cmd.Stdin, cmd.Stdout = r, w
		if mode == "auth" {
			cmd.Stderr = w
		}
		if cmd.Start() != nil {
			return false
		}
		r.Close()
		w.Close()
	}
	pid := cmd.Process.Pid
	if chatting(mode) {
		untold = pid
		start, _ := born(pid)
		started(pid, start)
	}
	if mode == "list" {
		// Only against one left behind: the app has its own patience, two minutes at most.
		time.AfterFunc(130*time.Second, func() { signals <- syscall.SIGTERM })
	}
	go io.Copy(os.Stdout, output)
	done := forward(input, mode, func(rows, cols uint16) error { return pty.Setsize(input, &pty.Winsize{Rows: rows, Cols: cols}) })
	timer := time.NewTicker(400 * time.Millisecond)
	last := ""
	seen, lines, ticks := map[int]uint64{}, map[int]string{}, 0
	var tell teller
	for {
		select {
		case <-signals:
			return stop()
		case <-done:
			return stop()
		case <-timer.C:
			live, exit := reap(pid)
			if exit || !live {
				stop()
				return false
			}
			if chatting(mode) {
				n := len(children(os.Getpid())) - 1 + len(children(pid))
				var jobs []job
				ticks++
				// Output files are read every two seconds; the list itself every check.
				jobs, seen = scan(pid, seen, lines, ticks%5 == 0)
				list := map[string]any{"tasks": n, "jobs": jobs}
				b, _ := json.Marshal(list)
				// Memory and processor every two seconds, also when nothing else changed: the app
				// forgets a reading after a while.
				if ticks%5 == 1 {
					tell.look()
				} else if string(b) == last {
					continue
				}
				last = string(b)
				for k, v := range tell.last {
					list[k] = v
				}
				if b, err := json.Marshal(list); err == nil {
					errLine(b)
				}
			}
		}
	}
}

func quiet(*exec.Cmd) {}
