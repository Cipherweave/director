package main

import (
	"bufio"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"
)

// This test program is no step: only the ones it starts open a line.
func init() {
	if os.Getenv("HOST_TEST") != "1" {
		openLine.Do(func() {})
	}
}

// The program at the other end: a number at once and again until its input ends, and only one without input.
func TestTheRoomIsToldUntilTheInputEnds(t *testing.T) {
	cmd := exec.Command(self(), "--heavy-room")
	cmd.Env = append(os.Environ(), "HOST_TEST=1", "DIRECTOR_HEAVY_FOLDER="+t.TempDir())
	in, _ := cmd.StdinPipe()
	out, _ := cmd.StdoutPipe()
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	lines := bufio.NewScanner(out)
	for range 3 {
		if !lines.Scan() || lines.Text() == "" {
			t.Fatal("no number")
		}
	}
	in.Close()
	if err := cmd.Wait(); err != nil {
		t.Error(err)
	}
	cmd = exec.Command(self(), "--heavy-room")
	cmd.Env = append(os.Environ(), "HOST_TEST=1", "DIRECTOR_HEAVY_FOLDER="+t.TempDir())
	if said, err := cmd.Output(); err != nil || len(strings.Fields(string(said))) != 1 {
		t.Errorf("without input it says %q, %v", said, err)
	}
}

// lineBench is the real line to a made-up Windows (script), which lies in the folder of an app.
type lineBench struct {
	bench
	app string
}

func newLine(t *testing.T, script string) lineBench {
	b := newBench(t)
	if !inWindows() {
		t.Skip("NOT TESTED: no Windows around this Linux")
	}
	l := lineBench{b, filepath.Join(b.dir, "app")}
	os.Mkdir(l.app, 0o700)
	os.WriteFile(filepath.Join(l.app, "director.exe"), []byte("#!/bin/bash\necho $$ >> "+b.dir+"/pids\n"+script), 0o700)
	return l
}

func (l lineBench) start() *exec.Cmd {
	cmd := l.helper("orchestration", "heavy", "--", "sleep", "60")
	cmd.Env = append(cmd.Env, "DIRECTOR_HEAVY_WINDOWS="+filepath.Join(l.app, "director.exe"))
	if err := cmd.Start(); err != nil {
		l.Fatal(err)
	}
	l.Cleanup(func() { l.kill(cmd) })
	return cmd
}

// kill waits until its keeper is gone too.
func (l lineBench) kill(cmd *exec.Cmd) {
	cmd.Process.Signal(syscall.SIGKILL)
	cmd.Wait()
	l.until("its row is free", func() bool {
		return !slices.ContainsFunc((&queue{dir: l.dir}).steps(false), func(s step) bool { return s.PID == cmd.Process.Pid })
	})
}

func (l lineBench) programs() (ever, now int) {
	s, _ := os.ReadFile(filepath.Join(l.dir, "pids"))
	for _, pid := range strings.Fields(string(s)) {
		n, _ := strconv.Atoi(pid)
		if ever++; !gone(n) {
			now++
		}
	}
	return
}

// heard: a new number is there, after so many programs, and one of them is open.
func (l lineBench) heard(n int) func() bool {
	return func() bool {
		ever, now := l.programs()
		var free, unused, at int64
		s, _ := os.ReadFile(filepath.Join(l.dir, "windows.line"))
		fmt.Sscan(string(s), &free, &unused, &at)
		return ever == n && now == 1 && free == 99999999999 && unused > 0 && time.Since(time.Unix(0, at)) < 2*tells
	}
}

const tellsOn = "while echo 99999999999; do read -t 0.5; [ $? -gt 128 ] || exit; done\n"

// One program for all steps of this user, another one when the step that had it open is killed, and none
// when the last step is gone. The app may be removed meanwhile: nothing in its folder is open.
func TestOneLineToWindowsForAllSteps(t *testing.T) {
	l := newLine(t, tellsOn)
	first := l.start()
	l.until("the first step has the line open", l.heard(1))
	open, _ := filepath.Glob("/proc/[0-9]*/cmdline")
	for _, name := range open {
		if b, _ := os.ReadFile(name); strings.Contains(string(b), l.app) && strings.Contains(string(b), "--heavy-room") {
			t.Errorf("open in the folder of the app: %q", b)
		}
	}
	os.RemoveAll(l.app)
	second, third := l.start(), l.start()
	l.until("the others read the same", l.heard(1))
	l.kill(first)
	l.until("another one opened it again", l.heard(2))
	l.kill(second)
	l.kill(third)
	l.until("no program is left", func() bool { _, now := l.programs(); return now == 0 })
}

