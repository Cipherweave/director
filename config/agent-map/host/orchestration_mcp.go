package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"strings"
	"time"
)

// mcpLineMost is the longest request line the server reads. Above it the line cannot be read
// whole, so the server answers in words instead of stopping without a reply.
const mcpLineMost = 4 << 20

func orchestrationMCP(exe string) {
	if os.Getenv("DIRECTOR_CALLER") == "" || os.Getenv("DIRECTOR_SOCKET") == "" {
		// Said, not silent: the program that started this server keeps its error output in its log.
		fmt.Fprintln(os.Stderr, "director mcp: started without DIRECTOR_CALLER or DIRECTOR_SOCKET; the program did not pass Director's environment")
		return
	}
	runMCP(os.Stdin, os.Stdout, exe)
}

func runMCP(stdin io.Reader, stdout io.Writer, exe string) {
	in := bufio.NewScanner(stdin)
	in.Buffer(make([]byte, 4096), mcpLineMost)
	out := json.NewEncoder(stdout)
	for in.Scan() {
		reply := orchestrationReply(exe, in.Bytes())
		if reply != nil && out.Encode(reply) != nil {
			return
		}
	}
	if errors.Is(in.Err(), bufio.ErrTooLong) {
		// The request's id is lost with its line, so the answer carries none.
		out.Encode(mcpError(nil, -32600, fmt.Sprintf("This request is more than %d KB; the most is %d KB. Put the long text in a file and pass its path.",
			mcpLineMost/1024, requestMostBytes/1024)))
	}
}

func orchestrationReply(exe string, line []byte) map[string]any {
	var request struct {
		JSONRPC string
		ID      json.RawMessage
		Method  string
		Params  json.RawMessage
	}
	if !json.Valid(line) {
		return mcpError(nil, -32700, "Invalid JSON")
	}
	if json.Unmarshal(line, &request) != nil || request.JSONRPC != "2.0" || request.Method == "" {
		return mcpError(nil, -32600, "Invalid request")
	}
	if len(request.ID) == 0 {
		return nil
	}
	var params struct {
		ProtocolVersion string
		Name            string
		Arguments       map[string]json.RawMessage
	}
	if len(request.Params) != 0 && json.Unmarshal(request.Params, &params) != nil {
		return mcpError(request.ID, -32602, "Invalid parameters")
	}
	reply := map[string]any{"jsonrpc": "2.0", "id": request.ID}
	switch request.Method {
	case "initialize":
		version := params.ProtocolVersion
		switch version {
		case "2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25":
		default:
			version = "2025-11-25"
		}
		reply["result"] = map[string]any{
			"protocolVersion": version,
			"serverInfo":      map[string]string{"name": "Director", "version": "1.0.0"},
			"capabilities":    map[string]any{"tools": map[string]any{}},
			"instructions":    "Use orchestration for all Director team and checklist commands, including worker-start and manager-start. Pass the operation and each argument as separate strings. Start with [\"help\"]. Shell commands use the terminal with its normal permissions.",
		}
	case "ping":
		reply["result"] = map[string]any{}
	case "tools/list":
		reply["result"] = map[string]any{"tools": []any{map[string]any{
			"name":        "orchestration",
			"description": "Manage your Director team: the Director starts managers with manager-start, managers start helpers with worker-start, send tasks, read results with team, and update the checklist. Use help for arguments. This tool only runs Director operations.",
			"inputSchema": map[string]any{
				"type": "object", "required": []string{"args"}, "additionalProperties": false,
				"properties": map[string]any{"args": map[string]any{
					"type": "array", "minItems": 1, "items": map[string]string{"type": "string"},
				}},
			},
		}}}
	case "tools/call":
		if params.Name != "orchestration" {
			return mcpError(request.ID, -32602, "Unknown Director tool")
		}
		var values []*string
		if len(params.Arguments) != 1 || json.Unmarshal(params.Arguments["args"], &values) != nil || len(values) == 0 {
			return mcpError(request.ID, -32602, "Expected a nonempty array of strings")
		}
		args := make([]string, len(values))
		for i, value := range values {
			if value == nil {
				return mcpError(request.ID, -32602, "Expected string arguments")
			}
			args[i] = *value
		}
		reply["result"] = callOrchestration(exe, args)
	default:
		return mcpError(request.ID, -32601, "Unsupported method")
	}
	return reply
}

func mcpError(id json.RawMessage, code int, message string) map[string]any {
	return map[string]any{"jsonrpc": "2.0", "id": id, "error": map[string]any{"code": code, "message": message}}
}

func callOrchestration(exe string, args []string) map[string]any {
	text, failed := "Provide a Director orchestration operation and its arguments.", true
	if len(args) > 0 && args[0] == "heavy" {
		return map[string]any{
			"content": []any{map[string]string{"type": "text", "text": "Run heavy shell commands through your terminal with its normal permissions."}},
			"isError": true,
		}
	}
	nul := false
	for _, arg := range args {
		if strings.ContainsRune(arg, 0) {
			nul = true
			break
		}
	}
	if long := requestTooLong(args); long != "" && !nul {
		return map[string]any{
			"content": []any{map[string]string{"type": "text", "text": long}},
			"isError": true,
		}
	}
	if len(args) > 0 && len(args) <= 128 && !nul {
		// The CLI applies the live session's authorization, including across the Ubuntu bridge.
		ctx, cancel := context.WithTimeout(context.Background(), 16*time.Second)
		defer cancel()
		command := exec.CommandContext(ctx, exe, append([]string{"orchestration"}, args...)...)
		quiet(command)
		output, err := command.CombinedOutput()
		text, failed = strings.TrimSpace(string(output)), err != nil
		if failed && text == "" {
			text = "Director did not respond."
		}
	}
	return map[string]any{
		"content": []any{map[string]string{"type": "text", "text": text}},
		"isError": failed,
	}
}
