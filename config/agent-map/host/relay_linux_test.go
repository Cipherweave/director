package main

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"
)

// Hooks of a chat in Ubuntu go through the chat's own owner, never through a Windows program each.

var built struct {
	once sync.Once
	path string
	err  error
}

func init() {
	cleanupHostTest = func() {
		if built.path != "" {
			_ = os.RemoveAll(filepath.Dir(built.path))
		}
	}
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

// A start on another thread would hold the new file open for a moment, and then it cannot be
// started: text file busy. The lock keeps starts out while it is written.
func writeProgram(path string, b []byte) error {
	syscall.ForkLock.RLock()
	defer syscall.ForkLock.RUnlock()
	return os.WriteFile(path, b, 0700)
}

// Use the test owner so admission has an isolated folder and fixed readings.
// Hooks still invoke the same host code through the executable named director.
func relayTestOwner(t *testing.T, dir string) string {
	t.Helper()
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	b, err := os.ReadFile(exe)
	if err != nil {
		t.Fatal(err)
	}
	bin := filepath.Join(dir, "bin")
	if err := os.Mkdir(bin, 0700); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(bin, "director")
	if err := writeProgram(path, b); err != nil {
		t.Fatal(err)
	}
	return path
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
	if err := writeProgram(path, []byte(script)); err != nil {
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
	dir := shortDir(t)
	exe := relayTestOwner(t, dir)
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
	writeProgram(filepath.Join(programs, "claude"), []byte(claude))

	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, exe, "--host", "interactive", "guest", "claude")
	cmd.Env = []string{
		"HOST_TEST=1", "HOST_TEST_KEEPERS=" + filepath.Join(dir, "keepers"), "DIRECTOR_HEAVY_FOLDER=" + filepath.Join(dir, "receipts"),
		"GORACE=atexit_sleep_ms=0",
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

	// The app.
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
			if at, _ := event["at"].([]any); line.Call.ID != 0 || (name != "MessageDisplay" && len(at) != 2) {
				t.Errorf("id %d, started %v", line.Call.ID, at)
			}
			// Even an app that answers, as an older one did, reaches nobody.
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
	if text != "ALLDONE\r\n" {
		t.Errorf("a hook said something to its program: %q", text)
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
// commands beside them. The program must get every message whole and nothing of an answer.
func TestAppInterfaceChatHearsItsHooks(t *testing.T) {
	dir := shortDir(t)
	exe := relayTestOwner(t, dir)
	host, count := windowsStandIn(t, dir)
	programs := filepath.Join(dir, "programs")
	os.Mkdir(programs, 0o755)
	hook := fmt.Sprintf(`{"session_id":"%s","hook_event_name":"PostToolUse","tool_name":"Bash","tool_input":{"command":"ls"}}`, session)
	claude := "#!/bin/sh\nread -r one\necho \"GOT $one\"\nprintf '%s' '" + hook + "' | director --director-hook\nread -r two\necho \"GOT ${#two}\"\n"
	writeProgram(filepath.Join(programs, "claude"), []byte(claude))
	cmd := exec.Command(exe, "--host", "session", "guest", "claude")
	cmd.Env = []string{
		"HOST_TEST=1", "HOST_TEST_KEEPERS=" + filepath.Join(dir, "keepers"), "DIRECTOR_HEAVY_FOLDER=" + filepath.Join(dir, "receipts"),
		"GORACE=atexit_sleep_ms=0",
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
	told := make(chan string, 1)
	go func() {
		var all strings.Builder
		defer func() { told <- all.String() }()
		lines := bufio.NewScanner(stderr)
		for lines.Scan() {
			all.WriteString(lines.Text() + "\n")
			if strings.HasPrefix(lines.Text(), `{"call":{`) {
				io.WriteString(stdin, `{"reply":{"id":0,"ok":true,"result":{"note":"room for four"}}}`+"\n"+big+"\n")
			}
		}
	}()
	timer := time.AfterFunc(5*time.Second, func() { cmd.Process.Kill() })
	defer timer.Stop()
	out, _ := io.ReadAll(stdout)
	said := <-told
	cmd.Wait()
	want := "GOT {\"type\":\"user\"}\nGOT 300000\n"
	if string(out) != want {
		t.Errorf("program saw %.300q, want %q; the chat said:\n%.3000s", out, want, said)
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
	if out := run("--director-hook"); out != "" {
		t.Errorf("the hook said something: %q", out)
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

// The app went away: a waiting command is freed at once, not after its whole wait.
func TestEndFreesWaitingCommands(t *testing.T) {
	t.Setenv("XDG_RUNTIME_DIR", shortDir(t))
	r, err := startRelay("tok", func([]byte) {})
	if err != nil {
		t.Fatal(err)
	}
	done := make(chan relayAnswer)
	go func() { done <- r.call([]string{"orchestration", "help"}) }()
	time.Sleep(50 * time.Millisecond)
	r.end()
	select {
	case a := <-done:
		if a.Ok {
			t.Error("answer after the end")
		}
	case <-time.After(2 * time.Second):
		t.Fatal("command still waiting after the end")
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

// Whatever comes in and whoever is there: a hook says nothing, ends well and holds nothing up.
func TestAHookOnlyLooks(t *testing.T) {
	exe := helper(t)
	dir := shortDir(t)
	silent, err := net.Listen("unix", filepath.Join(dir, "silent.sock"))
	if err != nil {
		t.Fatal(err)
	}
	defer silent.Close()
	for _, name := range []string{"SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse", "PermissionRequest", "Stop", "Notification", "MessageDisplay"} {
		for _, env := range [][]string{
			{"DIRECTOR_SOCKET=" + filepath.Join(dir, "none.sock")},
			// An app that takes the call and never answers, as a frozen one does.
			{"DIRECTOR_SOCKET=" + filepath.Join(dir, "silent.sock")},
			{"DIRECTOR_RELAY=" + filepath.Join(dir, "silent.sock")},
		} {
			for _, args := range [][]string{{"--director-hook"}, {"--director-hook", "display"}} {
				c := exec.Command(exe, args...)
				c.Env = append([]string{"XDG_RUNTIME_DIR=" + dir, "DIRECTOR_CALLER=t"}, env...)
				c.Stdin = strings.NewReader(fmt.Sprintf(`{"session_id":"%s","hook_event_name":%q,"message_id":"m","index":0,"delta":"x","prompt":"hi"}`, session, name))
				began := time.Now()
				out, err := c.CombinedOutput()
				if err != nil || len(out) != 0 || time.Since(began) > time.Second {
					t.Errorf("%s %v %v: %v, %q, %v", name, args, env, err, out, time.Since(began))
				}
			}
		}
	}
}

// With a long list and Windows on the way the app needs a quarter of a second; a frozen one holds nobody up for long.
func TestTheRowsWaitForASlowApp(t *testing.T) {
	exe, dir := helper(t), shortDir(t)
	t.Setenv("XDG_RUNTIME_DIR", dir)
	var r *hookRelay
	r, err := startRelay("t", func(line []byte) {
		var ask struct{ Call struct{ ID uint64 } }
		json.Unmarshal(line, &ask)
		time.AfterFunc(600*time.Millisecond, func() {
			r.deliver(relayReply{ID: ask.Call.ID, Ok: true, Result: json.RawMessage(`"Answer each message"`)})
		})
	})
	if err != nil {
		t.Fatal(err)
	}
	defer r.end()
	silent, err := net.Listen("unix", filepath.Join(dir, "silent.sock"))
	if err != nil {
		t.Fatal(err)
	}
	defer silent.Close()
	for socket, want := range map[string]string{r.path: "Answer each message", filepath.Join(dir, "silent.sock"): ""} {
		c := exec.Command(exe, "--director-hook", "rows")
		c.Env = []string{"XDG_RUNTIME_DIR=" + dir, "DIRECTOR_CALLER=t", "DIRECTOR_RELAY=" + socket}
		c.Stdin = strings.NewReader(`{"session_id":"s","hook_event_name":"PostToolUse"}`)
		began := time.Now()
		out, err := c.CombinedOutput()
		if err != nil || !strings.Contains(string(out), want) || (want == "" && len(out) != 0) || time.Since(began) > 2500*time.Millisecond {
			t.Errorf("want %q: %v, %q, %v", want, err, out, time.Since(began))
		}
	}
}
