package main

import (
	"context"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

// Codex may hand its work to a background server it shares with every other terminal. The hooks of
// this one session would then run there, without the session's own environment, and the Director
// would hear nothing. A Codex that knows the switch is started without that server.
func alone(args []string) []string {
	for i := 0; i < len(args) && i < 2; i++ {
		name := strings.ToLower(filepath.Base(strings.ReplaceAll(args[i], "\\", "/")))
		if name = strings.TrimSuffix(name, filepath.Ext(name)); name != "codex" {
			continue
		}
		ctx, stop := context.WithTimeout(context.Background(), 4*time.Second)
		defer stop()
		help := exec.CommandContext(ctx, args[0], append(append([]string{}, args[1:i+1]...), "--help")...)
		quiet(help)
		out, err := help.Output()
		if err != nil || !strings.Contains(string(out), "--no-daemon") {
			return args
		}
		return append(append(append([]string{}, args[:i+1]...), "--no-daemon"), args[i+1:]...)
	}
	return args
}
