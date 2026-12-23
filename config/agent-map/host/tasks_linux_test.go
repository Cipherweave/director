package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"
)

func TestTasksLeaveOutToolServers(t *testing.T) {
	out, err := os.Create(filepath.Join(t.TempDir(), "out"))
	if err != nil {
		t.Fatal(err)
	}
	defer out.Close()
	start := func(shape func(*exec.Cmd)) {
		c := exec.Command("sleep", "30")
		shape(c)
		if err := c.Start(); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { c.Process.Kill(); c.Wait() })
	}
	before := commands(os.Getpid())
	// A tool server: the program talks with it over its input and output.
	start(func(c *exec.Cmd) { c.StdinPipe(); c.StdoutPipe() })
	if got := commands(os.Getpid()) - before; got != 0 {
		t.Fatalf("a tool server counts as %d tasks", got)
	}
	// Real commands, as the programs start them: output to a file, or no input.
	start(func(c *exec.Cmd) { c.Stdout = out })
	start(func(c *exec.Cmd) { c.StdinPipe(); c.Stdout = out })
	start(func(c *exec.Cmd) { c.StdoutPipe() })
	if got := commands(os.Getpid()) - before; got != 3 {
		t.Fatalf("three commands count as %d tasks", got)
	}
}

// Codex starts through a launcher that hands its own pipes on: what the real program runs counts.
func TestTasksSeeThroughALauncher(t *testing.T) {
	out := filepath.Join(t.TempDir(), "out")
	program := exec.Command("sh", "-c", `sh -c 'sleep 30 >"$0" & cat; kill $!' "$0"; true`, out)
	input, err := program.StdinPipe()
	if err != nil {
		t.Fatal(err)
	}
	program.StdoutPipe()
	if err := program.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { input.Close(); program.Wait() })
	// Until the command, the only one with a file for output, has started.
	for i := 0; i < 100 && commands(program.Process.Pid) != 1; i++ {
		time.Sleep(20 * time.Millisecond)
	}
	if got := commands(program.Process.Pid); got != 1 {
		t.Fatalf("one command under a launcher counts as %d tasks", got)
	}
}
