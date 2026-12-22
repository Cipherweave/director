package main

import (
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"sort"
	"strconv"
	"strings"
	"syscall"
)

func newerNode(a, b string) bool {
	version := func(path string) []string {
		return strings.Split(strings.TrimPrefix(filepath.Base(filepath.Dir(path)), "v"), ".")
	}
	first, second := version(a), version(b)
	for i := 0; i < len(first) && i < len(second); i++ {
		x, e := strconv.Atoi(first[i])
		y, f := strconv.Atoi(second[i])
		if e != nil || f != nil {
			break
		}
		if x != y {
			return x > y
		}
	}
	return a > b
}

func guestProgram(name string, paths []string) string {
	for _, dir := range paths {
		p, err := exec.LookPath(filepath.Join(dir, name))
		if err != nil {
			continue
		}
		real, err := filepath.EvalSymlinks(p)
		if err == nil && !foreign(real) && !strings.HasPrefix(real, "/mnt/") {
			if info, err := os.Stat(real); err == nil && info.Mode().IsRegular() {
				return p
			}
		}
	}
	return ""
}

func guestPaths(home, path string) []string {
	paths := []string{}
	nvm, _ := filepath.Glob(filepath.Join(home, ".nvm/versions/node/*/bin"))
	sort.Slice(nvm, func(i, j int) bool { return newerNode(nvm[i], nvm[j]) })
	dirs := filepath.SplitList(path + ":" + home + "/.local/bin:" + home + "/.npm-global/bin:" + home + "/.codex/bin")
	for _, dir := range append(dirs, nvm...) {
		if !filepath.IsAbs(dir) || strings.HasPrefix(dir, "/mnt/") || foreign(dir) {
			continue
		}
		real, err := filepath.EvalSymlinks(dir)
		if err != nil || foreign(real) || strings.HasPrefix(real, "/mnt/") {
			continue
		}
		paths = append(paths, dir)
	}
	return paths
}

// agentPath is what the agent's PATH holds: the folders programs are looked for in, then the Windows
// folders of the person's own PATH, so that powershell.exe or code work as in their terminal.
func agentPath(paths []string, own string) []string {
	all := slices.Clone(paths)
	for _, dir := range filepath.SplitList(own) {
		if strings.HasPrefix(dir, "/mnt/") && !foreign(dir) {
			all = append(all, dir)
		}
	}
	return all
}

func guest(args *[]string) bool {
	a := *args
	if len(a) < 2 {
		return false
	}
	home := os.Getenv("HOME")
	paths := guestPaths(home, os.Getenv("PATH"))
	for _, s := range os.Environ() {
		key, _, _ := strings.Cut(s, "=")
		if strings.HasPrefix(strings.ToUpper(key), "ORCA_") {
			os.Unsetenv(key)
		}
	}
	os.Setenv("PATH", strings.Join(agentPath(paths, os.Getenv("PATH")), ":"))
	os.Setenv("TERM", "xterm-256color")
	os.Setenv("WSLENV", "DIRECTOR_CALLER/w:DIRECTOR_SOCKET/w")
	exe, e := os.Executable()
	if e != nil {
		return false
	}
	os.Setenv("DIRECTOR_CLI", exe)
	os.Setenv("PATH", filepath.Dir(exe)+":"+os.Getenv("PATH"))
	find := func(name string) string { return guestProgram(name, paths) }
	if a[1] == "discover" {
		folder := os.Getenv("DIRECTOR_FOLDER")
		info, err := os.Stat(folder)
		if !filepath.IsAbs(folder) || err != nil || !info.IsDir() || os.Chdir(folder) != nil {
			json.NewEncoder(os.Stdout).Encode(map[string]bool{"missing": true})
			os.Exit(0)
		}
		json.NewEncoder(os.Stdout).Encode(map[string]string{"claude": find("claude"), "codex": find("codex"), "folder": folder, "home": home, "data": os.Getenv("DIRECTOR_DATA")})
		os.Exit(0)
	}
	if a[1] == "ping" {
		syscall.Exec(exe, []string{exe, "ping"}, os.Environ())
		return false
	}
	if a[1] == "shell" {
		shell := os.Getenv("SHELL")
		if len(a) > 2 && (a[2] == "bash" || a[2] == "zsh" || a[2] == "sh") {
			shell = "/bin/" + a[2]
		}
		if !filepath.IsAbs(shell) || foreign(shell) {
			shell = "/bin/bash"
		}
		*args = []string{shell}
		if os.Chdir(os.Getenv("DIRECTOR_FOLDER")) != nil {
			return false
		}
		os.Setenv("PATH", strings.Join(paths, ":"))
		os.Setenv("COLORTERM", "truecolor")
		os.Unsetenv("WSLENV")
		for _, e := range os.Environ() {
			k, _, _ := strings.Cut(e, "=")
			if strings.HasPrefix(k, "DIRECTOR_") {
				os.Unsetenv(k)
			}
		}
		return true
	}
	if a[1] != "codex" && a[1] != "claude" {
		return false
	}
	a[1] = find(a[1])
	*args = a[1:]
	return a[1] != "" && os.Chdir(os.Getenv("DIRECTOR_FOLDER")) == nil
}

func foreign(path string) bool {
	for _, part := range strings.Split(strings.ToLower(path), "/") {
		switch part {
		case "orca", ".orca", "orca-dev", "orca-ide", "orca ide", "orca-agent-map", "orca.app", "orca.exe", "wsl-managed-cli":
			return true
		}
	}
	return false
}
