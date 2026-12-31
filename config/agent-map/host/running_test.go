package main

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestStopNamesWhatStillRuns(t *testing.T) {
	var raw map[string]any
	if err := json.Unmarshal([]byte(`{"hook_event_name":"Stop","session_id":"s",
		"background_tasks":[{"id":"b1","type":"shell","status":"running","description":"Watch the log","command":"tail -f log"},
			{"id":"b2","type":"subagent","status":"running","description":"Look it up"}],
		"session_crons":[{"id":"c1","schedule":"7 * * * *","recurring":true,"prompt":"`+strings.Repeat("é", 900)+`"}]}`), &raw); err != nil {
		t.Fatal(err)
	}
	list, _ := hookFields(raw)["running"].([]map[string]string)
	if len(list) != 3 {
		t.Fatalf("%v", list)
	}
	if list[0]["name"] != "Watch the log" || list[0]["text"] != "tail -f log" || list[1]["text"] != "subagent" {
		t.Fatalf("%v", list)
	}
	if list[2]["kind"] != "timer" || list[2]["name"] != "7 * * * *" || list[2]["text"] != strings.Repeat("é", 900) {
		t.Fatalf("%v", list[2])
	}
	raw["hook_event_name"] = "PostToolUse"
	if hookFields(raw)["running"] != nil {
		t.Fatal("only the end of a turn says it")
	}
	if hookFields(map[string]any{"hook_event_name": "Stop", "background_tasks": "x"})["running"] != nil {
		t.Fatal("a wrong shape is nothing")
	}
}
