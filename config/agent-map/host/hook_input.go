package main

import "strings"

func hookInput(raw, args map[string]any) map[string]any {
	safe := map[string]any{}
	for _, k := range []string{"plan", "todos"} {
		if rows, ok := args[k].([]any); ok {
			var tasks []map[string]string
			for _, row := range rows {
				t, _ := row.(map[string]any)
				item := map[string]string{}
				for _, field := range []string{"content", "step", "status"} {
					if value, ok := t[field].(string); ok && len(value) <= 2000 {
						item[field] = value
					}
				}
				tasks = append(tasks, item)
			}
			safe[k] = tasks
		}
	}
	// What the map needs to name a helper and say what a step does. Never the prompt.
	for _, k := range []string{"description", "subagent_type", "name", "model", "path", "pattern", "query", "url", "skill"} {
		if value, ok := args[k].(string); ok && len(value) <= 400 {
			safe[k] = value
		}
	}
	// Keep only the task title or the first line, never the rest of the brief.
	if description, _ := safe["description"].(string); strings.TrimSpace(description) == "" && raw["tool_name"] != "Bash" {
		fields := []string{"prompt"}
		switch raw["tool_name"] {
		case "spawn_agent", "spawnAgent", "collaboration.spawn_agent":
			fields = []string{"task_name", "message", "prompt"}
			if kind, ok := args["agent_type"].(string); ok {
				safe["subagent_type"] = head(kind, 80)
			}
		}
		for _, field := range fields {
			if value, ok := args[field].(string); ok && strings.TrimSpace(value) != "" {
				first, _, _ := strings.Cut(strings.TrimSpace(value), "\n")
				safe["task"] = head(first, 80)
				break
			}
		}
	}
	if value, ok := args["run_in_background"].(bool); ok {
		safe["run_in_background"] = value
	}
	// The session's own command, for its Chat row only; a sub agent's stays out.
	if value, ok := args["command"].(string); ok && raw["agent_id"] == nil {
		safe["command"] = head(value, 2000)
	}
	for _, k := range []string{"file_path", "notebook_path"} {
		if value, ok := args[k].(string); ok && len(value) <= 4096 {
			safe[k] = value
		}
	}
	if files := patched(args); len(files) > 0 {
		safe["files"] = files
	}
	return safe
}
