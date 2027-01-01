package main

import (
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"

	"director/host/keeper"
)

func children(pid int) []int {
	tasks := fmt.Sprintf("/proc/%d/task", pid)
	threads, _ := os.ReadDir(tasks)
	var ids []int
	for _, thread := range threads {
		b, _ := os.ReadFile(filepath.Join(tasks, thread.Name(), "children"))
		for _, s := range strings.Fields(string(b)) {
			if n, e := strconv.Atoi(s); e == nil && n > 1 {
				ids = append(ids, n)
			}
		}
	}
	return ids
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

func commandLine(pid int) string {
	return words(arguments(pid))
}

func arguments(pid int) []string {
	b, _ := os.ReadFile(fmt.Sprintf("/proc/%d/cmdline", pid))
	return strings.Split(strings.TrimRight(string(b), "\x00"), "\x00")
}

// The last line a detached task wrote, when its output goes to an ordinary file.
func lastLine(pid int) string {
	path, err := os.Readlink(fmt.Sprintf("/proc/%d/fd/1", pid))
	if err != nil || !filepath.IsAbs(path) || strings.HasPrefix(path, "/dev/") || strings.HasPrefix(path, "/proc/") {
		return ""
	}
	return lastWords(path)
}

// commands counts the program's own children that do work for it. A child on the program's very
// input and output is the program itself behind a launcher (Codex), so its children count instead.
// One it talks with over pipes of their own is a tool server it keeps (Director's own among them),
// there while it rests too. A command writes to a file or reads nothing, so it stays counted.
func commands(program int) int {
	in, out := stream(program, 0), stream(program, 1)
	found := 0
	for _, pid := range children(program) {
		switch a, b := stream(pid, 0), stream(pid, 1); {
		case a != "" && a == in && b == out:
			found += commands(pid)
		case !piped(a) || !piped(b):
			found++
		}
	}
	return found
}

func stream(pid, fd int) string {
	to, _ := os.Readlink(fmt.Sprintf("/proc/%d/fd/%d", pid, fd))
	return to
}

func piped(to string) bool {
	return strings.HasPrefix(to, "socket:") || strings.HasPrefix(to, "pipe:")
}

// orphans are the programs that came to this helper when what had begun them ended.
func orphans(int) []int { return keeper.Orphans() }
