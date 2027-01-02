//go:build linux || darwin || windows

package keeper

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"testing"
	"time"
)

func TestGroupPayload(t *testing.T) {
	i := 0
	for i < len(os.Args) && os.Args[i] != "--" {
		i++
	}
	if i+1 >= len(os.Args) {
		return
	}
	switch os.Args[i+1] {
	case "io":
		cwd, err := os.Getwd()
		if err != nil {
			panic(err)
		}
		input, err := io.ReadAll(os.Stdin)
		if err != nil {
			panic(err)
		}
		fmt.Fprintf(os.Stdout, "%s|%s|%s", filepath.Base(cwd), os.Getenv("DIRECTOR_GROUP_TEST_VALUE"), input)
		fmt.Fprint(os.Stderr, "stderr")
		os.Exit(42)
	case "read-cache":
		f, err := os.Open(os.Args[i+3])
		if err != nil {
			t.Fatal(err)
		}
		n, err := io.Copy(io.Discard, f)
		if err != nil || n != int64(200*MB) {
			t.Fatalf("read %d file bytes: %v", n, err)
		}
		if err := f.Close(); err != nil {
			t.Fatal(err)
		}
		fallthrough
	case "sleep":
		if err := os.WriteFile(os.Args[i+2], []byte(strconv.Itoa(os.Getpid())), 0600); err != nil {
			panic(err)
		}
		time.Sleep(30 * time.Second)
		os.Exit(0)
	case "allocate":
		size := uint64(50)
		if i+3 < len(os.Args) {
			var err error
			size, err = strconv.ParseUint(os.Args[i+3], 10, 64)
			if err != nil {
				t.Fatal(err)
			}
		}
		data := make([]byte, size*MB)
		for i := 0; i < len(data); i += os.Getpagesize() {
			data[i] = 1
		}
		if err := os.WriteFile(os.Args[i+2], []byte(strconv.Itoa(os.Getpid())), 0600); err != nil {
			panic(err)
		}
		time.Sleep(30 * time.Second)
		runtime.KeepAlive(data)
		os.Exit(0)
	}
}

func groupTestCmd(t *testing.T, args ...string) *exec.Cmd {
	t.Helper()
	self, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	return exec.Command(self, append([]string{"-test.run=^TestGroupPayload$", "--"}, args...)...)
}

func testGroup(t *testing.T, suffix string) Group {
	t.Helper()
	id := fmt.Sprintf("test-%d-%s", os.Getpid(), suffix)
	g, err := NewGroups().Make(id)
	if err != nil {
		t.Fatal(err)
	}
	t.Logf("backend=%s certain=%v", g.Identity().How, g.Identity().Certain)
	t.Cleanup(func() {
		if err := g.Close(); err != nil {
			t.Error(err)
		}
	})
	return g
}

func waitGroupFile(t *testing.T, path string) []byte {
	t.Helper()
	deadline := time.NewTimer(time.Minute) // a busy drive needs long; a test that goes well ends at once
	defer deadline.Stop()
	tick := time.NewTicker(10 * time.Millisecond)
	defer tick.Stop()
	for {
		data, err := os.ReadFile(path)
		if err == nil && len(data) > 0 {
			return data
		}
		if err != nil && !errors.Is(err, os.ErrNotExist) {
			t.Fatal(err)
		}
		select {
		case <-tick.C:
		case <-deadline.C:
			t.Fatalf("payload never wrote %s", filepath.Base(path))
		}
	}
}

func TestGroupIO(t *testing.T) {
	g := testGroup(t, "io")
	if empty, err := g.Empty(); !empty || err != nil {
		t.Fatalf("new group empty=%v err=%v", empty, err)
	}
	cmd := groupTestCmd(t, "io")
	cmd.Dir = t.TempDir()
	cmd.Env = append(cmd.Environ(), "DIRECTOR_GROUP_TEST_VALUE=kept")
	cmd.Stdin = strings.NewReader("stdin")
	var out, stderr bytes.Buffer
	cmd.Stdout, cmd.Stderr = &out, &stderr
	run, err := g.Start(cmd)
	if err != nil {
		t.Fatal(err)
	}
	if empty, err := g.Empty(); empty || err != nil {
		t.Fatalf("gated command empty=%v err=%v", empty, err)
	}
	if err := run(); err != nil {
		t.Fatal(err)
	}
	var exit *exec.ExitError
	if err := cmd.Wait(); !errors.As(err, &exit) || exit.ExitCode() != 42 {
		t.Fatalf("expected exit 42, got %v", err)
	}
	if want := filepath.Base(cmd.Dir) + "|kept|stdin"; out.String() != want || stderr.String() != "stderr" {
		t.Fatalf("output=%q stderr=%q want=%q", out.String(), stderr.String(), want)
	}
	if err := run(); err == nil {
		t.Fatal("released a command twice")
	}
}

