package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"
)

// The shell that waits for a step is ended or not: only then the app is to tell the end.
func TestTheEndOfAStepNobodyWaitsFor(t *testing.T) {
	for _, closed := range []bool{true, false} {
		dir := t.TempDir()
		t.Setenv("DIRECTOR_HEAVY_FOLDER", dir)
		exe, _ := os.Executable()
		out, _ := os.Create(filepath.Join(dir, "out.txt"))
		shell := exec.Command("cmd.exe", "/c", exe, "orchestration", "heavy", "--", "ping.exe", "-n", "5", "127.0.0.1")
		shell.Env = append(os.Environ(), "HOST_TEST=1", "DIRECTOR_CALLER=water", "DIRECTOR_HEAVY_FOLDER="+dir)
		shell.Stdout, shell.Stderr = out, out
		if err := shell.Start(); err != nil {
			t.Fatal(err)
		}
		out.Close()
		running := func() []step { return (&queue{dir: dir}).steps(false) }
		until := func(what string, ok func() bool) {
			for end := time.Now().Add(20 * time.Second); !ok(); time.Sleep(50 * time.Millisecond) {
				if time.Now().After(end) {
					t.Fatal("never:", what)
				}
			}
		}
		until("it runs", func() bool { l := running(); return len(l) == 1 && l[0].Began > 0 })
		if closed {
			shell.Process.Kill()
			time.Sleep(200 * time.Millisecond)
			if len(running()) != 1 {
				t.Fatal("the step ended with its shell")
			}
		}
		until("it ends", func() bool { return len(running()) == 0 })
		shell.Wait()
		list := heavyEnded()
		if !closed {
			if len(list) != 0 {
				t.Errorf("told twice: %+v", list)
			}
			continue
		}
		if len(list) != 1 || !list[0].Passed || list[0].Owner != owner1("water") || filepath.Base(list[0].Log) != "out.txt" {
			t.Errorf("%+v", list)
		}
	}
}

func owner1(word string) string {
	old := os.Getenv("DIRECTOR_CALLER")
	defer os.Setenv("DIRECTOR_CALLER", old)
	os.Setenv("DIRECTOR_CALLER", word)
	return owner()
}
