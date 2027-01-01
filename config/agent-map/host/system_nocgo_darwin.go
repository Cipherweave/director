//go:build darwin && !cgo

package main

import (
	"os/exec"
	"strconv"
	"strings"
)

func processField(pid int, field string) string {
	out, _ := exec.Command("/bin/ps", "-p", strconv.Itoa(pid), "-o", field+"=").Output()
	return strings.TrimSpace(string(out))
}
func program(pid int) string { return processField(pid, "comm") }
func outputFile(int) string  { return "" }
func usage(pid int) (uint64, uint64, bool) {
	rss, err := strconv.ParseUint(processField(pid, "rss"), 10, 64)
	return rss * 1024, 0, err == nil
}

// slowDisk needs the system's own call: without it only the processor share is lowered.
func slowDisk() {}
