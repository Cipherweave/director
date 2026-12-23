//go:build !windows

package main

import (
	"crypto/sha256"
	"fmt"
	"os"
	"strings"
	"syscall"
	"testing"
)

func mark(word string) string { return fmt.Sprintf("%x", sha256.Sum256([]byte(word)))[:24] }

// owned gives the owner and the state of every step in the list the app gets.
func owned(b bench) string {
	rows := []string{}
	for _, r := range (&queue{dir: b.dir}).steps(false) {
		rows = append(rows, fmt.Sprint(r.Owner, r.Began > 0))
	}
	return strings.Join(rows, " ")
}

// The shell that waits for a step is ended. The step goes on, and the list still says whose it is.
func TestAStepWithAClosedWaiterKeepsItsOwner(t *testing.T) {
	b := newBench(t)
	cmd := b.helper("orchestration", "heavy", "--", "bash", "-c", "echo $PPID >> $LOG; while [ -e $LOG ]; do sleep 0.05; done")
	// A shell in between, as a program's own tool starts one.
	args := cmd.Args
	args[0], _ = os.Executable()
	cmd.Path, cmd.Args = "/bin/bash", append([]string{"bash", "-c", `"$@" & wait`, "bash"}, args...)
	cmd.Env = append(cmd.Env, "DIRECTOR_CALLER=water")
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	b.until("it runs", b.logged("\n"))
	syscall.Kill(cmd.Process.Pid, syscall.SIGKILL)
	cmd.Wait()
	if got := owned(b); got != mark("water")+"true" {
		t.Error("after the waiter ended:", got)
	}
	if raw := fmt.Sprintf("%+v", (&queue{dir: b.dir}).steps(false)); strings.Contains(raw, "DIRECTOR_CALLER") || strings.Contains(raw, "Owner:water") {
		t.Error("the word itself was written down:", raw)
	}
	os.Remove(b.log)
	b.until("the list is empty", func() bool { return owned(b) == "" })
}
