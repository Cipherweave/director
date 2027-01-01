package main

import (
	"strings"

	"director/host/keeper"
)

// Which processes of a session on Windows are no work of the agent: the program's own launchers, a
// tool server it keeps for itself (Director's own among them) with what that server starts, its code
// host, and consoles. Anything under a command shell is the agent's work, whatever it is called: a reload must never end one.
type process struct {
	pid, parent uint32
	image, line string
}

func shellImage(image string) bool {
	switch strings.ToLower(image) {
	case "bash.exe", "sh.exe", "powershell.exe", "pwsh.exe":
		return true
	}
	return false
}

// The program's own command line names its tool servers, also on the launchers before it.
func itself(p process) bool {
	line := strings.ToLower(p.line)
	return strings.Contains(line, "--mcp-config") || strings.Contains(line, "mcp_servers")
}

func toolServer(p process) bool {
	if itself(p) {
		return false
	}
	return strings.EqualFold(p.image, "codex-code-mode-host.exe") || strings.Contains(strings.ToLower(p.line), "mcp")
}

// toolProcesses counts those below the program.
func toolProcesses(rows []process, program uint32) int {
	byPID := map[uint32]process{}
	for _, p := range rows {
		byPID[p.pid] = p
	}
	found := 0
	for _, p := range rows {
		if p.pid == program {
			continue
		}
		if strings.EqualFold(p.image, "conhost.exe") || strings.Contains(p.line, keeper.WindowsGateMode) {
			found++
			continue
		}
		// From this process up to the program: the highest shell or tool server decides.
		tool := false
		for at, ok, n := p, true, 0; ok && at.pid != program && n < 64; n++ {
			if shellImage(at.image) {
				tool = false
			} else if toolServer(at) {
				tool = true
			}
			at, ok = byPID[at.parent]
		}
		if tool || itself(p) && !underShell(p, byPID, program) {
			found++
		}
	}
	return found
}

func underShell(p process, byPID map[uint32]process, program uint32) bool {
	for at, ok, n := byPID[p.parent], true, 0; ok && at.pid != program && n < 64; n++ {
		if shellImage(at.image) {
			return true
		}
		at, ok = byPID[at.parent]
	}
	return false
}
