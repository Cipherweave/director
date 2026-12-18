package main

import (
	"encoding/json"
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/creack/pty"
	"golang.org/x/sys/unix"
)

func connect(socket string) (io.ReadWriteCloser, error) {
	if host := os.Getenv("DIRECTOR_WINDOWS"); host != "" {
		return nil, syscall.Exec(host, append([]string{host}, os.Args[1:]...), os.Environ())
	}
	return net.Dial("unix", socket)
}

// Only direct, unreaped children can be signalled. Orphans become ours through subreaping.
func children(pid int) []int {
	files, _ := filepath.Glob(fmt.Sprintf("/proc/%d/task/*/children", pid))
	var ids []int
	for _, name := range files {
		b, _ := os.ReadFile(name)
		for _, s := range strings.Fields(string(b)) {
			if n, e := strconv.Atoi(s); e == nil && n > 1 {
				ids = append(ids, n)
			}
		}
	}
	return ids
}

func reap(pid int) (live, exited bool) {
	for {
		var status unix.WaitStatus
		n, err := unix.Wait4(-1, &status, unix.WNOHANG, nil)
		if err == unix.EINTR {
			continue
		}
		if n <= 0 {
			return n == 0, exited
		}
		if n == pid {
			if status.Exited() {
				diagnostic("program exit", syscall.Errno(status.ExitStatus()))
			}
			exited = true
		}
	}
}

func stop() bool {
	start := time.Now()
	for {
		live, _ := reap(0)
		if !live {
			return true
		}
		if time.Since(start) > 3*time.Second {
			return false
		}
		sig := syscall.SIGTERM
		if time.Since(start) > time.Second {
			sig = syscall.SIGKILL
		}
		for _, n := range children(os.Getpid()) {
			syscall.Kill(n, sig)
		}
		time.Sleep(25 * time.Millisecond)
	}
}

func run(mode string, args []string) bool {
	signals := make(chan os.Signal, 1)
	signal.Notify(signals, syscall.SIGTERM, syscall.SIGHUP, syscall.SIGINT)
	if unix.Prctl(unix.PR_SET_CHILD_SUBREAPER, 1, 0, 0, 0) != nil {
		return false
	}
	if args[0] == "guest" {
		if !guest(&args) {
			return false
		}
	}
	cmd := exec.Command(args[0], args[1:]...)
	var input, output *os.File
	if mode == "pty" || (mode == "shell" || mode == "interactive") {
		cols, rows := initialSize(mode)
		terminal, err := pty.StartWithSize(cmd, &pty.Winsize{Rows: rows, Cols: cols})
		if err != nil {
			return false
		}
		input, output = terminal, terminal
	} else {
		r, w, e := os.Pipe()
		if e != nil {
			return false
		}
		input = w
		output, w, e = os.Pipe()
		if e != nil {
			return false
		}
		cmd.Stdin, cmd.Stdout = r, w
		if mode == "auth" {
			cmd.Stderr = w
		}
		if cmd.Start() != nil {
			return false
		}
		r.Close()
		w.Close()
	}
	pid := cmd.Process.Pid
	if mode == "list" {
		time.AfterFunc(8*time.Second, func() { signals <- syscall.SIGTERM })
	}
	go io.Copy(os.Stdout, output)
	done := forward(input, mode, func(rows, cols uint16) error { return pty.Setsize(input, &pty.Winsize{Rows: rows, Cols: cols}) })
	timer := time.NewTicker(400 * time.Millisecond)
	last := -1
	for {
		select {
		case <-signals:
			return stop()
		case <-done:
			return stop()
		case <-timer.C:
			live, exit := reap(pid)
			if exit || !live {
				stop()
				return false
			}
			if mode == "session" || mode == "interactive" {
				n := len(children(os.Getpid())) - 1 + len(children(pid))
				if n != last {
					fmt.Fprintln(os.Stderr, n)
					last = n
				}
			}
		}
	}
}

func guest(args *[]string) bool {
	a := *args
	if len(a) < 2 {
		return false
	}
	home := os.Getenv("HOME")
	paths := []string{}
	nvm, _ := filepath.Glob(filepath.Join(home, ".nvm/versions/node/*/bin"))
	sort.Sort(sort.Reverse(sort.StringSlice(nvm)))
	dirs := filepath.SplitList(os.Getenv("PATH") + ":" + home + "/.local/bin:" + home + "/.npm-global/bin:" + home + "/.codex/bin")
	for _, dir := range append(dirs, nvm...) {
		if !filepath.IsAbs(dir) || strings.HasPrefix(dir, "/mnt/") || foreign(dir) {
			continue
		}
		real, err := filepath.EvalSymlinks(dir)
		if err != nil || foreign(real) || strings.HasPrefix(real, "/mnt/") {
			continue
		}
		ok := true
		for _, name := range []string{"orca", "orca-dev", "orca-ide", "orca.exe"} {
			if _, e := os.Stat(filepath.Join(dir, name)); e == nil {
				ok = false
			}
		}
		if ok {
			paths = append(paths, dir)
		}
	}
	for _, s := range os.Environ() {
		key, _, _ := strings.Cut(s, "=")
		if strings.HasPrefix(strings.ToUpper(key), "ORCA_") {
			os.Unsetenv(key)
		}
	}
	os.Setenv("PATH", strings.Join(paths, ":"))
	os.Setenv("TERM", "xterm-256color")
	os.Setenv("WSLENV", "DIRECTOR_CALLER/w:DIRECTOR_SOCKET/w")
	exe, e := os.Executable()
	if e != nil {
		return false
	}
	os.Setenv("DIRECTOR_CLI", exe)
	os.Setenv("PATH", filepath.Dir(exe)+":"+os.Getenv("PATH"))
	find := func(name string) string {
		p, e := exec.LookPath(name)
		if e != nil {
			return ""
		}
		real, e := filepath.EvalSymlinks(p)
		if e != nil || foreign(real) {
			return ""
		}
		return p
	}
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
		case "orca", ".orca", "orca-dev", "orca-ide", "orca ide", "orca-agent-map", "wsl-managed-cli":
			return true
		}
	}
	return false
}
