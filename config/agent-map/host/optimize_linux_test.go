package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestUbuntuCache(t *testing.T) {
	m := linuxMemory("MemTotal: 1000 kB\nMemAvailable: 500 kB\nMemFree: 70 kB\nBuffers: 40 kB\nCached: 300 kB\nShmem: 20 kB\nSReclaimable: 60 kB")
	if m["cache"] != 389120 || m["unused"] != 71680 || m["free"] != 512000 {
		t.Fatal(m)
	}
	if _, ok := linuxMemory("MemFree: 70 kB")["cache"]; ok {
		t.Fatal("missing cache became zero")
	}
}

func TestOwnedUpdate(t *testing.T) {
	dir := t.TempDir()
	file := "Director-1.0.0-Setup-x64.exe"
	path := filepath.Join(dir, file)
	write := func(content string) {
		if e := os.WriteFile(path, []byte(content), 0600); e != nil {
			t.Fatal(e)
		}
	}
	write("abc")
	const hash = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
	other := strings.Repeat("f", 64)
	history := []receipt{{"1.0.0", hash, other}, {"1.0.1", other, other}, {"1.0.2", other, other}}
	files := candidates(history, "1.0.2", "Director")
	if len(files) != 1 || files[file] != hash || len(candidates(history, "1.0.1", "Director")) != 0 || len(candidates(history[:2], "1.0.1", "Director")) != 0 {
		t.Fatal(files)
	}
	lock := func(p string) (*os.File, func() bool) {
		f, err := os.Open(p)
		if err != nil {
			t.Fatal(err)
		}
		return f, func() bool { return os.Remove(p) == nil }
	}
	item, ok := inspectUpdate(dir, file, hash, lock, nil)
	if !ok || item.Bytes != 3 {
		t.Fatal(item)
	}
	busy := func(string) (*os.File, func() bool) { return nil, nil }
	if _, ok := inspectUpdate(dir, file, hash, busy, &item); ok {
		t.Fatal("open file")
	}
	if err := os.Symlink(path, filepath.Join(dir, "link.exe")); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"link.exe", "../data.exe", `..\data.exe`, "data:stream.exe"} {
		if _, ok := inspectUpdate(dir, name, hash, lock, nil); ok {
			t.Fatal(name)
		}
	}
	write("xyz")
	if _, ok := inspectUpdate(dir, file, hash, lock, &item); ok {
		t.Fatal("changed file")
	}
	write("abc")
	if _, ok := inspectUpdate(dir, file, hash, lock, &item); !ok {
		t.Fatal("approved removal")
	}
	if _, e := os.Stat(path); !os.IsNotExist(e) {
		t.Fatal(e)
	}
}
