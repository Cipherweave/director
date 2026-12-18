// Director's private command and per-session process owner.
package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"syscall"
	"time"
)

func diagnostic(stage string, err error) bool {
	var code syscall.Errno
	errors.As(err, &code)
	fmt.Fprintf(os.Stderr, "helper: %s (%d)\n", stage, code)
	return false
}

func main() {
	args := os.Args[1:]
	if len(args) >= 3 && args[0] == "--host" {
		if run(args[1], args[2:]) {
			return
		}
		os.Exit(1)
	}
	time.AfterFunc(15*time.Second, func() { os.Exit(1) })
	c, err := connect(os.Getenv("DIRECTOR_SOCKET"))
	if err == nil {
		defer c.Close()
		hook := len(args) == 1 && args[0] == "--director-hook"
		if hook {
			var raw map[string]any
			if json.NewDecoder(io.LimitReader(os.Stdin, 8<<20)).Decode(&raw) != nil {
				return
			}
			event := map[string]any{}
			if raw["hook_event_name"] == nil {
				if context, ok := raw["context_window"].(map[string]any); ok {
					event["hook_event_name"] = "StatusLine"
					if used, ok := context["used_percentage"].(float64); ok && used >= 0 && used <= 100 {
						event["context"] = used
					}
				}
			}
			for _, k := range []string{"session_id", "hook_event_name", "transcript_path", "tool_name", "tool_use_id", "turn_id", "notification_type", "event_id", "prompt", "last_assistant_message", "agent_id", "agent_type", "source", "model"} {
				if value, ok := raw[k].(string); ok && len(value) <= 16000 {
					event[k] = value
				}
			}
			if rows, ok := raw["mcp_servers"].([]any); ok && len(rows) <= 128 {
				servers := make([]map[string]string, 0, len(rows))
				for _, row := range rows {
					item, _ := row.(map[string]any)
					name, _ := item["name"].(string)
					status, _ := item["status"].(string)
					if name == "" || len(name) > 128 || len(status) > 64 {
						break
					}
					servers = append(servers, map[string]string{"name": name, "status": status})
				}
				if len(servers) == len(rows) {
					event["mcp_servers"] = servers
				}
			}
			if args, ok := raw["tool_input"].(map[string]any); ok {
				safe := map[string]any{}
				for _, k := range []string{"plan", "todos"} {
					if rows, ok := args[k].([]any); ok {
						var tasks []map[string]string
						for _, row := range rows {
							t, _ := row.(map[string]any)
							item := map[string]string{}
							for _, field := range []string{"content", "step", "status"} {
								if value, ok := t[field].(string); ok && len(value) <= 2000 {
									item[field] = value
								}
							}
							tasks = append(tasks, item)
						}
						safe[k] = tasks
					}
				}
				event["tool_input"] = safe
			}
			data, err := json.Marshal(event)
			if err != nil || len(data) > 48000 {
				return
			}
			args = append(args, string(data))
		}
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

type terminalFrame struct {
	Data       string
	Rows, Cols uint16
}

var frames = make(chan terminalFrame, 1)
var first terminalFrame

func initialSize(mode string) (uint16, uint16) {
	if mode == "pty" {
		return 150, 90
	}
	go func() {
		defer close(frames)
		dec := json.NewDecoder(os.Stdin)
		for {
			var frame terminalFrame
			if dec.Decode(&frame) != nil {
				return
			}
			frames <- frame
		}
	}()
	// A background session may have no visible terminal to measure.
	select {
	case first = <-frames:
		if first.Rows > 0 && first.Cols > 0 && first.Rows <= 600 && first.Cols <= 600 {
			return first.Cols, first.Rows
		}
	case <-time.After(1500 * time.Millisecond):
	}
	return 80, 24
}

func forward(input *os.File, mode string, resize func(uint16, uint16) error) <-chan struct{} {
	done := make(chan struct{})
	go func() {
		if mode == "shell" || mode == "interactive" {
			if first.Data != "" {
				io.WriteString(input, first.Data)
			}
			for frame := range frames {
				if frame.Rows > 0 && frame.Cols > 0 {
					resize(frame.Rows, frame.Cols)
				}
				if len(frame.Data) > 0 {
					if _, err := io.WriteString(input, frame.Data); err != nil {
						break
					}
				}
			}
		} else {
			io.Copy(input, os.Stdin)
		}
		input.Close()
		if mode != "list" {
			close(done)
		}
	}()
	return done
}
