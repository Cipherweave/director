package main

import (
	"os"
	"strconv"
	"strings"
	"syscall"
)

func linuxMemory(text string) map[string]uint64 {
	m := map[string]uint64{}
	for _, line := range strings.Split(text, "\n") {
		f := strings.Fields(line)
		if len(f) == 3 && f[2] == "kB" {
			if n, e := strconv.ParseUint(f[1], 10, 53); e == nil {
				m[strings.TrimSuffix(f[0], ":")] = n * 1024
			}
		}
	}
	out := map[string]uint64{}
	for k, v := range map[string]string{"MemTotal": "total", "MemAvailable": "free", "MemFree": "unused"} {
		if n, ok := m[k]; ok {
			out[v] = n
		}
	}
	for _, k := range []string{"Buffers", "Cached", "Shmem", "SReclaimable"} {
		if _, ok := m[k]; !ok {
			return out
		}
	}
	sum := m["Buffers"] + m["Cached"] + m["SReclaimable"]
	if sum >= m["Shmem"] {
		out["cache"] = sum - m["Shmem"]
	}
	return out
}

func guestResources(seen map[int]uint64) map[string]any {
	data, _ := os.ReadFile("/proc/meminfo")
	ram := linuxMemory(string(data))
	var disk syscall.Statfs_t
	if syscall.Statfs("/", &disk) == nil && disk.Blocks >= disk.Bfree {
		ram["used"] = (disk.Blocks - disk.Bfree) * uint64(disk.Bsize)
	}
	rows := []map[string]int{}
	for pid := range seen {
		raw, _ := os.ReadFile("/proc/" + strconv.Itoa(pid) + "/statm")
		if f := strings.Fields(string(raw)); len(f) > 1 {
			if n, e := strconv.Atoi(f[1]); e == nil {
				rows = append(rows, map[string]int{"pid": pid, "memory": n * os.Getpagesize(), "cpu": 0})
			}
		}
	}
	return map[string]any{"ubuntu": ram, "processes": rows}
}
