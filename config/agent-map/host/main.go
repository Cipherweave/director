// Director's private command and per-session process owner.
package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"hash/fnv"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"syscall"
	"time"
	"unicode/utf8"
)

func diagnostic(stage string, err error) bool {
	var code syscall.Errno
	errors.As(err, &code)
	errLine([]byte(fmt.Sprintf("helper: %s (%d)", stage, code)))
	return false
}

// taken is what was read of a hook's event, for a helper that has to carry it on.
var taken bytes.Buffer

func main() {
	args := os.Args[1:]
	if len(args) == 1 && args[0] == "--director-mcp" {
		if exe, err := os.Executable(); err == nil {
			orchestrationMCP(exe)
		}
		return
	}
	if len(args) >= 3 && args[0] == "--host" {
		forgetInbox()
		if run(args[1], args[2:]) {
			return
		}
		os.Exit(1)
	}
	// Both need no app, and may take hours: before the clock below.
	if len(args) >= 2 && args[0] == "orchestration" && args[1] == "heavy" {
		os.Exit(heavy(args[2:]))
	}
	if len(args) == 1 && args[0] == "--heavy-room" {
		tellRoom()
		return
	}
	if len(args) >= 4 && args[0] == "--heavy-run" {
		limit, _ := strconv.ParseUint(args[1], 10, 64)
		os.Exit(keep(limit, args[2], args[3:]))
	}
	if len(args) == 2 && args[0] == "--director-hook" && args[1] == "display" {
		display()
		return
	}
	if len(args) == 2 && args[0] == "--director-hook" && args[1] == "wait" {
		os.Exit(waitForNews(os.Stdin, os.Stderr))
	}
	if long := requestTooLong(args); long != "" && !(len(args) == 1 && args[0] == "--director-hook") {
		fmt.Fprintln(os.Stderr, long)
		os.Exit(1)
	}
	hook := len(args) == 1 && args[0] == "--director-hook"
	if hook {
		var raw map[string]any
		if json.NewDecoder(io.TeeReader(io.LimitReader(os.Stdin, 8<<20), &taken)).Decode(&raw) != nil {
			return
		}
		event := hookFields(raw)
		addInbox(raw, event)
		data, err := hookData(event, raw["prompt"])
		if err != nil || len(data) > 48000 {
			return
		}
		args = append(args, string(data))
	}
	time.AfterFunc(15*time.Second, func() { os.Exit(1) })
	c, err := connect(os.Getenv("DIRECTOR_SOCKET"))
	if err == nil {
		defer c.Close()
		input := map[string]any{"caller": os.Getenv("DIRECTOR_CALLER"), "args": args}
		var reply struct {
			Ok     bool
			Result json.RawMessage
			Error  string
		}
		if e := json.NewEncoder(c).Encode(input); e != nil {
			diagnostic("write", e)
		} else if e := json.NewDecoder(c).Decode(&reply); e != nil {
			diagnostic("reply", e)
		} else {
			if hook {
				if reply.Ok && len(reply.Result) > 0 && string(reply.Result) != "null" {
					fmt.Println(string(reply.Result))
				}
				return
			}
			if reply.Ok {
				fmt.Println(string(reply.Result))
				return
			}
			fmt.Fprintln(os.Stderr, reply.Error)
			os.Exit(1)
		}
	} else {
		diagnostic("connect", err)
	}
	fmt.Fprintln(os.Stderr, "Director is not running or unavailable. Start this copy of Director.")
	os.Exit(1)
}

// tellRoom writes the free memory of this computer now, and again twice a second until its input ends: the
// line to Windows (heavy_linux.go). Without an input that is one number, as an older host wants it.
func tellRoom() {
	ended := make(chan struct{})
	go func() { io.Copy(io.Discard, os.Stdin); close(ended) }()
	for {
		if _, err := fmt.Println(readRoom().free); err != nil {
			return
		}
		select {
		case <-ended:
			return
		case <-time.After(tells):
		}
	}
}

// display passes a few new lines of an answer on while Claude writes it. Claude shows them in its
// terminal only after this ends, so it never waits for the app, says nothing, and gives up soon:
// the app gets the whole text at the end in any case.
func display() {
	time.AfterFunc(300*time.Millisecond, func() { os.Exit(0) })
	var raw map[string]any
	if json.NewDecoder(io.LimitReader(os.Stdin, 8<<20)).Decode(&raw) != nil {
		return
	}
	if os.Getenv("DIRECTOR_RELAY") != "" {
		// In Ubuntu the session's own long lived owner carries it over, with no new program.
		line := displayLine(raw)
		if line == nil {
			return
		}
		c, err := dialRelay()
		if err == nil {
			c.Write(line)
			c.Close()
			return
		}
		relayFallback("display", err)
	}
	if host := os.Getenv("DIRECTOR_WINDOWS"); host != "" {
		// In Ubuntu a Windows program carries it over: too slow a start to wait for.
		relay(host, raw)
		return
	}
	line := displayLine(raw)
	if line == nil {
		return
	}
	if c, err := connect(os.Getenv("DIRECTOR_SOCKET")); err == nil {
		c.Write(line)
		c.Close()
	}
}

