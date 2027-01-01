package main

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"strconv"
	"strings"

	"director/host/keeper"
)

const heavyUse = "Use: director orchestration heavy -- <command>"

func heavy(args []string) int {
	if len(args) < 2 || args[0] != "--" {
		fmt.Fprintln(os.Stderr, heavyUse)
		return 2
	}
	args = args[1:]
	cmd := exec.Command(args[0], args[1:]...)
	if cmd.Err != nil {
		if errors.Is(cmd.Err, os.ErrPermission) {
			return 126
		}
		fmt.Fprintln(os.Stderr, "The command was not found.")
		return 127
	}
	cmd.Stdin, cmd.Stdout, cmd.Stderr = os.Stdin, os.Stdout, os.Stderr
	if os.Getenv("DIRECTOR_BACKGROUND_LAUNCH") == "1" {
		quiet(cmd)
	}
	r := startHostResources()
	defer r.close()
	req, err := newHostRequest(r, keeper.Build, short(args))
	if err != nil {
		return 1
	}
	req.Project, req.Job = identity(args)
	req.Class = keeper.EstimateBuild
	if m, err := strconv.ParseUint(os.Getenv("DIRECTOR_HEAVY_LIMIT_MB"), 10, 32); err == nil {
		req.MemoryLimit = m * keeper.MB
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	stop, done := heavySignals()
	defer done()
	req.Stop = stop
	invitation := startedBy()
	req.Log = invitation.Log
	links, detached := above()
	var last keeper.Tell
	var badDriveReported bool
	req.Changed = func(row keeper.Row) {
		tell := keeper.TellOf(row)
		if tell != last && tell.State == keeper.Waiting && (tell.Short != "" || tell.Note != "") {
			switch {
			case strings.Contains(tell.Note, keeper.ErrFolderLocks.Error()):
				if !badDriveReported {
					fmt.Fprintln(os.Stderr, tell.Note)
					badDriveReported = true
				}
			case tell.Note != "":
				fmt.Fprintln(os.Stderr, tell.Note)
			default:
				fmt.Fprintln(os.Stderr, "Waiting for free memory:", tell.Short)
			}
		}
		last = tell
	}
	begun := prepareBuild(cmd)
	lowerPriority()
	launch := notifyLaunch{Launch: keeper.Command(cmd), started: func(pid int, _ keeper.Group) { begun(pid) }}
	result, err := r.keeper(r.folder).Run(ctx, req, launch)
	if invitation.Owner != "" && result.Answer.Yes && (result.End == keeper.StoppedForMemory || (result.End != keeper.StoppedByYou && (detached || linksGone(links)))) {
		writeEnding(ending{ID: req.ID, Name: req.Name, Owner: invitation.Owner, Passed: result.End == keeper.Finished && result.ExitCode == 0, Log: invitation.Log, End: string(result.End)})
	}
	if result.End == keeper.StoppedByYou {
		return 130
	}
	if result.End == keeper.StoppedForMemory {
		fmt.Fprintln(os.Stderr, "Stopped for memory.")
		return 137
	}
	if !badDriveReported || !errors.Is(err, keeper.ErrFolderLocks) {
		hostProblem("The command could not be started or verified", err)
	}
	if result.ExitCode >= 0 {
		return result.ExitCode
	}
	return signalCode(cmd.ProcessState)
}

func short(args []string) string {
	name := strings.TrimSuffix(strings.ToLower(filepath.Base(args[0])), ".exe")
	if len(args) > 1 && args[1] != "" && len(args[1]) <= 20 && strings.Trim(args[1], "abcdefghijklmnopqrstuvwxyz:-") == "" && args[1][0] != '-' {
		name += " " + args[1]
	}
	return head(strings.ToValidUTF8(strings.Map(func(r rune) rune {
		if r < 32 || r == 127 {
			return -1
		}
		return r
	}, name), ""), 60)
}

func identity(args []string) (project, key string) {
	cwd, _ := os.Getwd()
	root := cwd
	for dir := cwd; ; dir = filepath.Dir(dir) {
		ceiling := false
		for _, boundary := range filepath.SplitList(os.Getenv("GIT_CEILING_DIRECTORIES")) {
			if dir != cwd && filepath.Clean(boundary) == dir {
				ceiling = true
			}
		}
		if ceiling {
			project = cwd
			break
		}
		if info, err := os.Stat(filepath.Join(dir, ".git")); err == nil {
			root, project = dir, dir
			if !info.IsDir() {
				b, _ := os.ReadFile(filepath.Join(dir, ".git"))
				to := filepath.ToSlash(strings.TrimSpace(strings.TrimPrefix(string(b), "gitdir:")))
				if main, _, ok := strings.Cut(to, "/.git/worktrees/"); ok && filepath.IsAbs(filepath.FromSlash(main)) {
					project = filepath.FromSlash(main)
				}
			}
			break
		}
		if filepath.Dir(dir) == dir {
			project = cwd
			break
		}
	}
	words := []string{project, strings.TrimPrefix(cwd, root)}
	for _, a := range args {
		words = append(words, strings.ReplaceAll(a, root, "."))
	}
	return project, fmt.Sprintf("%x", sha256.Sum256([]byte(strings.Join(words, "\x00"))))[:24]
}

func stepSignal(sig chan os.Signal) (<-chan struct{}, func()) {
	stop, done := make(chan struct{}), make(chan struct{})
	go func() {
		select {
		case <-done:
		case <-sig:
			close(stop)
		}
	}()
	return stop, func() { signal.Stop(sig); close(done) }
}
