package main

import (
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
