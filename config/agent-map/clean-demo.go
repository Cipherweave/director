package main

import (
	"bufio"
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

// A demo program, not an AI client. Its home and transcript belong to this check alone.
func main() {
	home := os.Getenv("APP_DEMO_HOME")
	if home == "" {
		panic("The demo needs its own home")
	}
	args := os.Args[1:]
	agent := strings.TrimSuffix(filepath.Base(os.Args[0]), ".exe")
	marker := filepath.Join(home, agent+"-signed-in")
	signed := func() bool { _, err := os.Stat(marker); return err == nil }
	if len(args) > 0 && (args[0] == "auth" || args[0] == "login") {
		if strings.Join(args, " ") == "auth status --json" {
			fmt.Printf("{\"loggedIn\":%t}\n", signed())
		} else if strings.Join(args, " ") == "login status" {
			if signed() {
				fmt.Println("Logged in using ChatGPT")
			} else {
				fmt.Println("Not logged in")
			}
		} else {
			if err := os.WriteFile(marker, []byte("demo only"), 0600); err != nil {
				panic(err)
			}
		}
		return
	}
	for _, arg := range args {
		if arg == "--help" {
			fmt.Println("Usage: demo --help --version --session-id --resume --settings --mcp-config --allowedTools --model --effort")
			return
		}
		if arg == "--version" {
			fmt.Println("2.1.353")
			return
		}
		if arg == "-p" {
			fmt.Println(`{"type":"result","is_error":false,"result":"Demo account","num_turns":0,"total_cost_usd":0}`)
			return
		}
	}
	sid := ""
	for i, arg := range args {
		if (arg == "--session-id" || arg == "--resume") && i+1 < len(args) {
			sid = args[i+1]
		}
	}
	if sid == "" {
		// Started as a Codex helper: no session id is given, so the stand-in makes its own.
		sid = fmt.Sprintf("demo-%d", time.Now().UnixNano())
	}
	transcript := filepath.Join(home, ".claude", "projects", "demo", sid+".jsonl")
	if err := os.MkdirAll(filepath.Dir(transcript), 0700); err != nil {
		panic(err)
	}
	appendRow := func(kind, text string) {
		row, _ := json.Marshal(map[string]any{"sessionId": sid, "type": kind,
			"timestamp": time.Now().UTC().Format(time.RFC3339Nano),
			"message":   map[string]any{"content": []map[string]string{{"type": "text", "text": text}}, "model": "demo"}})
		f, err := os.OpenFile(transcript, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0600)
		if err != nil {
			panic(err)
		}
		defer f.Close()
		if _, err = f.Write(append(row, '\n')); err != nil {
			panic(err)
		}
	}
	hook := func(name, text string) {
		data, _ := json.Marshal(map[string]any{"session_id": sid, "hook_event_name": name,
			"transcript_path": transcript, "prompt": text, "last_assistant_message": text})
		cmd := exec.Command(os.Getenv("DIRECTOR_CLI"), "--director-hook")
		cmd.Stdin = bytes.NewReader(data)
		if out, err := cmd.CombinedOutput(); err != nil {
			panic(fmt.Sprintf("Hook failed: %v %s", err, out))
		}
	}
	if err := os.WriteFile(filepath.Join(home, fmt.Sprintf("demo-process-%d", os.Getpid())), nil, 0600); err != nil {
		panic(err)
	}
	orchestrate := func(call ...string) {
		cmd := exec.Command(os.Getenv("DIRECTOR_CLI"), append([]string{"orchestration"}, call...)...)
		if out, err := cmd.CombinedOutput(); err != nil {
			_ = os.WriteFile(filepath.Join(home, "team-error.log"), []byte(fmt.Sprintf("%s: %v %s", call[0], err, out)), 0600)
			panic(fmt.Sprintf("Demo orchestration failed: %v %s", err, out))
		}
	}
	clean := strings.NewReplacer("\x1b[200~", "", "\x1b[201~", "")
	paint := func(text, input string) {
		fmt.Printf("\x1b[2J\x1b[HClaude Code v2.1.353\r\n%s\r\n\r\n────────────────────────────────────\r\n❯ %s\r\n────────────────────────────────────\r\n  ? for shortcuts", text, clean.Replace(input))
	}
	terminalRaw()
	above := "Scripted demo, no account or network"
	paint(above, "")
	hook("SessionStart", "")
	reader := bufio.NewReader(os.Stdin)
	var input strings.Builder
	for {
		char, err := reader.ReadByte()
		if err != nil {
			break
		}
		if char != '\r' && char != '\n' {
			input.WriteByte(char)
			paint(above, input.String())
			continue
		}
		text := strings.TrimSpace(clean.Replace(input.String()))
		input.Reset()
		if text == "" {
			continue
		}
		appendRow("user", text)
		hook("UserPromptSubmit", text)
		if text == "DEMO_ROWS_MANAGER" {
			orchestrate("manager-start", "--name", "Demo manager", "--spec", "Wait for orders.")
		}
		for _, number := range []string{"1", "2"} {
			row := "Check demo note " + number
			switch {
			case text == "DEMO_ROWS_START_"+number:
				orchestrate("checklist", "--add", row)
				orchestrate("worker-start", "--task-title", "Demo helper "+number, "--agent", "claude",
					"--model", "claude-haiku-5-5", "--effort", "low", "--reads", "yes", "--item", row,
					"--spec", "DEMO_ROWS_TASK_"+number)
			case strings.Contains(text, "DEMO_ROWS_TASK_"+number):
				if err := os.WriteFile(filepath.Join(home, "demo-task-"+number), nil, 0600); err != nil {
					panic(err)
				}
				report := filepath.Join(home, "demo-report-"+number)
				deadline := time.Now().Add(90 * time.Second)
				for {
					if _, err := os.Stat(report); err == nil {
						break
					} else if !os.IsNotExist(err) {
						panic(err)
					}
					if time.Now().After(deadline) {
						panic("Demo helper did not get the signal to report")
					}
					time.Sleep(100 * time.Millisecond)
				}
				orchestrate("worker-done", "--result", "Demo note "+number+" checked.")
				// The app can close this program as soon as it has the result.
				return
			}
		}
		if os.Getenv("APP_DEMO_TEAM") == "1" {
			var call []string
			switch {
			case strings.Contains(text, "DEMO_TEAM_START"):
				call = []string{"manager-start", "--name", "Maple demo", "--agent", "claude", "--model", "claude-haiku-5-5", "--spec", "DEMO_HELPER_START"}
			case strings.Contains(text, "DEMO_HELPER_START"):
				call = []string{"worker-start", "--task-title", "Pebble demo", "--agent", "claude", "--model", "claude-haiku-5-5", "--reads", "yes", "--spec", "DEMO_HELPER_RUN"}
			case strings.Contains(text, "DEMO_HELPER_RUN"):
				time.Sleep(3 * time.Second)
				call = []string{"worker-done", "--result", "Pebble demo result"}
			}
			marker := filepath.Join(home, "team-"+sid)
			if len(call) > 0 {
				if _, err := os.Stat(marker); os.IsNotExist(err) {
					if err := os.WriteFile(marker, []byte(call[0]), 0600); err != nil {
						panic(err)
					}
					orchestrate(call...)
				}
			}
		}
		appendRow("assistant", "DIRECTOR_DEMO_OK")
		above = "● DIRECTOR_DEMO_OK"
		paint(above, "")
		hook("Stop", "DIRECTOR_DEMO_OK")
	}
}
