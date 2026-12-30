package main

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestLongMultilingualPrompt(t *testing.T) {
	event := map[string]any{"hook_event_name": "UserPromptSubmit"}
	prompt := strings.Repeat("日本語", 2500)
	data, err := hookData(event, prompt)
	var decoded map[string]any
	if err != nil || json.Unmarshal(data, &decoded) != nil || decoded["prompt"] != prompt {
		t.Fatal("hook lost a 7,500-character prompt")
	}
	data, err = hookData(event, strings.Repeat("語", 20000))
	decoded = nil
	if err != nil || json.Unmarshal(data, &decoded) != nil || decoded["prompt"] != nil || decoded["prompt_omitted"] != true {
		t.Fatal("oversized prompt must be marked without sending its text")
	}
}

func TestLongAnswerSaysHowLongItIs(t *testing.T) {
	for text, want := range map[string]any{strings.Repeat("ü", 8000): nil, strings.Repeat("ü", 8001): 16002} {
		got := hookFields(map[string]any{"hook_event_name": "Stop", "last_assistant_message": text})
		if got["answer_bytes"] != want || (got["last_assistant_message"] == nil) != (want != nil) {
			t.Errorf("%d bytes: %v", len(text), got["answer_bytes"])
		}
	}
}

// Whether Remote Control is on goes to the map; the ID of that session never does.
func TestRemoteControlGoesOnAsYesOnly(t *testing.T) {
	for mark, want := range map[any]any{true: true, nil: nil, "session_01": nil} {
		got := hookFields(map[string]any{"hook_event_name": "Stop", "director_phone": mark})
		if got["phone"] != want || got["director_phone"] != nil {
			t.Errorf("%v: %v", mark, got)
		}
	}
}

func TestLongPromptThatNobodyTypedSaysSo(t *testing.T) {
	long := strings.Repeat("a long line\n", 5000)
	tag := "<cross-session-message from=\"uds:/run/1.sock\" from-name=\"Maya\">\n" + long
	for prompt, want := range map[string]any{
		tag: true,
		"Another Claude session sent a message:\n" + tag: true,
		long + tag: nil,
		long:       nil,
	} {
		data, err := hookData(map[string]any{}, prompt)
		var got map[string]any
		if err != nil || json.Unmarshal(data, &got) != nil || got["prompt_omitted"] != true || got["prompt_other"] != want {
			t.Errorf("%.40q: %v", prompt, got["prompt_other"])
		}
	}
}

func TestStopBackgroundCount(t *testing.T) {
	got := hookFields(map[string]any{
		"hook_event_name": "Stop",
		"background_tasks": []any{
			map[string]any{"type": "shell", "command": "private"},
			map[string]any{"type": "monitor", "command": "private"},
		},
	})
	if got["background_count"] != 2 || got["background_tasks"] != nil {
		t.Fatalf("Stop must carry a count only: %v", got)
	}
}
