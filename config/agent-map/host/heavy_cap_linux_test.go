package main

import (
	"bytes"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"
)

// The memory limit with real processes. All limits are small: nothing here can fill the memory.

// eat is a command that takes this many MB, bit by bit.
func eat(mb int) string {
	return `python3 -c "
import time
x = []
for i in range(` + strconv.Itoa(mb/20) + `):
    x.append(bytearray(b'x') * (20 << 20)); time.sleep(0.02)
print('fits', flush=True)"`
}

func (b bench) limited(mb, script string) (*exec.Cmd, *bytes.Buffer, *bytes.Buffer) {
	out, said := &bytes.Buffer{}, &bytes.Buffer{}
	cmd := b.helper("orchestration", "heavy", "--", "bash", "-c", script)
	cmd.Env = append(cmd.Env, "DIRECTOR_HEAVY_LIMIT_MB="+mb)
	cmd.Stdout, cmd.Stderr = out, said
	return cmd, out, said
}

// withoutSystemd is a computer whose programs are only those a test needs.
func (b bench) withoutSystemd(cmd *exec.Cmd) {
	for _, name := range []string{"bash", "python3", "sleep", "setsid"} {
		path, err := exec.LookPath(name)
		if err != nil {
			b.Skip("NOT TESTED: no", name)
		}
		os.MkdirAll(b.dir+"/bin", 0o700)
		os.Symlink(path, filepath.Join(b.dir, "bin", name))
	}
	bash, _ := filepath.Abs(filepath.Join(b.dir, "bin", "bash"))
	cmd.Args[4] = bash
	cmd.Env = append(cmd.Env, "PATH="+b.dir+"/bin")
}

func hasScope(t *testing.T) {
	if exec.Command("systemd-run", "--user", "--scope", "-q", "-p", "MemoryMax=100M", "true").Run() != nil {
		t.Skip("NOT TESTED: no systemd of the user here")
	}
}

func TestAStepOverItsLimitEndsAlone(t *testing.T) {
	for _, systemd := range []bool{true, false} {
		t.Run(map[bool]string{true: "systemd", false: "measured"}[systemd], func(t *testing.T) {
			if systemd {
				hasScope(t)
			}
			b := newBench(t)
			other := exec.Command("sleep", "60")
			other.Start()
			defer func() { other.Process.Kill(); other.Wait() }()
			// What it started goes too, and nothing after the large command runs. Slow at the end, so
			// that the measuring finds it.
			cmd, out, said := b.limited("200", `setsid sleep 304 & echo $! >> $LOG; cat /proc/self/cgroup >> $LOG 2>/dev/null; `+
				strings.Replace(eat(400), "print(", "time.sleep(5); print(", 1)+`; sleep 0.3; echo "after"; exit 0`)
			if !systemd {
				b.withoutSystemd(cmd)
			}
			if got := code2(cmd); got != 137 || out.Len() > 0 {
				t.Errorf("gave %d, printed %q", got, out)
			}
			if want := "Stopped: this step used more than 0.2 GB of memory, the most it could have on this computer now. Everything else is untouched.\n"; !strings.HasSuffix(said.String(), want) || strings.Count(said.String(), "Stopped") != 1 {
				t.Errorf("said %q", said)
			}
			if strings.Contains(b.read(), "director-heavy-") != systemd {
				t.Errorf("ran in %q", b.read())
			}
			if pid, _ := strconv.Atoi(strings.Fields(b.read())[0]); pid == 0 || !gone(pid) {
				t.Error("still runs:", pid)
			}
			if gone(other.Process.Pid) {
				t.Error("something else ended with it")
			}
			// It is remembered as larger than its limit, so next time it waits for more room.
			for _, s := range (&queue{dir: b.dir}).sizes() {
				if m, _, _ := s.most(); m < 400<<20 {
					t.Error("remembered as", gb(m))
				}
			}
			if units, _ := exec.Command("systemctl", "--user", "list-units", "--all", "--no-legend", "director-heavy-*").Output(); systemd && strings.Contains(string(units), "failed") {
				t.Errorf("left behind: %s", units)
			}
		})
	}
}

func TestAStepUnderItsLimitIsUntouched(t *testing.T) {
	for _, systemd := range []bool{true, false} {
		t.Run(map[bool]string{true: "systemd", false: "measured"}[systemd], func(t *testing.T) {
			b := newBench(t)
			cmd, out, said := b.limited("200", eat(100)+"; exit 4")
			if !systemd {
				b.withoutSystemd(cmd)
			}
			if got := code2(cmd); got != 4 || out.String() != "fits\n" || said.Len() > 0 {
				t.Errorf("gave %d: %q %q", got, out, said)
			}
		})
	}
}

// The command sees the same variables, folder and open files as without the limit.
func TestTheLimitChangesNothingForTheCommand(t *testing.T) {
	b := newBench(t)
	show := `env | grep -v -e ^DIRECTOR_HEAVY -e ^SHLVL -e ^_= | sort; pwd; ls /proc/$$/fd`
	plain := exec.Command("bash", "-c", show)
	cmd, out, _ := b.limited("200", show)
	plain.Env = cmd.Env
	want, _ := plain.Output()
	if code2(cmd) != 0 || out.String() != string(want) {
		t.Errorf("without:\n%s\nwith:\n%s", want, out)
	}
}

// A step inside a step stays under the limit of the outer one.
func TestAStepInsideDoesNotGetItsOwnLimit(t *testing.T) {
	hasScope(t)
	b := newBench(t)
	cmd, out, said := b.limited("200", `h=$(readlink /proc/$PPID/exe); "$h" orchestration heavy -- `+eat(400)+`; sleep 0.3; echo after`)
	if got := code2(cmd); got != 137 || out.Len() > 0 || strings.Count(said.String(), "Stopped") != 1 {
		t.Errorf("gave %d: %q %q", got, out, said)
	}
}

// Killed from outside while it has its own scope: nothing stays, the scope neither.
func TestAStoppedStepLeavesNoScope(t *testing.T) {
	hasScope(t)
	b := newBench(t)
	cmd, _, _ := b.limited("200", `setsid sleep 305 & echo $! >> $LOG; cat /proc/self/cgroup >> $LOG; echo ready >> $LOG; sleep 306`)
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	b.until("it runs", b.logged("ready"))
	lines := strings.Fields(b.read())
	pid, _ := strconv.Atoi(lines[0])
	scope := "/sys/fs/cgroup" + strings.TrimPrefix(lines[1], "0::")
	if limit, _ := os.ReadFile(scope + "/memory.max"); strings.TrimSpace(string(limit)) != "209715200" {
		t.Errorf("the limit of %s is %q", scope, limit)
	}
	cmd.Process.Kill()
	cmd.Wait()
	killed := time.Now()
	b.until("all of it is gone", func() bool { _, err := os.Stat(scope); return gone(pid) && err != nil })
	if d := time.Since(killed); d > 3*time.Second {
		t.Error("only after", d)
	}
}