func TestGroupMissingCommand(t *testing.T) {
	g := testGroup(t, "missing")
	cmd := exec.Command(filepath.Join(t.TempDir(), "missing-command"))
	want := exec.Command(cmd.Path).Start()
	if _, err := g.Start(cmd); err == nil || want == nil || err.Error() != want.Error() {
		t.Fatalf("start missing command: %v (ordinary start: %v)", err, want)
	}
	if cmd.Process != nil {
		t.Fatal("missing executable created a process")
	}
}

func TestGroupEndUnreleased(t *testing.T) {
	g := testGroup(t, "unreleased")
	path := filepath.Join(t.TempDir(), "ran")
	cmd := groupTestCmd(t, "sleep", path)
	run, err := g.Start(cmd)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	if err := g.End(ctx); err != nil {
		t.Fatal(err)
	}
	if waitErr := cmd.Wait(); waitErr == nil {
		t.Fatal("closed gate reported normal payload exit")
	}
	if err := run(); err == nil {
		t.Fatal("released canceled gate")
	}
	if _, err := os.Stat(path); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("canceled payload ran: %v", err)
	}
}

func TestGroupEnd20(t *testing.T) {
	for i := 0; i < 20; i++ {
		t.Run(strconv.Itoa(i), func(t *testing.T) {
			t.Parallel()
			g := testGroup(t, "end-"+strconv.Itoa(i))
			path := filepath.Join(t.TempDir(), "ready")
			cmd := groupTestCmd(t, "sleep", path)
			run, err := g.Start(cmd)
			if err != nil {
				t.Fatal(err)
			}
			waited := false
			t.Cleanup(func() {
				if waited {
					return
				}
				// The direct child is ours even if containment verification failed.
				killErr := cmd.Process.Kill()
				if killErr != nil && !errors.Is(killErr, os.ErrProcessDone) {
					t.Error(killErr)
				}
			})
			if err := run(); err != nil {
				t.Fatal(err)
			}
			waitGroupFile(t, path)
			ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
			defer cancel()
			if err := g.End(ctx); err != nil {
				t.Fatal(err)
			}
			waitErr := cmd.Wait()
			waited = true
			if waitErr == nil {
				t.Fatal("payload was not ended")
			}
			if empty, err := g.Empty(); !empty || err != nil {
				t.Fatalf("ended group empty=%v err=%v", empty, err)
			}
			if err := g.End(ctx); err != nil {
				t.Fatal(err)
			}
		})
	}
}

func TestGroupFindIdentity(t *testing.T) {
	g := testGroup(t, "identity")
	id := g.Identity()
	if !id.Certain {
		if _, err := NewGroups().Find(id); !groupMissingLookup(err) {
			t.Fatalf("unused marked identity: %v", err)
		}
		return
	}
	old := id
	if id.How == "cgroup" {
		old.Number = "0"
	} else {
		old.Number = strings.Repeat("0", 32)
	}
	if other, err := NewGroups().Find(old); !errors.Is(err, ErrGone) {
		if other != nil {
			if closeErr := other.Close(); closeErr != nil {
				t.Error(closeErr)
			}
		}
		t.Fatalf("wrong identity matched: %v", err)
	}
	path := filepath.Join(t.TempDir(), "ready")
	cmd := groupTestCmd(t, "sleep", path)
	run, err := g.Start(cmd)
	if err != nil {
		t.Fatal(err)
	}
	if err := run(); err != nil {
		t.Fatal(err)
	}
	waitGroupFile(t, path)
	if id.How == "scope" || id.How == "cgroup" {
		held, err := g.Held()
		if err != nil || held[Local] == 0 {
			t.Errorf("live cgroup memory: %v %v", held, err)
		}
	}
	if id.How == "scope" || id.How == "cgroup" {
		byName, err := NewGroups().Find(Identity{Name: fmt.Sprintf("test-%d-identity", os.Getpid())})
		if err != nil {
			t.Fatal(err)
		}
		if byName.Identity() != id {
			t.Errorf("name recovered %+v, want %+v", byName.Identity(), id)
		}
		if empty, err := byName.Empty(); empty || err != nil {
			t.Errorf("name recovered live group with empty=%v err=%v", empty, err)
		}
		if err := byName.Close(); err != nil {
			t.Error(err)
		}
	}
	other, err := NewGroups().Find(id)
	if err != nil {
		t.Fatal(err)
	}
	if empty, err := other.Empty(); empty || err != nil {
		t.Errorf("found live identity got empty=%v err=%v", empty, err)
	}
	if err := other.Close(); err != nil {
		t.Error(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if err := g.End(ctx); err != nil {
		t.Fatal(err)
	}
	if err := cmd.Wait(); err == nil {
		t.Fatal("payload was not ended")
	}
}

func TestGroupFindByRequestName(t *testing.T) {
	id := Identity{Name: "missing-recovery-" + strconv.Itoa(os.Getpid())}
	if _, err := NewGroups().Find(id); !groupMissingLookup(err) {
		t.Fatalf("missing request lookup: %v", err)
	}
}

// A real Linux process table can have unrelated same-user nondumpable
// processes. The dedicated nondumpable test requires the uncertain result.
func groupMissingLookup(err error) bool {
	return errors.Is(err, ErrGone) || (runtime.GOOS == "linux" && errors.Is(err, errGroupUncertain))
}
