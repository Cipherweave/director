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

func TestLongPromptNamesTheMessageItIs(t *testing.T) {
	long := strings.Repeat("a long line\n", 5000)
	tag := "<cross-session-message from-name=\"Maya\">\nFrom the Director you report to (message 0a1b2c3d):\n" + long
	for prompt, want := range map[string]any{
		tag: "0a1b2c3d",
		"Another Claude session sent a message:\n" + tag: "0a1b2c3d",
		long + tag: nil,
		long:       nil,
	} {
		data, err := hookData(map[string]any{}, prompt)
		var got map[string]any
		if err != nil || json.Unmarshal(data, &got) != nil || got["prompt_omitted"] != true || got["prompt_message"] != want {
			t.Errorf("%.40q: %v", prompt, got["prompt_message"])
		}
	}
}
