package main

import (
	"bytes"
	"encoding/json"
	"strings"
	"testing"
)

func TestOrchestrationMCPDoesNotRunShellCommands(t *testing.T) {
	request := []byte(`{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"orchestration","arguments":{"args":["heavy","--","sh","-c","echo outside-sandbox"]}}}`)
	reply := orchestrationReply("must-not-run", request)
	result, ok := reply["result"].(map[string]any)
	if !ok || result["isError"] != true {
		t.Fatal("shell execution was not rejected")
	}
	body, err := json.Marshal(result)
	if err != nil || !strings.Contains(string(body), "through your terminal with its normal permissions") {
		t.Fatalf("request reached the executable instead of the sandbox boundary: %s", body)
	}
}

// A line too long for the server to read still gets an answer, not a silent stop.
func TestOverLongMCPLineGetsAnAnswer(t *testing.T) {
	line := `{"jsonrpc":"2.0","id":7,"method":"tools/call","params":{"name":"orchestration","arguments":{"args":["manager-start","` +
		strings.Repeat("y", mcpLineMost+1024) + `"]}}}` + "\n"
	var out bytes.Buffer
	runMCP(strings.NewReader(line), &out, "must-not-run")
	if !strings.Contains(out.String(), "more than 4096 KB; the most is 112 KB") {
		t.Fatalf("no answer to an over-long line: %q", out.String())
	}
}
