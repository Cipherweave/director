package main

import (
	"testing"

	"director/host/keeper"
)

func TestWindowsToolServersAreNotTasks(t *testing.T) {
	rows := []process{
		{10, 1, "claude.exe", "claude.exe -p"},
		{11, 10, "director.exe", `C:\app\bin\director.exe --director-mcp`},
		{12, 10, "conhost.exe", `\??\C:\Windows\system32\conhost.exe 0x4`},
		{13, 10, "cmd.exe", "cmd /c npx -y @upstash/context7-mcp"},
		{14, 13, "node.exe", "node context7"},
		{15, 10, "bash.exe", `bash.exe -c "npm run test:mcp"`},
		{16, 15, "node.exe", "node mcp-test.js"},
		{17, 10, "powershell.exe", "powershell -Command Start-Sleep 60 # mcp"},
	}
	if got := toolProcesses(rows, 10); got != 4 {
		t.Fatalf("%d processes left out, want the two tool servers, the console and the server's child", got)
	}
	// Codex through its launcher: neither the program's own processes nor its code host is a task.
	codex := []process{
		{20, 1, "cmd.exe", `cmd /c codex.cmd app-server -c mcp_servers.director_session={}`},
		{21, 20, "node.exe", `node codex.js app-server -c mcp_servers.director_session={}`},
		{22, 21, "codex.exe", `codex.exe app-server -c mcp_servers.director_session={}`},
		{23, 22, "codex-code-mode-host.exe", "codex-code-mode-host.exe"},
		{24, 22, "powershell.exe", "powershell -Command Start-Sleep 60"},
	}
	if got := toolProcesses(codex, 20); got != 3 {
		t.Fatalf("%d processes left out, want the launcher's two and the code host", got)
	}
}

// Beside a build on Windows stands the program that held it back until it was in its job.
func TestTheGateOfABuildIsNoWork(t *testing.T) {
	rows := []process{
		{10, 1, "claude.exe", "claude"},
		{11, 10, "bash.exe", "bash -c build"},
		{12, 11, "director.exe", "director orchestration heavy -- build"},
		{13, 12, "director.exe", "director " + keeper.WindowsGateMode + " 1 2 3 4 5 6"},
		{14, 13, "build.exe", "build"},
	}
	if got := toolProcesses(rows, 10); got != 1 {
		t.Fatalf("%d of these are no work, not only the gate", got)
	}
}