// A step that is stopped (Ctrl Z) while it has the line open: another one takes over. When it goes on, it
// gives up its own.
func TestAStoppedStepDoesNotKeepTheLine(t *testing.T) {
	l := newLine(t, tellsOn)
	first := l.start()
	l.until("the line is open", l.heard(1))
	l.start()
	first.Process.Signal(syscall.SIGSTOP)
	time.Sleep(time.Second)
	// As if that was long ago.
	long := time.Now().Add(-time.Minute)
	os.Chtimes(filepath.Join(l.dir, "windows.line"), long, long)
	l.until("another one opened it", func() bool {
		ever, now := l.programs()
		info, err := os.Stat(filepath.Join(l.dir, "windows.line"))
		return err == nil && ever == 2 && now == 2 && time.Since(info.ModTime()) < 2*tells
	})
	first.Process.Signal(syscall.SIGCONT)
	l.until("only one is left", l.heard(2))
}

// A program that gives one number and ends, as the one of an older app, is not started every second.
func TestALineThatEndsIsOpenedLessAndLess(t *testing.T) {
	l := newLine(t, "echo 99999999999\n")
	l.start()
	l.until("it was started twice", func() bool { ever, _ := l.programs(); return ever >= 2 })
	time.Sleep(8 * time.Second)
	if ever, _ := l.programs(); ever < 3 || ever > 4 {
		t.Errorf("started %d times in 9 s", ever)
	}
}

func TestTheFirstNumberMayTakeLong(t *testing.T) {
	l := newLine(t, "sleep 12\n"+tellsOn)
	l.start()
	l.until("the number came", l.heard(1))
}

// What an earlier step left says nothing about now.
func TestANumberFromBeforeThisStepIsNotHeard(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("DIRECTOR_HEAVY_FOLDER", dir)
	for at, want := range map[time.Time]bool{began.Add(-time.Second): false, time.Now(): true} {
		os.WriteFile(filepath.Join(dir, "windows.line"), fmt.Appendf(nil, "%d %d %d", gib/4, gib, at.UnixNano()), 0o600)
		if w := hearWindows(); (w.age() < remembered) != want {
			t.Errorf("a number of %s: heard is %v", at, !want)
		}
	}
}

// One that does not fit says once what it needs and what is free, its row says that it waits and since when,
// a small one passes it, one that is killed leaves, and it starts by itself as soon as it fits.
func TestOnlyWhatDoesNotFitWaits(t *testing.T) {
	if !inWindows() {
		t.Skip("NOT TESTED: no Windows around this system")
	}
	b := newBench(t)
	b.env = []string{"HOST_TEST_WINDOWS_FIT=1"}
	windows := func(free string) {
		os.WriteFile(filepath.Join(b.dir, "free"), []byte(free+"\n"), 0o600)
		b.until("Windows says "+free, func() bool {
			s, _ := os.ReadFile(filepath.Join(b.dir, "windows.line"))
			return strings.HasPrefix(strings.TrimSpace(string(s)), free+" ")
		})
	}
	hold := "until [ -e $LOG.end ]; do sleep 0.1; done"
	b.known(hold, run1{1 << 20})
	holds, _ := b.step(hold)
	windows("800000000")
	for _, name := range []string{"killed", "large"} {
		b.known("echo "+name+" >> $LOG", run1{gib})
	}
	killed, _ := b.step("echo killed >> $LOG")
	large, said := b.step("echo large >> $LOG")
	b.known("echo small >> $LOG", run1{1 << 20})
	small, _ := b.step("echo small >> $LOG")
	if got := code(small); got != 0 || b.read() != "small\n" {
		t.Errorf("the small one gave %d, ran: %q", got, b.read())
	}
	waiting := 0
	for _, s := range (&queue{dir: b.dir}).steps(false) {
		if s.Began == 0 && time.Since(time.Unix(0, s.Place)) < time.Minute {
			waiting++
		}
	}
	if waiting != 2 {
		t.Errorf("%d wait", waiting)
	}
	killed.Process.Kill()
	killed.Wait()
	windows("9000000000")
	if got := code(large); got != 0 || b.read() != "small\nlarge\n" {
		t.Errorf("gave %d, ran: %q", got, b.read())
	}
	if s := said.String(); !strings.HasPrefix(s, "Waiting for memory: this needs about ") || !strings.Contains(s, " Windows has 0.7 GB free.") || !strings.Contains(s, "Started after waiting ") || strings.Count(s, "\n") != 2 {
		t.Errorf("it said %q", s)
	}
	os.WriteFile(b.log+".end", nil, 0o600)
	holds.Wait()
}
