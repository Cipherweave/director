package main

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
)

type receipt struct{ Version, Setup, Program string }
type updateFile struct {
	Name, Digest string
	Bytes        int64
}

var versionPattern = regexp.MustCompile(`^(0|[1-9][0-9]{0,7})\.(0|[1-9][0-9]{0,7})\.(0|[1-9][0-9]{0,7})$`)

func digest(file *os.File) string {
	h := sha256.New()
	if _, err := io.Copy(h, file); err != nil {
		return ""
	}
	return hex.EncodeToString(h.Sum(nil))
}

func order(version string) int64 {
	var n int64
	for _, s := range strings.Split(version, ".") {
		v, _ := strconv.ParseInt(s, 10, 64)
		if v >= 1000000 {
			return -1
		}
		n = n*1000000 + v
	}
	return n
}

func candidates(history []receipt, current, product string) map[string]string {
	if len(history) < 3 || history[len(history)-1].Version != current || (product != "Director" && product != "Director Dev") {
		return nil
	}
	result := map[string]string{}
	prev := int64(-1)
	for i, r := range history {
		if len(r.Program) != 64 || len(r.Setup) != 64 || !versionPattern.MatchString(r.Version) || order(r.Version) <= prev {
			return nil
		}
		prev = order(r.Version)
		if i >= len(history)-2 {
			continue
		}
		result[fmt.Sprintf("%s-%s-Setup-x64.exe", product, r.Version)] = r.Setup
		result[fmt.Sprintf("%s-%s.exe", product, r.Version)] = r.Program
	}
	for name, hash := range result {
		for _, r := range history[len(history)-2:] {
			if len(hash) != 64 || hash == r.Program || hash == r.Setup {
				delete(result, name)
			}
		}
	}
	return result
}

// A plan never supplies a path. Reopen and verify exactly the same bytes under an exclusive handle.
type lockUpdate func(string) (*os.File, func() bool)

func inspectUpdate(dir, name, hash string, lock lockUpdate, approved *updateFile) (updateFile, bool) {
	var empty updateFile
	if hash == "" || filepath.Base(name) != name || strings.ContainsAny(name, `/\:`) || !strings.HasSuffix(name, ".exe") {
		return empty, false
	}
	real, err := filepath.EvalSymlinks(dir)
	if err != nil || real != dir || !filepath.IsAbs(dir) {
		return empty, false
	}
	path := filepath.Join(dir, name)
	info, err := os.Lstat(path)
	if err != nil || !info.Mode().IsRegular() || info.Size() <= 0 {
		return empty, false
	}
	f, remove := lock(path)
	if f == nil {
		return empty, false
	}
	defer f.Close()
	opened, err := f.Stat()
	if err != nil || !os.SameFile(info, opened) || digest(f) != hash {
		return empty, false
	}
	item := updateFile{name, hash, opened.Size()}
	if approved != nil && (*approved != item || !remove()) {
		return empty, false
	}
	return item, true
}
