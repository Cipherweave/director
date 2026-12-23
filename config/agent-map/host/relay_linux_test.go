package main

import (
	"bufio"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

// Hooks of a chat in Ubuntu go through the chat's own owner, never through a Windows program each.

var built struct {
	once sync.Once
	path string
	err  error
}

// helper builds this program once, named as the hooks call it.
func helper(t *testing.T) string {
	built.once.Do(func() {
		dir, err := os.MkdirTemp("", "director-relay-bin-")
		if err != nil {
			built.err = err
			return
		}
		built.path = filepath.Join(dir, "director")
		out, err := exec.Command("go", "build", "-buildvcs=false", "-o", built.path, ".").CombinedOutput()
		if err != nil {
			built.err = fmt.Errorf("%v: %s", err, out)
		}
	})
	if built.err != nil {
		t.Fatal(built.err)
	}
	return built.path
}

// shortDir: the address of a socket holds 107 characters, and t.TempDir spends 60 on the test's name.
func shortDir(t *testing.T) string {
	dir, err := os.MkdirTemp("", "dr")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(dir) })
	return dir
}

// windowsStand-in counts every start of "the Windows helper".
func windowsStandIn(t *testing.T, dir string) (path, count string) {
	path, count = filepath.Join(dir, "director.exe"), filepath.Join(dir, "launches")
	script := "#!/bin/sh\necho \"$*\" >> '" + count + "'\necho \"{\\\"fallback\\\":true,\\\"bytes\\\":$(wc -c)}\"\n"
	if err := os.WriteFile(path, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	return path, count
}

func launches(count string) int {
	b, err := os.ReadFile(count)
	if err != nil {
		return 0
	}
	return strings.Count(string(b), "\n")
}

const session = "0f0f0f0f-0000-4000-8000-000000000000"

// The whole way, as the app runs it: the owner of an interactive chat in Ubuntu, a program that
// fires many hooks, and an app that reads the owner's error output and answers on its input.
func TestHooksGoThroughTheOwnerWithNoWindowsStart(t *testing.T) {
	const n = 40
	exe := helper(t)
	dir := shortDir(t)
	host, count := windowsStandIn(t, dir)
	programs := filepath.Join(dir, "programs")
	os.Mkdir(programs, 0o755)
	hook := fmt.Sprintf(`{"session_id":"%s","hook_event_name":"PreToolUse","tool_name":"Bash","tool_input":{"command":"ls"}}`, session)
	show := fmt.Sprintf(`{"session_id":"%s","hook_event_name":"MessageDisplay","message_id":"m","turn_id":"t","index":0,"delta":"line\n"}`, session)
	claude := fmt.Sprintf("#!/bin/sh\ncase \"$DIRECTOR_RELAY\" in /*) ;; *) echo NORELAY; esac\n"+
		"case \"$DIRECTOR_RELAY\" in *%s*) echo TOKENINPATH;; esac\n"+
		"i=0\nwhile [ $i -lt %d ]; do\n"+
		"  printf '%%s' '%s' | director --director-hook || echo HOOKFAILED\n"+
		"  printf '%%s' '%s' | director --director-hook display\n"+
		"  i=$((i+1))\ndone\necho ALLDONE\nsleep 0.5\n", "secret-token", n, hook, show)
	os.WriteFile(filepath.Join(programs, "claude"), []byte(claude), 0o755)

	cmd := exec.Command(exe, "--host", "interactive", "guest", "claude")
	cmd.Env = []string{
		"PATH=" + programs + ":/usr/bin:/bin",
		"HOME=" + dir,
		"XDG_RUNTIME_DIR=" + dir,
		"DIRECTOR_FOLDER=" + dir,
		"DIRECTOR_SOCKET=" + filepath.Join(dir, "no-app.sock"),
		"DIRECTOR_CALLER=secret-token",
		"DIRECTOR_WINDOWS=" + host,
		"DIRECTOR_HOOK_RELAY=1",
	}
	stdin, _ := cmd.StdinPipe()
	stderr, _ := cmd.StderrPipe()
	stdout, _ := cmd.StdoutPipe()
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	defer cmd.Process.Kill()
	var inMu sync.Mutex
	writeIn := func(v any) {
		b, _ := json.Marshal(v)
		inMu.Lock()
		stdin.Write(append(b, '\n'))
		inMu.Unlock()
	}
	writeIn(map[string]any{"Rows": 24, "Cols": 200})

	// The app: every call line is answered on the input, as program.ts does.
	var calls, displays, hooks int
	var callMu sync.Mutex
	go func() {
		lines := bufio.NewScanner(stderr)
		lines.Buffer(make([]byte, 1<<20), 1<<20)
		for lines.Scan() {
			var line struct {
				Call *struct {
					ID   uint64   `json:"id"`
					Args []string `json:"args"`
				} `json:"call"`
			}
			if json.Unmarshal(lines.Bytes(), &line) != nil || line.Call == nil {
				continue
			}
			var event map[string]any
			if len(line.Call.Args) != 2 || line.Call.Args[0] != "--director-hook" || json.Unmarshal([]byte(line.Call.Args[1]), &event) != nil {
				t.Errorf("unexpected call %v", line.Call.Args)
				continue
			}
			callMu.Lock()
			calls++
			name := event["hook_event_name"]
			if name == "MessageDisplay" {
				displays++
			} else {
				hooks++
			}
			callMu.Unlock()
			result := json.RawMessage(fmt.Sprintf(`{"hookSpecificOutput":{"hookEventName":%q,"additionalContext":"context %d"}}`, name, line.Call.ID))
			writeIn(map[string]any{"reply": map[string]any{"id": line.Call.ID, "ok": true, "result": result}})
		}
	}()
	out, _ := io.ReadAll(stdout)
	cmd.Wait()
	text := string(out)
	if !strings.Contains(text, "ALLDONE") {
		t.Fatalf("the program did not finish: %q", text)
	}
	for _, bad := range []string{"NORELAY", "TOKENINPATH", "HOOKFAILED", "fallback"} {
		if strings.Contains(text, bad) {
			t.Errorf("program said %s: %q", bad, text)
		}
	}
	if got := strings.Count(text, "additionalContext"); got != n {
		t.Errorf("replies that reached the program: %d, want %d", got, n)
	}
	callMu.Lock()
	if hooks != n || displays != n {
		t.Errorf("the app got %d hooks and %d display lines, want %d each", hooks, displays, n)
	}
	callMu.Unlock()
	if got := launches(count); got != 0 {
		t.Errorf("Windows helper started %d times, want 0", got)
	}
	if socks, _ := filepath.Glob(filepath.Join(dir, "director", "relay-*.sock")); len(socks) != 0 {
		t.Errorf("socket left behind: %v", socks)
	}
}

// A chat on the program's own app interface: its input carries messages, and the app's answers to
// hooks beside them. The program must get every message whole and no answer meant for a hook.
func TestAppInterfaceChatHearsItsHooks(t *testing.T) {
	exe := helper(t)
	dir := shortDir(t)
	host, count := windowsStandIn(t, dir)
	programs := filepath.Join(dir, "programs")
	os.Mkdir(programs, 0o755)
	hook := fmt.Sprintf(`{"session_id":"%s","hook_event_name":"PostToolUse","tool_name":"Bash","tool_input":{"command":"ls"}}`, session)
	claude := "#!/bin/sh\nread -r one\necho \"GOT $one\"\nprintf '%s' '" + hook + "' | director --director-hook\nread -r two\necho \"GOT ${#two}\"\n"
	os.WriteFile(filepath.Join(programs, "claude"), []byte(claude), 0o755)
	cmd := exec.Command(exe, "--host", "session", "guest", "claude")
	cmd.Env = []string{
		"PATH=" + programs + ":/usr/bin:/bin", "HOME=" + dir, "XDG_RUNTIME_DIR=" + dir, "DIRECTOR_FOLDER=" + dir,
		"DIRECTOR_SOCKET=" + filepath.Join(dir, "no-app.sock"), "DIRECTOR_CALLER=secret-token",
		"DIRECTOR_WINDOWS=" + host, "DIRECTOR_HOOK_RELAY=1",
	}
	stdin, _ := cmd.StdinPipe()
	stderr, _ := cmd.StderrPipe()
	stdout, _ := cmd.StdoutPipe()
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	defer cmd.Process.Kill()
	io.WriteString(stdin, "{\"type\":\"user\"}\n")
	big := strings.Repeat("x", 300000)
	go func() {
		lines := bufio.NewScanner(stderr)
		for lines.Scan() {
			if strings.HasPrefix(lines.Text(), `{"call":{`) {
				io.WriteString(stdin, `{"reply":{"id":1,"ok":true,"result":{"note":"room for four"}}}`+"\n"+big+"\n")
			}
		}
	}()
	timer := time.AfterFunc(5*time.Second, func() { cmd.Process.Kill() })
	defer timer.Stop()
	out, _ := io.ReadAll(stdout)
	cmd.Wait()
	want := "GOT {\"type\":\"user\"}\n{\"note\":\"room for four\"}\nGOT 300000\n"
	if string(out) != want {
		t.Errorf("program saw %.300q, want %q", out, want)
	}
	if got := launches(count); got != 0 {
		t.Errorf("Windows helper started %d times, want 0", got)
	}
}

// No relay to reach: the hook still works through the Windows helper, and says so in the log.
func TestNoRelayFallsBackToTheWindowsHelper(t *testing.T) {
	exe := helper(t)
	dir := shortDir(t)
	host, count := windowsStandIn(t, dir)
	env := []string{
		"PATH=/usr/bin:/bin",
		"XDG_RUNTIME_DIR=" + dir,
		"DIRECTOR_CALLER=token",
		"DIRECTOR_WINDOWS=" + host,
		"DIRECTOR_RELAY=" + filepath.Join(dir, "gone.sock"),
	}
	run := func(args ...string) string {
		c := exec.Command(exe, args...)
		c.Env = env
		c.Stdin = strings.NewReader(fmt.Sprintf(`{"session_id":"%s","hook_event_name":"MessageDisplay","message_id":"m","delta":"x"}`, session))
		out, _ := c.Output()
		return string(out)
	}
	if out := run("--director-hook"); !strings.Contains(out, "fallback") {
		t.Errorf("hook did not reach the Windows helper: %q", out)
	} else if strings.Contains(out, `"bytes":0}`) {
		t.Errorf("the Windows helper got no event: %q", out)
	}
	run("--director-hook", "display")
	for i := 0; launches(count) < 2 && i < 100; i++ {
		time.Sleep(20 * time.Millisecond)
	}
	if got := launches(count); got != 2 {
		t.Errorf("Windows helper started %d times, want 2", got)
	}
	log, _ := os.ReadFile(filepath.Join(dir, "director", "relay.log"))
	if strings.Count(string(log), "no relay") != 2 {
		t.Errorf("fallbacks not logged: %q", log)
	}
}

// The socket is the user's own, and a call with another token is refused without reaching the app.
func TestRelayIsPrivateAndChecksTheCaller(t *testing.T) {
	dir := shortDir(t)
	t.Setenv("XDG_RUNTIME_DIR", dir)
	sent := 0
	r, err := startRelay("right", func([]byte) { sent++ })
	if err != nil {
		t.Fatal(err)
	}
	defer r.end()
	for path, want := range map[string]os.FileMode{filepath.Dir(r.path): 0o700, r.path: 0o600} {
		if info, err := os.Stat(path); err != nil || info.Mode().Perm() != want {
			t.Errorf("%s: mode %v, want %v", path, info.Mode().Perm(), want)
		}
	}
	t.Setenv("DIRECTOR_RELAY", r.path)
	c, err := dialRelay()
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	json.NewEncoder(c).Encode(map[string]any{"caller": "wrong", "args": []string{"--director-hook", "{}"}})
	var reply relayAnswer
	if err := json.NewDecoder(c).Decode(&reply); err != nil || reply.Ok || sent != 0 {
		t.Errorf("wrong caller: reply %+v, err %v, calls sent %d", reply, err, sent)
	}
}

// The app went away: a waiting hook is freed at once, not after its whole wait.
func TestEndFreesWaitingHooks(t *testing.T) {
	t.Setenv("XDG_RUNTIME_DIR", shortDir(t))
	r, err := startRelay("tok", func([]byte) {})
	if err != nil {
		t.Fatal(err)
	}
	done := make(chan relayAnswer)
	go func() { done <- r.call([]string{"--director-hook", "{}"}) }()
	time.Sleep(50 * time.Millisecond)
	r.end()
	select {
	case a := <-done:
		if a.Ok {
			t.Error("answer after the end")
		}
	case <-time.After(2 * time.Second):
		t.Fatal("hook still waiting after the end")
	}
	if _, err := os.Stat(r.path); !os.IsNotExist(err) {
		t.Error("socket file kept")
	}
}

// A request over the relay's own limit gets the size answer from the built CLI and a non-zero exit,
// never "Invalid arguments" (the line used to be cut at 64 KB and fail to parse).
func TestBuiltCLIAnswersAnOverLongRequestInWords(t *testing.T) {
	exe := helper(t)
	dir := shortDir(t)
	t.Setenv("XDG_RUNTIME_DIR", dir)
	r, err := startRelay("caller-token", func([]byte) {})
	if err != nil {
		t.Fatal(err)
	}
	defer r.ln.Close()
	cmd := exec.Command(exe, "orchestration", "task-update", "--note", strings.Repeat("n", 70*1024))
	cmd.Env = []string{
		"PATH=/usr/bin:/bin",
		"DIRECTOR_RELAY=" + r.path,
		"DIRECTOR_CALLER=caller-token",
		"DIRECTOR_SOCKET=" + filepath.Join(dir, "no-app.sock"),
	}
	out, err := cmd.CombinedOutput()
	if _, ok := err.(*exec.ExitError); !ok {
		t.Fatalf("want a non-zero exit, got %v: %s", err, out)
	}
	text := strings.TrimSpace(string(out))
	if strings.Contains(text, "Invalid arguments") || !strings.HasPrefix(text, "This request is ") ||
		!strings.HasSuffix(text, "the most is 64 KB. Put the long text in a file and pass its path.") {
		t.Fatalf("no size answer: %q", text)
	}
}
