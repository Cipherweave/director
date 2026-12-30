package main

import (
	"os"
	"slices"
	"strings"
	"sync"
	"time"

	"golang.org/x/sys/unix"
)

// macOS gives an orphan to launchd, never to the program that started its parent. Linux gives it to
// us (adopt in host_linux.go), and everything that counts, lists or ends a session's programs builds
// on that. So children answers here as Linux would: an orphan of ours is a child of this process.
//
// An orphan is ours when it was seen below us before its parent ended, when it is still in the
// session or group we started, or when it carries this session's own token in its environment.

type proc struct {
	parent, group int
	// Microseconds since 1970: tells a reused process number from the same process.
	born uint64
}

type family struct {
	sync.Mutex
	at               time.Time
	rows             map[int]proc
	under            map[int][]int
	known, strangers map[int]uint64
	sessions, groups map[int]bool
	token            string
	// Our own guard is no part of the session.
	guard int
}

var kin = family{known: map[int]uint64{}, strangers: map[int]uint64{}, sessions: map[int]bool{}, groups: map[int]bool{}}

const (
	zombie = 5
	// One look at all processes serves everybody who asks within this time.
	lookAge = 15 * time.Millisecond
)

func processes() (map[int]proc, error) {
	list, err := unix.SysctlKinfoProcSlice("kern.proc.all")
	if err != nil {
		return nil, err
	}
	rows := make(map[int]proc, len(list))
	for _, k := range list {
		if k.Proc.P_stat != zombie && k.Proc.P_pid > 0 {
			start := k.Proc.P_starttime
			rows[int(k.Proc.P_pid)] = proc{int(k.Eproc.Ppid), int(k.Eproc.Pgid), uint64(start.Sec)*1e6 + uint64(start.Usec)}
		}
	}
	return rows, nil
}

// look reads the process table again when the last reading is old. The lock is held.
func (f *family) look(now bool) {
	if !now && time.Since(f.at) < lookAge {
		return
	}
	rows, err := processes()
	if err == nil {
		f.at = time.Now()
		f.settle(rows, os.Getpid())
	}
}

// settle finds which processes of a table are below me, orphans of ours included.
func (f *family) settle(rows map[int]proc, me int) {
	f.rows, f.under = rows, map[int][]int{}
	for pid, row := range rows {
		if pid != f.guard {
			f.under[row.parent] = append(f.under[row.parent], pid)
		}
	}
	found := map[int]uint64{}
	var mark func(pid int)
	mark = func(pid int) {
		if _, again := found[pid]; !again {
			found[pid] = rows[pid].born
			for _, c := range f.under[pid] {
				mark(c)
			}
		}
	}
	for _, c := range f.under[me] {
		mark(c)
	}
	for pid, row := range rows {
		if _, already := found[pid]; already || pid == f.guard || pid == me {
			continue
		}
		// While a parent ends, its children still name it for a moment, though it is in no table.
		_, parent := rows[row.parent]
		if (row.parent == 1 || !parent) && f.ours(pid, row, rows[me].born) {
			f.under[me] = append(f.under[me], pid)
			mark(pid)
		}
	}
	f.known = found
	for pid, born := range f.strangers {
		if rows[pid].born != born {
			delete(f.strangers, pid)
		}
	}
	for _, list := range f.under {
		slices.Sort(list)
	}
}

func (f *family) ours(pid int, row proc, since uint64) bool {
	if born, seen := f.known[pid]; seen && born == row.born {
		return true
	}
	if row.born < since || f.strangers[pid] == row.born {
		return false
	}
	session, _ := unix.Getsid(pid)
	if f.sessions[session] || f.groups[row.group] {
		return true
	}
	if f.token != "" {
		_, env := startedWith(pid)
		if slices.Contains(env, "DIRECTOR_CALLER="+f.token) {
			return true
		}
	}
	f.strangers[pid] = row.born
	return false
}

func children(pid int) []int {
	kin.Lock()
	defer kin.Unlock()
	kin.look(false)
	return slices.Clone(kin.under[pid])
}

func birth(pid int) (uint64, bool) {
	kin.Lock()
	defer kin.Unlock()
	kin.look(false)
	if _, ok := kin.rows[pid]; !ok {
		// Perhaps younger than the last look.
		kin.look(true)
	}
	row, ok := kin.rows[pid]
	return row.born, ok
}

func born(pid int) (start uint64, state string) {
	start, ok := birth(pid)
	if !ok {
		return 0, ""
	}
	return start, "R"
}

// attend keeps looking, so that a program is known as ours before its parent ends.
func attend() {
	go func() {
		for wait := 10 * time.Millisecond; ; wait = min(2*wait, 200*time.Millisecond) {
			children(os.Getpid())
			time.Sleep(wait)
		}
	}()
}

// startedWith is what a process was started with: its arguments and its environment.
func startedWith(pid int) (args, env []string) {
	b, err := unix.SysctlRaw("kern.procargs2", pid)
	if err != nil || len(b) < 5 {
		return nil, nil
	}
	return splitArguments(b)
}

func arguments(pid int) []string { args, _ := startedWith(pid); return args }

func commandLine(pid int) string { return words(arguments(pid)) }

func lastLine(pid int) string {
	if path := outputFile(pid); strings.HasPrefix(path, "/") {
		return lastWords(path)
	}
	return ""
}

// commands counts the program's own children, as this system gives no open files to tell its
// tool servers from its commands.
func commands(program int) int {
	return len(children(program))
}

// holdStill stops all below us before any of it is killed. An orphan is ours only when it was seen
// before its parent ended, and what started since the last look, in a session of its own, was not.
// A stopped program starts nothing more, so the last look finds nobody new and has them all.
func holdStill() {
	kin.Lock()
	defer kin.Unlock()
	held := map[int]uint64{}
	for end := time.Now().Add(time.Second); time.Now().Before(end); {
		kin.look(true)
		again := false
		for pid, born := range kin.known {
			if held[pid] != born {
				held[pid], again = born, true
				unix.Kill(pid, unix.SIGSTOP)
			}
		}
		if !again {
			return
		}
	}
	// The end goes on as it did before: whoever began in this last moment may be missed.
	diagnostic("still starting programs", unix.ETIMEDOUT)
}
