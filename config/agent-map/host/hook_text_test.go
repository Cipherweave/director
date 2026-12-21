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
