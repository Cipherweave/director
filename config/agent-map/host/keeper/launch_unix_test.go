//go:build linux || darwin

package keeper

import (
	"context"
	"os/exec"
	"strings"
	"testing"
	"time"
)

func TestLaunchUnixTerminal(t *testing.T) {
	group, err := makeMarkedGroup("launch-unix-pty")
	if err != nil {
		t.Fatal(err)
	}
	defer group.Close()
	command := exec.Command("/bin/sh", "-c", `test -t 0 && test -t 1 || exit 91
trap 'echo interrupted; exit 17' INT
printf 'terminal='; stty size
while IFS= read -r line; do
  printf 'resized='; stty size
  echo 'ready for interrupt'
done`)
	terminal, err := OpenPTY(command, 23, 81)
	if err != nil {
		t.Fatal(err)
	}
	defer terminal.Close()
	release, err := terminal.Stage(group)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	defer group.End(ctx)
	if err := release(); err != nil {
		t.Fatal(err)
	}
	lines := launchLines(terminal)
	launchExpect(t, ctx, lines, "terminal=23 81")
	if err := terminal.Resize(31, 103); err != nil {
		t.Fatal(err)
	}
	if _, err := terminal.Write([]byte("size\n")); err != nil {
		t.Fatal(err)
	}
	launchExpect(t, ctx, lines, "resized=31 103")
	launchExpect(t, ctx, lines, "ready for interrupt")
	if _, err := terminal.Write([]byte{3}); err != nil {
		t.Fatal(err)
	}
	launchExpect(t, ctx, lines, "interrupted")
	if code, err := terminal.Wait(); code != 17 || err != nil {
		t.Fatalf("exit %d: %v", code, err)
	}
	if !strings.Contains(command.Path, "/bin/sh") {
		t.Fatalf("command changed to %s", command.Path)
	}
}

func TestLaunchCgroupContainment(t *testing.T) {
	outer := Identity{How: "cgroup", Name: "/sys/fs/cgroup/keeper-chat"}
	for _, tc := range []struct {
		inner Identity
		want  bool
	}{
		{Identity{How: "cgroup", Name: outer.Name + "/keeper-build"}, true},
		{Identity{How: "cgroup", Name: outer.Name + "-sibling/keeper-build"}, false},
		{Identity{How: "scope", Name: outer.Name + "/keeper-build"}, false},
		{outer, false},
	} {
		got, err := runInside(nil, outer, tc.inner)
		if err != nil || got != tc.want {
			t.Errorf("inside %+v = %t, want %t: %v", tc.inner, got, tc.want, err)
		}
	}
}
