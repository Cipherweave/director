package main

import (
	"crypto/sha256"
	"encoding/hex"
	"strings"
	"testing"
)

func TestStopCarriesFullTimerAndWatch(t *testing.T) {
	prompt := strings.Repeat("t", 1500)
	command := "tail -f watch.log\n# " + strings.Repeat("w", 1500)
	raw := map[string]any{
		"session_crons":    []any{map[string]any{"id": "timer-id", "schedule": "0 9 * * *", "prompt": prompt}},
		"background_tasks": []any{map[string]any{"task_id": "watch-id", "description": "Watch", "command": command}},
	}
	got := goesOn(raw)
	if len(got) != 2 || got[0]["text"] != command || got[1]["text"] != prompt {
		t.Fatal("Stop did not carry the full timer and watch text")
	}
}

func TestStopUsesReferenceForLargeWatchAndKeepsTimer(t *testing.T) {
	command := strings.Repeat("w", 20000)
	prompt := strings.Repeat("é", 1500)
	raw := map[string]any{
		"hook_event_name":  "Stop",
		"session_crons":    []any{map[string]any{"id": "timer-id", "schedule": "0 9 * * *", "prompt": prompt}},
		"background_tasks": []any{map[string]any{"id": "watch-id", "description": "Watch", "command": command}},
	}
	got := goesOn(raw)
	sum := sha256.Sum256([]byte(command))
	if len(got) != 2 || got[0]["id"] != "watch-id" || got[0]["digest"] != hex.EncodeToString(sum[:]) || got[1]["text"] != prompt {
		t.Fatal("Stop did not preserve the watch reference and full timer")
	}
	if wire := hookLine(raw); len(wire) == 0 || len(wire) > relayMostBytes {
		t.Fatal("Stop does not fit the existing wire limit")
	}
}
