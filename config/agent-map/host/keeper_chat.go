package main

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"os"
	"os/exec"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"

	"director/host/keeper"
)

type chatInput struct {
	io.Writer
	close func() error
}

func (i chatInput) Close() error { return i.close() }

var hostManual, hostUnchecked bool

func keepChat(mode string, args []string, cmd *exec.Cmd, begun func(int), signals <-chan os.Signal) bool {
	r := startHostResources()
	defer r.close()
	req, err := newHostRequest(r, keeper.Agent, short(args))
	if err != nil {
		return false
	}
	req.Project, req.Job = identity(args)
	req.Class = keeper.EstimateClaude
	if short(args) == "codex" || short(args) == "codex app-server" {
		req.Class = keeper.EstimateCodex
	}
	req.Manual, req.Unchecked = hostManual, hostUnchecked
	var launch keeper.Launch
	var input io.WriteCloser
	var output io.ReadCloser
	var resize func(uint16, uint16) error
	var closeChildPipes func()
	if mode == "interactive" {
		cols, rows := initialSize(mode)
		terminal, err := keeper.OpenPTY(cmd, rows, cols)
		if err != nil {
			return diagnostic("terminal", err)
		}
		launch, output = terminal, terminal
		input = chatInput{terminal, func() error { return nil }}
		resize = terminal.Resize
	} else {
		quiet(cmd)
		in, send, err := os.Pipe()
		if err != nil {
			return false
		}
		receive, out, err := os.Pipe()
		if err != nil {
			in.Close()
			send.Close()
			return false
		}
		cmd.Stdin, cmd.Stdout = in, out
		closeChildPipes = func() { in.Close(); out.Close() }
		defer closeChildPipes()
		launch, input, output = chatCommand(cmd), send, receive
	}
	defer output.Close()
	defer input.Close()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	stop := make(chan struct{})
	go func() {
		select {
		case <-signals:
			close(stop)
		case <-ctx.Done():
		}
	}()
	req.Stop = stop
	done := forward(input, mode, resize)
	go func() {
		select {
		case <-done:
			cancel()
		case <-ctx.Done():
		}
	}()
	drained := make(chan struct{})
	go func() { defer close(drained); _, _ = io.Copy(os.Stdout, output) }()
	var telemetry sync.WaitGroup
	var last keeper.Tell
	var mu sync.Mutex
	req.Changed = func(row keeper.Row) {
		tell := keeper.TellOf(row)
		mu.Lock()
		defer mu.Unlock()
		if tell != last {
			last = tell
			b, _ := json.Marshal(map[string]any{"keeper": tell})
			errLine(b)
		}
	}
	// Not one of the host's reports: the app writes it into its log.
	req.Fault = func(kind string, err error) {
		errLine([]byte("watch of the chat, " + kind + ": " + strings.ReplaceAll(err.Error(), "\n", "; ")))
	}
	var running atomic.Bool
	// Told at the end itself, not after what the program leaves behind has ended too. The app reads
	// the reason from the second line, as of an end that nobody asked for.
	ended := func(code int) {
		if !running.Load() {
			return
		}
		if name := hostExitSignal(cmd.ProcessState); name != "" {
			endedSignal(name)
		} else if code >= 0 {
			endedCode(code)
			if ctx.Err() == nil && tellsExit(mode, uint32(code)) {
				diagnostic("program exit", syscall.Errno(code))
			}
		}
	}
	observed := notifyLaunch{Launch: launch, waited: ended, starting: func() { running.Store(true) }, started: func(pid int, group keeper.Group) {
		if closeChildPipes != nil {
			closeChildPipes()
		}
		begun(pid)
		birth, _ := born(pid)
		started(pid, birth)
		telemetry.Add(1)
		go func() { defer telemetry.Done(); chatTelemetry(ctx, pid, group, r.folder) }()
	}}
	result, err := r.keeper(r.folder).Run(ctx, req, observed)
	cancel()
	telemetry.Wait()
	if closeChildPipes != nil {
		closeChildPipes()
		select {
		case <-drained:
		case <-time.After(time.Second):
		}
	}
	hostProblem("The chat could not be started or verified", err)
	return result.End == keeper.StoppedByYou || result.End == keeper.Interrupted || (err != nil && errors.Is(err, context.Canceled))
}
