//go:build linux || darwin

package keeper

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"testing"
	"time"

	"golang.org/x/sys/unix"
)

const detachReady, detachChild = "DIRECTOR_GROUP_DETACH_READY", "DIRECTOR_GROUP_DETACH_CHILD"

// The payload: when told to, it starts a program in a session of its own and then waits.
func TestGroupDetachPayload(t *testing.T) {
	ready, child := os.Getenv(detachReady), os.Getenv(detachChild)
	if ready == "" {
		return
	}
	if err := os.WriteFile(ready, []byte("1"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stdin.Read(make([]byte, 1)); err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command("/bin/sleep", "60")
	cmd.SysProcAttr = &unix.SysProcAttr{Setsid: true}
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(child+".new", []byte(strconv.Itoa(cmd.Process.Pid)), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(child+".new", child); err != nil {
		t.Fatal(err)
	}
	cmd.Wait()
}

// Seen on a Mac on 30 December 2026 with the code before this one: a program that began in a
// session of its own just before its parent was ended ran on. Here nobody looks at the group
// between that start and the end.
func TestGroupEndDetachedJustStarted(t *testing.T) {
	for i := 0; i < 5; i++ {
		t.Run(strconv.Itoa(i), func(t *testing.T) {
			g := testGroup(t, "detached-"+strconv.Itoa(i))
			self, err := os.Executable()
			if err != nil {
				t.Fatal(err)
			}
			ready, child := filepath.Join(t.TempDir(), "ready"), filepath.Join(t.TempDir(), "child")
			cmd := exec.Command(self, "-test.run=^TestGroupDetachPayload$")
			cmd.Env = append(os.Environ(), detachReady+"="+ready, detachChild+"="+child)
			in, err := cmd.StdinPipe()
			if err != nil {
				t.Fatal(err)
			}
			run, err := g.Start(cmd)
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { cmd.Process.Kill() })
			if err := run(); err != nil {
				t.Fatal(err)
			}
			waitGroupFile(t, ready)
			if _, err := g.Empty(); err != nil {
				t.Fatal(err)
			}
			if _, err := in.Write([]byte("1")); err != nil {
				t.Fatal(err)
			}
			pid, err := strconv.Atoi(string(waitGroupFile(t, child)))
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { unix.Kill(pid, unix.SIGKILL) })
			ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
			defer cancel()
			if err := g.End(ctx); err != nil {
				t.Fatal(err)
			}
			cmd.Wait()
			for end := time.Now().Add(2 * time.Second); !errors.Is(unix.Kill(pid, 0), unix.ESRCH); time.Sleep(10 * time.Millisecond) {
				if time.Now().After(end) {
					t.Fatalf("still runs: %d", pid)
				}
			}
		})
	}
}
