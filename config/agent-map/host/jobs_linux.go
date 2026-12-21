package main

import (
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
)

func children(pid int) []int {
	files, _ := filepath.Glob(fmt.Sprintf("/proc/%d/task/*/children", pid))
	var ids []int
	for _, name := range files {
		b, _ := os.ReadFile(name)
		for _, s := range strings.Fields(string(b)) {
			if n, e := strconv.Atoi(s); e == nil && n > 1 {
				ids = append(ids, n)
			}
		}
	}
	return ids
}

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

// The start time tells a reused process number from the same process.
func birth(pid int) (uint64, bool) {
	start, state := born(pid)
	return start, state != "" && state != "Z"
}

func born(pid int) (start uint64, state string) {
	b, err := os.ReadFile(fmt.Sprintf("/proc/%d/stat", pid))
	if err != nil {
		return 0, ""
	}
	// The name in brackets may hold spaces or brackets: read after the last one.
	f := strings.Fields(string(b[strings.LastIndexByte(string(b), ')')+1:]))
	if len(f) < 20 {
		return 0, ""
	}
	if start, err = strconv.ParseUint(f[19], 10, 64); err != nil {
		return 0, ""
	}
	return start, f[0]
}

func clip(s string, limit int) string {
	if len(s) > limit {
		s = s[:limit]
	}
	return strings.ToValidUTF8(s, "")
}

func commandLine(pid int) string {
	b, _ := os.ReadFile(fmt.Sprintf("/proc/%d/cmdline", pid))
	parts := strings.Split(strings.TrimRight(string(b), "\x00"), "\x00")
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

// The last line a detached task wrote, when its output goes to an ordinary file.
func lastLine(pid int) string {
	path, err := os.Readlink(fmt.Sprintf("/proc/%d/fd/1", pid))
	if err != nil || !filepath.IsAbs(path) || strings.HasPrefix(path, "/dev/") || strings.HasPrefix(path, "/proc/") {
		return ""
	}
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
		if old, found := seen[pid]; pid == program || !found || old != start || len(list) >= 64 {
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

// The program whose end is still to be told; 0 when there is none.
