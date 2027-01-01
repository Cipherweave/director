package main

import (
	"bufio"
	"encoding/json"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"director/host/keeper"
)

// Seen in the installed app on 30 December 2026: a program that a chat had left running stayed as
// a dead entry after its end, each counted as a command at work, and so did the link to Windows.
func TestChatCollectsWhatEndedAndCountsWhatRuns(t *testing.T) {
	b := newBench(t)
	exe, _ := os.Executable()
	pids := filepath.Join(b.dir, "pids")
	// Four that end at once and one that goes on, all without the program that began them.
	chat := b.helper("--host", "session", "sh", "-c", `for i in 1 2 3 4; do (sleep 0.2 & echo $! >>"$0"); done; (sleep 30 >/dev/null 2>&1 & echo $! >>"$0"); read x; exit 17`, pids)
	// The Windows half is a program of another name.
	half := filepath.Join(b.dir, "half")
	if err := os.Link(exe, half); err != nil {
		data, err := os.ReadFile(exe)
		if err != nil || os.WriteFile(half, data, 0700) != nil {
			t.Fatal("copy the Windows half")
		}
	}
	chat.Env = append(chat.Env, "HOST_TEST_LINK="+half)
	in, _ := chat.StdinPipe()
	stderr, _ := chat.StderrPipe()
	if err := chat.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() { _ = chat.Process.Kill(); _ = chat.Wait() }()
	type said struct {
		Tasks *int
		Jobs  []job
	}
	lines := make(chan said, 1000)
	ended := make(chan string, 1000)
	go func() {
		scan := bufio.NewScanner(stderr)
		for scan.Scan() {
			var value said
			if json.Unmarshal(scan.Bytes(), &value) == nil && value.Tasks != nil {
				lines <- value
			}
			ended <- scan.Text()
		}
		close(ended)
	}()
	var last said
	var count int
	for until := time.After(4 * time.Second); ; {
		select {
		case last = <-lines:
			count++
			continue
		case <-until:
		}
		break
	}
	if last.Tasks == nil {
		t.Fatal("the chat said nothing of its commands")
	}
	// Each line is work for the app: one at a change, and one each two seconds.
	if count > 7 {
		t.Errorf("%d reports in four seconds", count)
	}
	if *last.Tasks != 1 || len(last.Jobs) != 1 || !strings.Contains(last.Jobs[0].Cmd, "sleep 30") {
		t.Errorf("one command runs, the chat says %d: %+v", *last.Tasks, last.Jobs)
	}
	raw, _ := os.ReadFile(pids)
	ids := strings.Fields(string(raw))
	if len(ids) != 5 {
		t.Fatalf("started %v", ids)
	}
	for _, id := range ids[:4] {
		if pid, _ := strconv.Atoi(id); alive(pid) {
			_, state := born(pid)
			t.Errorf("%d ended and is still there: %s", pid, state)
		}
	}
	var link, program int
	for _, pid := range children(chat.Process.Pid) {
		switch args := strings.Join(arguments(pid), " "); {
		case strings.Contains(args, keeper.FolderProxyMode):
			link = pid
		case strings.HasPrefix(args, "sh -c"):
			program = pid
		}
	}
	if link == 0 || program == 0 {
		t.Fatalf("link %d, program %d", link, program)
	}
	if first := firstOf(chat.Process.Pid); first != program {
		t.Errorf("the chat's program is %d, not %d (the link is %d)", program, first, link)
	}
	// Its own programs it leaves to those who wait for them: the end code arrives.
	in.Close()
	var all []string
	for line := range ended {
		all = append(all, line)
	}
	if !strings.Contains(strings.Join(all, "\n"), "17") {
		t.Errorf("the end code 17 is lost: %v", all[max(0, len(all)-3):])
	}
}

func alive(pid int) bool {
	_, err := os.Stat("/proc/" + strconv.Itoa(pid))
	return err == nil
}
