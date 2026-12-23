package main

import "os"

func parentOf(pid int) int {
	kin.Lock()
	defer kin.Unlock()
	kin.look(false)
	return kin.rows[pid].parent
}

func ownLog() string { return outputFile(os.Getpid()) }
