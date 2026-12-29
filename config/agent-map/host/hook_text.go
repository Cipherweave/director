package main

import (
	"encoding/json"
	"regexp"
	"unicode/utf8"
)

// others knows a message that nobody typed: the same rule as brought() in writer.ts.
var others = regexp.MustCompile(`^\s*(?:Another Claude session sent a message:\s*)?<cross-session-message\s`)

func hookData(event map[string]any, raw any) ([]byte, error) {
	if prompt, ok := raw.(string); ok {
		delete(event, "prompt_omitted")
		if len(prompt) <= 48000 && utf8.RuneCountInString(prompt) <= 16000 {
			event["prompt"] = prompt
			data, err := json.Marshal(event)
			// The event is itself a JSON string in the socket request.
			encoded, _ := json.Marshal(string(data))
			if err != nil || (len(data) <= 48000 && len(encoded) <= 64000) {
				return data, err
			}
		}
		delete(event, "prompt")
		event["prompt_omitted"] = true
		if others.MatchString(prompt) {
			event["prompt_other"] = true
		}
	}
	return json.Marshal(event)
}

func hookFields(raw map[string]any) map[string]any {
	event := map[string]any{}
	if raw["director_at"] != nil {
		event["at"] = raw["director_at"]
	}
	if raw["director_phone"] == true {
		event["phone"] = true
	}
	if raw["hook_event_name"] == nil {
		if context, ok := raw["context_window"].(map[string]any); ok {
			event["hook_event_name"] = "StatusLine"
			if used, ok := context["used_percentage"].(float64); ok && used >= 0 && used <= 100 {
				event["context"] = used
			}
		}
	}
	// Claude's own 5 hour and 7 day usage, numbers only, so the limits stay fresh while agents work.
	if limits, ok := raw["rate_limits"].(map[string]any); ok {
		found := map[string]any{}
		for _, k := range []string{"five_hour", "seven_day"} {
			w, _ := limits[k].(map[string]any)
			used, a := w["used_percentage"].(float64)
			at, b := w["resets_at"].(float64)
			if a && b && used >= 0 && used <= 100 && at > 0 {
				found[k] = map[string]float64{"used_percentage": used, "resets_at": at}
			}
		}
		if len(found) > 0 {
			event["rate_limits"] = found
			if event["hook_event_name"] == nil {
				event["hook_event_name"] = "StatusLine"
			}
		}
	}
	for _, k := range []string{"session_id", "hook_event_name", "transcript_path", "tool_name", "tool_use_id", "turn_id", "notification_type", "event_id", "last_assistant_message", "agent_id", "agent_type", "source", "model"} {
		if value, ok := raw[k].(string); ok && len(value) <= 16000 {
			event[k] = value
		}
	}
	// Too long to go along: the app reads it in the saved chat, and knows it by its length.
	if value, ok := raw["last_assistant_message"].(string); ok && len(value) > 16000 {
		event["answer_bytes"] = len(value)
	}
	// Why a turn failed (usage limit, sign in). The error of a tool is its output: it stays out.
	if value, ok := raw["error"].(string); ok && raw["hook_event_name"] == "StopFailure" && len(value) <= 64 {
		event["error"] = value
	}
	if rows, ok := raw["mcp_servers"].([]any); ok && len(rows) <= 128 {
		servers := make([]map[string]string, 0, len(rows))
		for _, row := range rows {
			item, _ := row.(map[string]any)
			name, _ := item["name"].(string)
			status, _ := item["status"].(string)
			if name == "" || len(name) > 128 || len(status) > 64 {
				break
			}
			servers = append(servers, map[string]string{"name": name, "status": status})
		}
		if len(servers) == len(rows) {
			event["mcp_servers"] = servers
		}
	}
	if input, ok := raw["tool_input"].(map[string]any); ok {
		event["tool_input"] = hookInput(raw, input)
	}
	if raw["agent_id"] == nil {
		if out := toolOutput(raw["tool_response"]); out != "" {
			event["tool_output"] = tail(out, 4000)
		}
	}
	return event
}
