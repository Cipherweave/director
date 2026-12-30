package main

import (
	"encoding/json"
	"io"
	"os"
	"time"
)

const rowsWait = 100 * time.Millisecond
const finishWait = 10 * time.Second

func handFinish() {
	timer := time.AfterFunc(finishWait, func() { os.Exit(0) })
	defer timer.Stop()
	var raw map[string]any
	if json.NewDecoder(io.LimitReader(os.Stdin, 8<<20)).Decode(&raw) != nil ||
		raw["hook_event_name"] != "Stop" || raw["agent_id"] != nil {
		return
	}
	event := hookFields(raw)
	// Their number is enough here; the observing hook names them.
	delete(event, "running")
	data, err := json.Marshal(event)
	if err == nil {
		writeRowsReply(timer, "Stop", callLine(data, "finish"))
	}
}

// A quiet exit is the empty hook response, including when Director or the owner stopped.
func handRows() {
	timer := time.AfterFunc(rowsWait, func() { os.Exit(0) })
	defer timer.Stop()
	var input struct {
		Event string  `json:"hook_event_name"`
		Child *string `json:"agent_id"`
	}
	if json.NewDecoder(io.LimitReader(os.Stdin, 8<<20)).Decode(&input) != nil || input.Child != nil {
		return
	}
	if !rowsEvent(input.Event) {
		return
	}
	data, err := json.Marshal(map[string]string{"hook_event_name": input.Event})
	if err != nil {
		return
	}
	writeRowsReply(timer, input.Event, callLine(data, "rows"))
}

func rowsEvent(event string) bool {
	return event == "UserPromptSubmit" || event == "PostToolUse"
}

func writeRowsReply(timer *time.Timer, event string, line []byte) {
	var conn io.ReadWriteCloser
	var err error
	if os.Getenv("DIRECTOR_RELAY") != "" {
		conn, err = dialRelay()
	} else {
		conn, err = connect(os.Getenv("DIRECTOR_SOCKET"))
	}
	if err != nil {
		return
	}
	defer conn.Close()
	if _, err := conn.Write(line); err != nil {
		return
	}
	var reply struct {
		Ok     bool
		Result string
	}
	if json.NewDecoder(io.LimitReader(conn, 128<<10)).Decode(&reply) != nil || !reply.Ok {
		return
	}
	if reply.Result != "" && timer.Stop() {
		if event == "Stop" {
			_ = json.NewEncoder(os.Stdout).Encode(map[string]string{"decision": "block", "reason": reply.Result})
			return
		}
		output := map[string]any{"hookSpecificOutput": map[string]string{"hookEventName": event, "additionalContext": reply.Result}}
		_ = json.NewEncoder(os.Stdout).Encode(output)
	}
}
