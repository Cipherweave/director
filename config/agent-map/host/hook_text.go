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

// goesOn is what runs on in Claude after its turn: its own programs and timers
// (code.claude.com/docs/en/hooks, "Stop input"). A reloaded chat is told what ended with the old one.
func goesOn(raw map[string]any) []map[string]string {
	list := []map[string]string{}
	add := func(key, kind, name, text, other string) {
		rows, _ := raw[key].([]any)
		for _, r := range rows {
			row, _ := r.(map[string]any)
			value := atMost(row[text], 400)
			if value == "" {
				value = atMost(row[other], 400)
			}
			if title := atMost(row[name], 200); len(list) < 24 && title+value != "" {
				list = append(list, map[string]string{"kind": kind, "name": title, "text": value})
			}
		}
	}
	add("background_tasks", "program", "description", "command", "type")
	add("session_crons", "timer", "schedule", "prompt", "id")
	return list
}

func atMost(value any, most int) string {
	text, _ := value.(string)
	if r := []rune(text); len(r) > most {
		return string(r[:most]) + "…"
	}
	return text
}

func hookFields(raw map[string]any) map[string]any {
	event := map[string]any{}
	if raw["hook_event_name"] == "Stop" {
		if tasks, ok := raw["background_tasks"].([]any); ok {
			event["background_count"] = len(tasks)
		}
	}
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
	if raw["hook_event_name"] == "Stop" {
		if list := goesOn(raw); len(list) > 0 {
			event["running"] = list
		}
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
