//go:build !windows

package main

import (
	"bufio"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

// endLines are the lines a chat host says from the start to its own end, each with its time.
type endLine struct {
	text string
	at   time.Time
}

func chatLines(t *testing.T, chat *exec.Cmd) []endLine {
	t.Helper()
	if _, err := chat.StdinPipe(); err != nil {
		t.Fatal(err)
	}
	stderr, _ := chat.StderrPipe()
	if err := chat.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() { _ = chat.Process.Kill(); _ = chat.Wait() }()
	var all []endLine
	done := make(chan struct{})
	go func() {
		defer close(done)
		for scan := bufio.NewScanner(stderr); scan.Scan(); {
			all = append(all, endLine{scan.Text(), time.Now()})
		}
	}()
	select {
	case <-done:
	case <-time.After(15 * time.Second):
		t.Fatal("the chat host stayed")
	}
	return all
}

// The app reads the reason of an end from this line: without it a lost connection looks like a
// program that went without a word.
func TestChatTellsHowItsProgramEnded(t *testing.T) {
	b := newBench(t)
	mark := filepath.Join(b.dir, "ended")
	// What it leaves behind does not listen to a polite request.
	lines := chatLines(t, b.helper("--host", "session", "sh", "-c", `(trap "" TERM; sleep 20 & wait; sleep 20) >/dev/null 2>&1 & sleep 0.5; touch "$0"; exit 7`, mark))
	info, err := os.Stat(mark)
	if err != nil {
		t.Fatal(err)
	}
	found := map[string]int{}
	for _, line := range lines {
		for _, want := range []string{`{"ended":{"code":7}}`, "helper: program exit (7)"} {
			if line.text == want {
				found[want]++
				if late := line.at.Sub(info.ModTime()); late > time.Second {
					t.Errorf("%s came %s after the end", want, late)
				}
			}
		}
	}
	if len(found) != 2 || found[`{"ended":{"code":7}}`] != 1 || found["helper: program exit (7)"] != 1 {
		t.Errorf("told %v in %v", found, lines)
	}
}

func TestHeavyKeepsTheCodeOfASignal(t *testing.T) {
	b := newBench(t)
	err := b.helper("orchestration", "heavy", "--", "sh", "-c", "kill -SEGV $$").Run()
	if exit, ok := err.(*exec.ExitError); !ok || exit.ExitCode() != 139 {
		t.Fatalf("a program ended by signal 11 gives %v", err)
	}
}

// The learned sizes only help the estimate: they never keep a chat from starting.
func TestChatStartsInAVeryLongFolder(t *testing.T) {
	b := newBench(t)
	dir := filepath.Join(b.dir, strings.Repeat("a", 120), strings.Repeat("b", 120), strings.Repeat("c", 60))
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	chat := b.helper("--host", "session", "sh", "-c", "exit 5")
	chat.Dir = dir
	var all []string
	for _, line := range chatLines(t, chat) {
		all = append(all, line.text)
	}
	if !strings.Contains(strings.Join(all, "\n"), `{"code":5}`) {
		t.Fatalf("not started: %v", all)
	}
}

func TestShortTakesAnEmptyArgument(t *testing.T) {
	if name := short([]string{"/bin/claude", ""}); name != "claude" {
		t.Fatalf("%q", name)
	}
}

func TestHeavyLeavesTheComputerUsable(t *testing.T) {
	if runtime.GOOS != "linux" {
		t.Skip("ionice is a Linux program")
	}
	b := newBench(t)
	want := "10\nbest-effort: prio 7"
	if own, err := exec.Command("nice").Output(); err != nil || strings.TrimSpace(string(own)) != "0" {
		t.Skip("these tests run with a lowered priority already, and a build keeps a lower one")
	}
	out, err := b.helper("orchestration", "heavy", "--", "sh", "-c", "nice; ionice").CombinedOutput()
	if err != nil || strings.TrimSpace(string(out)) != want {
		t.Fatalf("a build runs with %q: %v", out, err)
	}
}
