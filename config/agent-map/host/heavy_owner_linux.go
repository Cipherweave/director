package main

import (
	"bytes"
	"fmt"
	"os"
	"strconv"
	"strings"
)

func parentOf(pid int) int {
	b, _ := os.ReadFile(fmt.Sprintf("/proc/%d/stat", pid))
	// The name in brackets may hold spaces or brackets: read after the last one.
	f := strings.Fields(string(b[bytes.LastIndexByte(b, ')')+1:]))
	if len(f) < 2 {
		return 0
	}
	n, _ := strconv.Atoi(f[1])
	return n
}

func ownLog() string {
	if info, err := os.Stdout.Stat(); err != nil || !info.Mode().IsRegular() {
		return ""
	}
	path, _ := os.Readlink("/proc/self/fd/1")
	if _, err := os.Stat(path); err != nil {
		return "" // Removed already.
	}
	return path
}
