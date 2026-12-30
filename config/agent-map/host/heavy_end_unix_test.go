//go:build !windows

package main

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"
)

// How a step ends: killed, told to stop, or with something left behind.

// Whoever of the three is killed, all it started ends, also what had left its group, and its row leaves.
func TestAKilledStepLeavesNothing(t *testing.T) {
	for who, kill := range map[string]func(*exec.Cmd) error{
		"the waiting program": func(c *exec.Cmd) error { return c.Process.Kill() },
		"its keeper": func(c *exec.Cmd) error {
			for _, pid := range children(c.Process.Pid) {
				args := arguments(pid)
				if len(args) > 1 && args[1] == "--heavy-run" {
					return syscall.Kill(pid, syscall.SIGKILL)
				}
			}
			return fmt.Errorf("keeper for %d not found", c.Process.Pid)
		},
		"its group": func(c *exec.Cmd) error { return syscall.Kill(-c.Process.Pid, syscall.SIGKILL) },
	} {
		t.Run(who, func(t *testing.T) {
			b := newBench(t)
			first, _ := b.step(`trap "" TERM; ` + ownSession + ` sleep 301 & echo $! >> $LOG; sleep 302 & echo $! >> $LOG; echo ready >> $LOG; while :; do sleep 0.1; done`)
			b.until("the first runs", b.logged("ready"))
			pids := strings.Fields(b.read())[:2]
			if err := kill(first); err != nil {
				t.Fatal(err)
			}
			killed := time.Now()
			b.until("its row is gone", func() bool { return len((&queue{dir: b.dir}).steps(false)) == 0 })
			if d := time.Since(killed); d > 10*time.Second {
				t.Error("its row left only after", d)
			}
			first.Wait()
			for _, s := range pids {
				if pid, _ := strconv.Atoi(s); pid == 0 || !gone(pid) {
					t.Error("still runs:", s)
				}
			}
		})
	}
}

func TestAStopReachesTheCommandOnce(t *testing.T) {
	b := newBench(t)
	for _, whole := range []int{1, -1} {
		os.Remove(b.log)
		c, _ := b.step(`trap 'echo stop >> $LOG; sleep 0.5; exit 9' TERM; echo ready >> $LOG; while :; do sleep 0.1; done`)
		b.until("it runs", b.logged("ready"))
		syscall.Kill(whole*c.Process.Pid, syscall.SIGTERM)
		if got := code(c); got != 9 || strings.Count(b.read(), "stop") != 1 {
			t.Errorf("gave %d: %q", got, b.read())
		}
	}
}

// What a command leaves running on purpose goes on, but the turn is not its to keep.
func TestAServerLeftRunningKeepsNoTurn(t *testing.T) {
	b := newBench(t)
	first, _ := b.step(`sleep 303 > /dev/null 2>&1 & echo $! >> $LOG`)
	if got := code(first); got != 0 {
		t.Error("gave", got)
	}
	pid, _ := strconv.Atoi(strings.TrimSpace(b.read()))
	if pid == 0 || gone(pid) {
		t.Fatal("the server ended with the command")
	}
	defer syscall.Kill(pid, syscall.SIGKILL)
	files, _ := filepath.Glob(fmt.Sprintf("/proc/%d/fd/*", pid))
	for _, f := range files {
		if to, _ := os.Readlink(f); strings.HasPrefix(to, b.dir) && to != b.log {
			t.Error("it holds", to)
		}
	}
	next, said := b.step("exit 0")
	if code(next) != 0 || said.Len() > 0 {
		t.Errorf("the next had to wait: %q", said)
	}
}

func TestLeftOversOfACrashHoldNobodyUp(t *testing.T) {
	b := newBench(t)
	for i, s := range []string{`{"place":1,"pid":1,"began":1}`, `{"pla`, ""} {
		os.WriteFile(filepath.Join(b.dir, fmt.Sprintf("%020d.step", i+1)), []byte(s), 0o600)
	}
	os.WriteFile(filepath.Join(b.dir, "turn.lock"), nil, 0o600)
	os.WriteFile(filepath.Join(b.dir, "sizes.json"), []byte(`{"a":`), 0o600)
	c, said := b.step("echo ran >> $LOG")
	if code(c) != 0 || b.read() != "ran\n" || said.Len() > 0 {
		t.Errorf("%q %q", b.read(), said)
	}
	if left, _ := filepath.Glob(filepath.Join(b.dir, "*.step")); len(left) > 0 {
		t.Error("still there:", left)
	}
}
