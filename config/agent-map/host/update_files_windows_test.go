package main

import (
	"os"
	"path/filepath"
	"testing"
)

// What the installer notes with every update stays in the file, one line after the other.
func TestHistoryIsWritten(t *testing.T) {
	path := filepath.Join(t.TempDir(), ".director-updates")
	if err := os.WriteFile(path, nil, 0600); err != nil {
		t.Fatal(err)
	}
	for _, line := range []string{"one\n", "two\n"} {
		f, _ := exclusive(path)
		if f == nil {
			t.Fatal("the history could not be opened")
		}
		err := note(f, []byte(line))
		f.Close()
		if err != nil {
			t.Fatal(err)
		}
	}
	if data, _ := os.ReadFile(path); string(data) != "one\ntwo\n" {
		t.Fatalf("the history holds %q", data)
	}
}

// Only the very file whose content was noted is offered and removed; one with something hidden in it never.
func TestOldInstallerGoesOnlyWhenItIsTheNotedOne(t *testing.T) {
	dir := t.TempDir()
	name := "Director-1.0.0-Setup-x64.exe"
	path := filepath.Join(dir, name)
	put := func(p, body string) {
		if err := os.WriteFile(p, []byte(body), 0600); err != nil {
			t.Fatal(err)
		}
	}
	put(path, "old installer")
	f, _ := os.Open(path)
	hash := digest(f)
	f.Close()
	if _, ok := inspectUpdate(dir, name, digestOf(t, "another"), exclusive, nil); ok {
		t.Fatal("another content was offered")
	}
	item, ok := inspectUpdate(dir, name, hash, exclusive, nil)
	if !ok {
		t.Fatal("the noted installer was not offered")
	}
	if _, err := os.Stat(path); err != nil {
		t.Fatal("looking removed it")
	}
	put(path+":hidden", "x")
	if _, ok := inspectUpdate(dir, name, hash, exclusive, &item); ok {
		t.Fatal("a file with something hidden in it was removed")
	}
	os.Remove(path)
	put(path, "changed since")
	if _, ok := inspectUpdate(dir, name, hash, exclusive, &item); ok {
		t.Fatal("a changed file was removed")
	}
	put(path, "old installer")
	if item, ok = inspectUpdate(dir, name, hash, exclusive, nil); !ok {
		t.Fatal("not offered again")
	}
	if _, ok := inspectUpdate(dir, name, hash, exclusive, &item); !ok {
		t.Fatal("the approved installer was not removed")
	}
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Fatal("it is still there")
	}
}

func digestOf(t *testing.T, body string) string {
	p := filepath.Join(t.TempDir(), "x")
	os.WriteFile(p, []byte(body), 0600)
	f, err := os.Open(p)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	return digest(f)
}