// relay gives the lines to the Windows helper, which goes on after this one has ended.
func relay(host string, raw map[string]any) {
	// Within what a pipe holds, so that the write never waits for the reader.
	raw = displayEvent(raw, displayMax)
	data, err := json.Marshal(raw)
	if err != nil || len(data) > 60000 {
		return
	}
	c := exec.Command(host, "--director-hook", "display")
	in, err := c.StdinPipe()
	if err == nil && c.Start() == nil {
		in.Write(data)
		in.Close()
	}
}

const displayMax = 16000

// displayEvent keeps what Chat needs of one batch. A text over max bytes is cut and says so.
func displayEvent(raw map[string]any, max int) map[string]any {
	event := map[string]any{}
	for _, k := range []string{"session_id", "hook_event_name", "turn_id", "message_id", "agent_id"} {
		if value, ok := raw[k].(string); ok && len(value) <= 128 {
			event[k] = value
		}
	}
	for _, k := range []string{"final", "cut"} {
		if value, ok := raw[k].(bool); ok {
			event[k] = value
		}
	}
	if value, ok := raw["index"].(float64); ok {
		event["index"] = value
	}
	text, _ := raw["delta"].(string)
	event["delta"] = head(text, max)
	if len(text) > max {
		event["cut"] = true
	}
	return event
}

// displayLine is the message to the app, always within the 64 KB it reads.
func displayLine(raw map[string]any) []byte {
	if raw["hook_event_name"] != "MessageDisplay" || raw["message_id"] == nil {
		return nil
	}
	for max := displayMax; max > 500; max /= 2 {
		data, err := json.Marshal(displayEvent(raw, max))
		if err != nil {
			return nil
		}
		line, err := json.Marshal(map[string]any{
			"caller": os.Getenv("DIRECTOR_CALLER"), "args": []string{"--director-hook", string(data)},
		})
		if err != nil {
			return nil
		}
		if len(line) <= 60000 {
			return append(line, '\n')
		}
	}
	return nil
}

// What the owner says about the program it started, beside the tasks line: once at its start, and
// exactly once when it ended. No end line before the owner is gone means nobody saw how it ended.
func started(pid int, birth uint64) { say("program", map[string]any{"pid": pid, "start": birth}) }
func endedCode(code int)            { say("ended", map[string]any{"code": code}) }
func endedSignal(name string)       { say("ended", map[string]any{"signal": name}) }
func say(what string, value any) {
	if b, err := json.Marshal(map[string]any{what: value}); err == nil {
		errLine(b)
	}
}

// Modes that run an agent's chat, not a list, a sign in or a shell.
func chatting(mode string) bool { return mode == "session" || mode == "interactive" }

const (
	refused     = "This chat is already open in another program, so it was not started a second time."
	refusedExit = 3
	// A program told to stop may take 3 seconds: a restart waits for it before it is refused.
	refuseAfter = 5 * time.Second
)

var uuid = regexp.MustCompile(`^[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$`)

// chatLock is the lock file in the data folder and this chat's own byte in it. One file for all
// chats, so nothing piles up and nothing has to be deleted. No chat or no folder: no path.
func chatLock(args []string) (path string, at int64) {
	folder := os.Getenv("DIRECTOR_DATA")
	if folder == "" {
		folder = filepath.Dir(os.Getenv("DIRECTOR_SOCKET"))
	}
	if !filepath.IsAbs(folder) || strings.HasPrefix(folder, `\\.\pipe`) {
		return "", 0
	}
	for i := 1; i < len(args); i++ {
		switch args[i-1] {
		case "--session-id", "--resume", "resume":
			if uuid.MatchString(args[i]) {
				h := fnv.New64a()
				io.WriteString(h, strings.ToLower(args[i]))
				return filepath.Join(folder, "programs.lock"), int64(h.Sum64() >> 2)
			}
		}
	}
	return "", 0
}

// head keeps the first max bytes of s without cutting a character.
func head(s string, max int) string {
	if len(s) <= max {
		return s
	}
	cut := max
	for cut > 0 && !utf8.RuneStart(s[cut]) {
		cut--
	}
	return s[:cut]
}

// tail keeps the last max bytes of s without cutting a character.
func tail(s string, max int) string {
	if len(s) <= max {
		return s
	}
	cut := len(s) - max
	for cut < len(s) && !utf8.RuneStart(s[cut]) {
		cut++
	}
	return s[cut:]
}

// toolOutput is what a command printed: its output and errors, or a plain text result.
func toolOutput(response any) string {
	switch r := response.(type) {
	case string:
		return r
	case map[string]any:
		out, _ := r["stdout"].(string)
		if errs, ok := r["stderr"].(string); ok && errs != "" {
			if out != "" && !strings.HasSuffix(out, "\n") {
				out += "\n"
			}
			out += errs
		}
		if out == "" {
			out, _ = r["output"].(string)
		}
		return out
	}
	return ""
}
