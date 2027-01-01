//go:build !windows

package main

import (
	"os"
	"slices"

	"director/host/keeper"
)

// above lists the programs between this step and its chat's own. Alone: the chat's program is not
// among them, so nobody of it waits. An orphan is a child of the host, as the program itself is,
// but the program was there first.
func above() (links []link, alone bool) {
	for pid := os.Getppid(); pid > 1 && len(links) < 64; {
		at, ok := birth(pid)
		if !ok {
			return links, true
		}
		if args := arguments(pid); len(args) > 1 && args[1] == "--host" {
			return links, len(links) == 0 || firstOf(pid) != links[len(links)-1].pid
		}
		links = append(links, link{pid, at})
		pid = parentOf(pid)
	}
	return links, true
}

// firstOf is the oldest program a host started, its own helpers left out.
func firstOf(host int) (first int) {
	var oldest uint64
	for _, pid := range children(host) {
		at, ok := birth(pid)
		// The link to Windows is a program of the host as well.
		if ok && (first == 0 || at < oldest) && program(pid) != program(os.Getpid()) && !slices.Contains(arguments(pid), keeper.FolderProxyMode) {
			first, oldest = pid, at
		}
	}
	return first
}
