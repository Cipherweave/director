package main

import (
	"bufio"
	"io"
	"os/exec"
	"strconv"
	"strings"
	"testing"
	"time"

	"golang.org/x/sys/unix"
)

// Seen on GitHub on 30 December 2026: a program that began in a session of its own just before its
// parent was killed ran on. Here the last look is always from before it began.
func TestKilledWithAProgramNobodyHasSeenYet(t *testing.T) {
	cmd := exec.Command("bash", "-c", `read go; `+ownSession+` sleep 304 > /dev/null 2>&1 & echo $!; wait`)
	in, _ := cmd.StdinPipe()
	out, _ := cmd.StdoutPipe()
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	kin.Lock()
	kin.look(true)
	kin.Unlock()
	// From here on the test itself must not look at the processes.
	io.WriteString(in, "go\n")
	line, _ := bufio.NewReader(out).ReadString('\n')
	pid, _ := strconv.Atoi(strings.TrimSpace(line))
	if pid == 0 {
		t.Fatalf("no program began: %q", line)
	}
	defer unix.Kill(pid, unix.SIGKILL)
	for end := time.Now().Add(40 * time.Second); ; time.Sleep(time.Millisecond) {
		if own, _ := unix.Getsid(pid); own == pid {
			break
		}
		if time.Now().After(end) {
			t.Fatal("it got no session of its own")
		}
	}
	kin.Lock()
	_, seen := kin.known[pid]
	kin.at = time.Now()
	kin.Unlock()
	if seen {
		t.Fatal("it was seen: this proves nothing")
	}
	endAll(true)
	cmd.Wait()
	if !gone(pid) {
		t.Error("still runs:", pid)
	}
}
