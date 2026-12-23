//go:build !windows

package main

import (
	"io"
	"os"
	"path/filepath"
	"sort"
	"strings"
)

// A process the session started that outlived one check: the map shows the long lived ones.
type job struct {
	PID   int    `json:"pid"`
	PPID  int    `json:"ppid"`
	Start uint64 `json:"start"`
	Cmd   string `json:"cmd"`
	Top   bool   `json:"top,omitempty"`
	Child bool   `json:"child,omitempty"`
	Line  string `json:"line,omitempty"`
}

func clip(s string, limit int) string {
	if len(s) > limit {
		s = s[:limit]
	}
	return strings.ToValidUTF8(s, "")
}

// words is a command line as one readable line.
func words(parts []string) string {
	for i, part := range parts {
		// A tool's shell carries a long wrapper first: what matters is what it evaluates, at the end.
		if at := strings.LastIndex(part, " eval '"); len(part) > 240 && at >= 0 {
			part = part[at+1:]
		}
		if strings.ContainsAny(part, " \t\n") {
			parts[i] = `"` + strings.NewReplacer(`"`, "'", "\n", " ", "\t", " ").Replace(clip(part, 240)) + `"`
		}
	}
	return clip(strings.Join(parts, " "), 480)
}

// lastWords is the last line of an ordinary file that says something.
func lastWords(path string) string {
	file, err := os.Open(path)
	if err != nil {
		return ""
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil || !info.Mode().IsRegular() || info.Size() == 0 {
		return ""
	}
	buf := make([]byte, min(info.Size(), 4096))
	if _, err := file.ReadAt(buf, info.Size()-int64(len(buf))); err != nil && err != io.EOF {
		return ""
	}
	rows := strings.Split(strings.ReplaceAll(string(buf), "\r", "\n"), "\n")
	for i := len(rows) - 1; i >= 0; i-- {
		text := strings.Map(func(r rune) rune {
			if r < 32 || r == 127 {
				return -1
			}
			return r
		}, strings.ToValidUTF8(rows[i], ""))
		if text = strings.TrimSpace(text); text != "" {
			return clip(text, 200)
		}
	}
	return ""
}

// The waiter for news (wait.go) is Director's own, not work of the agent: never counted or listed.
func waiter(pid int) bool { return isWaiter(arguments(pid)) }

// Exactly the hook's own command, run directly or by the shell Claude starts hooks with: a command
// of the agent that only mentions it is counted like any other.
func isWaiter(args []string) bool {
	if len(args) == 3 && args[1] == "-c" {
		return args[2] == "director --director-hook wait"
	}
	return len(args) == 3 && filepath.Base(args[0]) == "director" && args[1] == "--director-hook" && args[2] == "wait"
}

// Everything below this helper, the program itself left out. Orphans arrive here by subreaping,
// so a task that detached from the program is still found, with this helper as its parent.
func scan(program int, seen map[int]uint64, lines map[int]string, read bool) ([]job, map[int]uint64) {
	self := os.Getpid()
	next := map[int]uint64{}
	list := []job{}
	queue := [][2]int{}
	for _, c := range children(self) {
		queue = append(queue, [2]int{c, self})
	}
	for len(queue) > 0 && len(next) < 512 {
		pid, parent := queue[0][0], queue[0][1]
		queue = queue[1:]
		start, ok := birth(pid)
		if _, again := next[pid]; !ok || again {
			continue
		}
		next[pid] = start
		for _, c := range children(pid) {
			queue = append(queue, [2]int{c, pid})
		}
		// One earlier sighting: the short commands of ordinary tool use never get listed.
		if old, found := seen[pid]; pid == program || waiter(pid) || !found || old != start || len(list) >= 64 {
			continue
		}
		cmd := commandLine(pid)
		if cmd == "" {
			continue
		}
		if read {
			lines[pid] = lastLine(pid)
		}
		list = append(list, job{PID: pid, PPID: parent, Start: start, Cmd: cmd, Top: parent == self, Child: parent == program, Line: lines[pid]})
	}
	for pid := range lines {
		if _, found := next[pid]; !found {
			delete(lines, pid)
		}
	}
	sort.Slice(list, func(a, b int) bool { return list[a].PID < list[b].PID })
	return list, next
}
