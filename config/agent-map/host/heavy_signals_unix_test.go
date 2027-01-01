//go:build !windows

package main

import (
	"bufio"
	"director/host/keeper"
	"errors"
	"os"
	"os/exec"
	"testing"
	"time"
)

func TestKeeperBuildCtrlC(t *testing.T) {
	b := newBench(t)
	exe, _ := os.Executable()
	cmd := b.helper("orchestration", "heavy", "--", exe, "--test-child")
	out, _ := cmd.StdoutPipe()
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() { _ = cmd.Process.Kill(); _ = cmd.Wait() }()
	ready := make(chan string, 1)
	go func() { s := bufio.NewScanner(out); s.Scan(); ready <- s.Text() }()
	select {
	case line := <-ready:
		if line != "child ready" {
			t.Fatalf("read %q", line)
		}
	case <-time.After(4 * time.Second):
		t.Fatal("build did not start")
	}
	if err := cmd.Process.Signal(os.Interrupt); err != nil {
		t.Fatal(err)
	}
	err := cmd.Wait()
	var exit *exec.ExitError
	if !errors.As(err, &exit) || exit.ExitCode() != 130 {
		t.Fatalf("Ctrl+C returned %v", err)
	}
	waitHostRows(t, b.dir, func(rows []keeper.Seen) bool { return len(rows) == 0 })
}
