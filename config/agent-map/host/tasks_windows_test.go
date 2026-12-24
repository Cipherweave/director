package main

import (
	"os"
	"os/exec"
	"strings"
	"testing"
)

func TestDescribeReadsNameParentAndCommandLine(t *testing.T) {
	c := exec.Command("cmd.exe", "/c", "ping -n 20 127.0.0.1 >nul & rem mcp")
	if err := c.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() { c.Process.Kill(); c.Wait() }()
	got := describe(uint32(c.Process.Pid))
	if got.parent != uint32(os.Getpid()) || !strings.EqualFold(got.image, "cmd.exe") || !strings.Contains(got.line, "rem mcp") {
		t.Fatalf("read %+v", got)
	}
}

func TestAGoodCommandIsTold(t *testing.T) {
	if !tellsExit("list", 0) || !tellsExit("list", 3) || !tellsExit("interactive", 0) || tellsExit("session", 0) {
		t.Fatal("the end of a command is not told")
	}
}
