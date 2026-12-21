package main

import "strings"

// The files a patch of Codex changes, read before the patch itself is cut short.
func patched(args map[string]any) (files []string) {
	for _, k := range []string{"command", "input", "patch"} {
		text, _ := args[k].(string)
		if !strings.Contains(text, "*** Begin Patch") {
			continue
		}
		for _, line := range strings.Split(text, "\n") {
			for _, mark := range []string{"*** Update File: ", "*** Add File: ", "*** Delete File: ", "*** Move to: "} {
				name, ok := strings.CutPrefix(line, mark)
				if name = strings.TrimSpace(name); ok && name != "" && len(name) <= 4096 && len(files) < 200 {
					files = append(files, name)
				}
			}
		}
	}
	return
}
