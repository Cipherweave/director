package main

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestLongRequestGetsASizeMessageNotNotRunning(t *testing.T) {
	long := []string{"worker-start", "--spec", strings.Repeat("x", 200*1024)}
	if got := requestTooLong(long); !strings.HasPrefix(got, "This request is 201 KB; the most is 112 KB. Put the long text in a file") {
		t.Fatalf("unexpected message %q", got)
	}
	if got := requestTooLong([]string{"worker-start", strings.Repeat("x", requestMostBytes-20)}); got != "" {
		t.Fatalf("a request under the limit was refused: %q", got)
	}
}

func TestOrchestrationMCPSaysHowLongTheRequestIs(t *testing.T) {
	body, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": map[string]any{
		"name": "orchestration", "arguments": map[string]any{"args": []string{"manager-start", strings.Repeat("y", 150*1024)}}}})
	result := orchestrationReply("must-not-run", body)["result"].(map[string]any)
	text, _ := json.Marshal(result)
	if result["isError"] != true || !strings.Contains(string(text), "This request is 151 KB; the most is 112 KB") {
		t.Fatalf("no size message: %s", text)
	}
}
