package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// A test program that is started as the helper writes down that it ran, then does what the helper does.
func init() {
	log := os.Getenv("DIRECTOR_TEST_HELPER_LOG")
	if log == "" || len(os.Args) < 2 || os.Args[1] != "--director-hook" {
		return
	}
	f, err := os.OpenFile(log, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o600)
	if err != nil {
		os.Exit(3)
	}
	f.WriteString("x")
	f.Close()
	if b, _ := os.ReadFile(log); len(b) < 6 {
		hand(len(os.Args) == 3 && os.Args[2] == "display")
	}
	os.Exit(0)
}

// A chat in Ubuntu names the helper for Windows in its environment, and a Windows program that is
// started out of that chat inherits it. With the app closed, the helper handed a last signal to
// itself without end, and its file could not be replaced by an update (January 1, 1.4.15).
func TestHelperNeverHandsToItself(t *testing.T) {
	self, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	for _, c := range []struct {
		args  []string
		event string
	}{
		{[]string{"--director-hook"}, `{"hook_event_name":"Stop","session_id":"s"}`},
		{[]string{"--director-hook"}, `{"hook_event_name":"Stop","session_id":"s","turn_id":"t"}`},
		{[]string{"--director-hook", "display"}, `{"hook_event_name":"MessageDisplay","session_id":"s","message_id":"m","delta":"a"}`},
	} {
		log := filepath.Join(t.TempDir(), "log")
		cmd := exec.Command(self, c.args...)
		cmd.Env = append(os.Environ(), "DIRECTOR_TEST_HELPER_LOG="+log, "DIRECTOR_WINDOWS="+self,
			"DIRECTOR_RELAY=", "DIRECTOR_CALLER=test", `DIRECTOR_SOCKET=\\.\pipe\director-test-nobody`)
		cmd.Stdin = strings.NewReader(c.event)
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("%v: %s", err, out)
		}
		time.Sleep(1500 * time.Millisecond)
		if b, _ := os.ReadFile(log); len(b) != 1 {
			t.Errorf("%s: the helper ran %d times, not once", c.event, len(b))
		}
	}
}
