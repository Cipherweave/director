package main

import (
	"os"
	"path/filepath"
	"slices"
	"testing"
)

func TestGuestProviderDiscovery(t *testing.T) {
	home := t.TempDir()
	old := filepath.Join(home, ".nvm", "versions", "node", "v9.9.9", "bin")
	previous := filepath.Join(home, ".nvm", "versions", "node", "v22.9.9", "bin")
	next := filepath.Join(home, ".nvm", "versions", "node", "v22.10.1", "bin")
	for _, dir := range []string{old, previous, next} {
		if err := os.MkdirAll(dir, 0700); err != nil {
			t.Fatal(err)
		}
	}
	foreign := filepath.Join(old, "orca")
	for _, path := range []string{foreign, filepath.Join(next, "claude"), filepath.Join(next, "orca")} {
		if err := os.WriteFile(path, []byte("#!/bin/sh\nexit 0\n"), 0700); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Symlink(foreign, filepath.Join(old, "claude")); err != nil {
		t.Fatal(err)
	}
	if got := guestPaths(home, ""); !slices.Equal(got, []string{next, previous, old}) {
		t.Fatalf("unexpected Node version order: %v", got)
	}
	if found := guestProgram("claude", guestPaths(home, old)); found != filepath.Join(next, "claude") {
		t.Fatalf("found %q instead of Claude in a mixed tools folder", found)
	}
}

func TestAgentKeepsWindowsFoldersLast(t *testing.T) {
	got := agentPath([]string{"/usr/bin"}, "/mnt/c/Windows:/usr/bin:/mnt/c/Tools")
	if !slices.Equal(got, []string{"/usr/bin", "/mnt/c/Windows", "/mnt/c/Tools"}) {
		t.Fatal(got)
	}
}
