//go:build !windows

package main

import (
	"bufio"
	"encoding/json"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"
)

// listenInbox stands in for Claude's inbox and hands on every line it gets.
func listenInbox(t *testing.T) (string, chan string) {
	// Not in the usual folder: on a Mac that is long, and the path of a socket may have 104 bytes there.
	dir, err := os.MkdirTemp("/tmp", "di")
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(dir, "in.sock")
	l, err := net.Listen("unix", path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { l.Close(); os.RemoveAll(dir) })
	lines := make(chan string, 100)
	go func() {
		for {
			c, err := l.Accept()
			if err != nil {
				return
			}
			in := bufio.NewScanner(c)
			in.Buffer(nil, 1<<20)
			for in.Scan() {
				lines <- in.Text()
			}
			c.Close()
		}
	}()
	return path, lines
}

func next(t *testing.T, lines chan string) map[string]any {
	t.Helper()
	select {
	case line := <-lines:
		var row map[string]any
		if err := json.Unmarshal([]byte(line), &row); err != nil {
			t.Fatalf("not one JSON line: %q", line)
		}
		return row
	case <-time.After(3 * time.Second):
		t.Fatal("no line came")
		return nil
	}
}

func TestInboxLinesInOrder(t *testing.T) {
	path, lines := listenInbox(t)
	long := strings.Repeat("ä\n\"<&>", 1600)
	batch := []inboxMessage{{"a", "one"}, {"b", long}, {"c", "three"}}
	if err := post(inboxAddress{path, "made-up"}, batch); err != nil {
		t.Fatal(err)
	}
	if row := next(t, lines); row["type"] != "auth" || row["token"] != "made-up" {
		t.Fatalf("first line %v", row)
	}
	ids := map[any]bool{}
	for _, m := range batch {
		row := next(t, lines)
		message := row["message"].(map[string]any)
		if row["type"] != "user" || row["priority"] != "next" || message["role"] != "user" || message["content"] != m.Text {
			t.Fatalf("%s came as %.200v", m.ID, row)
		}
		ids[row["msg_id"]] = true
	}
	if len(ids) != 3 {
		t.Fatal("two messages share an id")
	}
}

func TestInboxTroubleNamesNoSecret(t *testing.T) {
	gone := filepath.Join(t.TempDir(), "gone.sock")
	for _, at := range []inboxAddress{{}, {"relative.sock", "made-up"}, {gone, "made-up"}} {
		err := post(at, []inboxMessage{{"a", "one"}})
		if err == nil {
			t.Fatalf("%q was taken", at.Socket)
		}
		if said := inboxTrouble(err); said == "" || strings.Contains(said, "sock") || strings.Contains(said, "made-up") {
			t.Fatalf("said %q", said)
		}
	}
}

func TestInboxAddressOnlyFromTheChatItself(t *testing.T) {
	t.Setenv(inboxSocket, "/tmp/x.sock")
	t.Setenv(inboxToken, "made-up")
	for _, c := range []struct {
		raw  map[string]any
		want bool
	}{
		{map[string]any{"hook_event_name": "SessionStart"}, false},
		{map[string]any{"hook_event_name": "UserPromptSubmit"}, false},
		{map[string]any{"hook_event_name": "UserPromptSubmit", "permission_mode": ""}, false},
		{map[string]any{"hook_event_name": "UserPromptSubmit", "permission_mode": "default"}, true},
		{map[string]any{"hook_event_name": "PostToolUse", "permission_mode": "acceptEdits"}, true},
		{map[string]any{"hook_event_name": "UserPromptSubmit", "permission_mode": "default", "agent_id": "x"}, false},
	} {
		event := map[string]any{}
		addInbox(c.raw, event)
		if _, got := event["inbox"]; got != c.want {
			t.Errorf("%v: %v", c.raw, got)
		}
	}
	held := map[string]any{}
	addInbox(map[string]any{"hook_event_name": "UserPromptSubmit", "permission_mode": "bypassPermissions"}, held)
	if held["inbox"] != (inboxAddress{}) {
		t.Errorf("a chat that would hold the message: %v", held)
	}
	forgetInbox()
	event := map[string]any{}
	addInbox(map[string]any{"hook_event_name": "UserPromptSubmit", "permission_mode": "default"}, event)
	if len(event) != 0 {
		t.Error("an inbox of another chat was passed on")
	}
}

func TestInboxWriterAnswersForEach(t *testing.T) {
	path, lines := listenInbox(t)
	var mu sync.Mutex
	said := make(chan string, 20)
	go inboxWriter(func(b []byte) { mu.Lock(); said <- string(b); mu.Unlock() })
	inboxFrames <- inboxFrame{msg: &inboxMessage{"early", "no address yet"}}
	if got := <-said; got != `{"posted":{"error":"no inbox","id":"early","ok":false}}` {
		t.Fatal(got)
	}
	inboxFrames <- inboxFrame{at: inboxAddress{path, "made-up"}}
	for i := range 10 {
		inboxFrames <- inboxFrame{msg: &inboxMessage{fmt.Sprint(i), fmt.Sprint("text ", i)}}
	}
	for i := range 10 {
		row := next(t, lines)
		for row["type"] == "auth" {
			row = next(t, lines)
		}
		if got := row["message"].(map[string]any)["content"]; got != fmt.Sprint("text ", i) {
			t.Fatalf("%d came as %v", i, got)
		}
		if got := <-said; got != fmt.Sprintf(`{"posted":{"id":"%d","ok":true}}`, i) {
			t.Fatal(got)
		}
	}
}

func TestInboxHalfWrittenIsNotARefusal(t *testing.T) {
	// Claude may have read whole lines of it before the end went away: nobody knows.
	if said := inboxTrouble(begun{syscall.EPIPE}); said != "no answer in time" {
		t.Fatalf("said %q", said)
	}
	if said := inboxTrouble(syscall.ECONNREFUSED); said == "no answer in time" {
		t.Fatal("a refusal before anything was written is certain")
	}
}
