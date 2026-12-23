package main

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"time"

	"golang.org/x/sys/unix"
)

// ownScope moves this process, and so all it starts, into a scope of systemd with a memory limit and
// no swap: the same as systemd-run --user --scope, but its own number, input and variables stay as
// they are. It gives back the folder of the scope, or nothing when this computer cannot do it.
func ownScope(limit uint64) string {
	name := fmt.Sprintf("director-heavy-%d-%d.scope", os.Getpid(), time.Now().UnixNano())
	ctx, stop := context.WithTimeout(context.Background(), 5*time.Second)
	defer stop()
	cmd := exec.CommandContext(ctx, "busctl", "--user", "--quiet", "call", "org.freedesktop.systemd1", "/org/freedesktop/systemd1",
		"org.freedesktop.systemd1.Manager", "StartTransientUnit", "ssa(sv)a(sa(sv))", name, "fail",
		// Forgotten also when it failed, so no list of failed units grows.
		"5", "Description", "s", "Director heavy step", "CollectMode", "s", "inactive-or-failed",
		"PIDs", "au", "1", strconv.Itoa(os.Getpid()),
		"MemoryMax", "t", strconv.FormatUint(limit, 10), "MemorySwapMax", "t", "0", "0")
	// The user's own systemd, whatever the agent's variables say.
	cmd.Env = append(os.Environ(), fmt.Sprintf("XDG_RUNTIME_DIR=/run/user/%d", os.Getuid()),
		fmt.Sprintf("DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/%d/bus", os.Getuid()))
	if cmd.Run() != nil {
		return ""
	}
	// systemd answers before it has moved the process.
	for end := time.Now().Add(2 * time.Second); time.Now().Before(end); time.Sleep(2 * time.Millisecond) {
		b, _ := os.ReadFile("/proc/self/cgroup")
		for _, line := range strings.Split(string(b), "\n") {
			if at, ok := strings.CutPrefix(line, "0::"); ok && strings.HasSuffix(at, "/"+name) {
				dir := "/sys/fs/cgroup" + at
				// Without the memory part of cgroups there is no such file, and no limit.
				if b, err := os.ReadFile(dir + "/memory.max"); err == nil && strings.TrimSpace(string(b)) != "max" {
					return dir
				}
				return ""
			}
		}
	}
	return ""
}

// overLimit tells whether the kernel ended something of the step because of its limit.
func overLimit(scope string) bool {
	if scope == "" {
		return false
	}
	b, _ := os.ReadFile(scope + "/memory.events")
	_, rest, found := strings.Cut(string(b), "\noom_kill ")
	return found && !strings.HasPrefix(rest, "0\n")
}

// pastLimit hears it from the kernel at once, so that a script does not go on with its next command.
func pastLimit(scope string) <-chan struct{} {
	past := make(chan struct{})
	if scope == "" {
		return past
	}
	go func() {
		f, err := os.Open(scope + "/memory.events")
		if err != nil {
			return
		}
		defer f.Close()
		for b := make([]byte, 4096); !overLimit(scope); time.Sleep(5 * time.Millisecond) {
			// Only what changed since the last read wakes it.
			f.ReadAt(b, 0)
			if !overLimit(scope) {
				unix.Poll([]unix.PollFd{{Fd: int32(f.Fd()), Events: unix.POLLPRI}}, 1000)
			}
		}
		close(past)
	}()
	return past
}

// firstToGo makes the kernel choose what this process starts from now on when memory runs out, in
// the scope or on the whole computer, before the keeper, the app and the agents. It gives back how
// to undo it for this process itself.
func firstToGo() func() {
	const name = "/proc/self/oom_score_adj"
	old, err := os.ReadFile(name)
	if n, e := strconv.Atoi(strings.TrimSpace(string(old))); err != nil || e != nil || n >= 900 {
		return func() {}
	}
	os.WriteFile(name, []byte("900"), 0)
	return func() { os.WriteFile(name, old, 0) }
}
