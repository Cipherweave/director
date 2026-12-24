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
			if want := "Stopped: this step used more than 0.2 GB of memory, the limit it was given. Everything else is untouched.\n"; !strings.HasSuffix(said.String(), want) || strings.Count(said.String(), "Stopped") != 1 {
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
				if m := s.most(); m < 400<<20 {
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

// The rest runs on a computer that exists only in what the steps read, in MB.
func (b bench) room(free, total int) {
	name := filepath.Join(b.dir, "room")
	os.WriteFile(name+".new", []byte(strconv.Itoa(free)+" "+strconv.Itoa(total)), 0o600)
	os.Rename(name+".new", name)
}

func (b bench) inRoom(script string) (*exec.Cmd, *bytes.Buffer, *bytes.Buffer) {
	out, said := &bytes.Buffer{}, &bytes.Buffer{}
	cmd := b.helper("orchestration", "heavy", "--", "bash", "-c", script)
	cmd.Env = append(cmd.Env, "HOST_TEST_ROOM="+filepath.Join(b.dir, "room"))
	cmd.Stdout, cmd.Stderr = out, said
	return cmd, out, said
}

// A first guess of 256 MB, and a step that grows to 600: more than the 512 MB it was ended at before.
// While memory is free nobody ends it.
func TestAStepThatGrowsLateFinishesWhileMemoryIsFree(t *testing.T) {
	const mb = uint64(1) << 20
	start := room{free: 1000 * mb, total: 1024 * mb}
	if before := limitBefore(start.total/4, start, nil, time.Now()); before != 512*mb {
		t.Fatal("the old limit was", gb(before))
	}
	for _, systemd := range []bool{true, false} {
		t.Run(map[bool]string{true: "systemd", false: "measured"}[systemd], func(t *testing.T) {
			if systemd {
				hasScope(t)
			}
			b := newBench(t)
			b.room(1000, 1024)
			cmd, out, said := b.inRoom(strings.Replace(eat(600), "print(", "time.sleep(1); print(", 1) + "; exit 4")
			if !systemd {
				b.withoutSystemd(cmd)
			}
			if got := code2(cmd); got != 4 || out.String() != "fits\n" || said.Len() > 0 {
				t.Errorf("gave %d: %q %q", got, out, said)
			}
			// A run with another exit code than 0 does not teach how small it is.
			if n := len((&queue{dir: b.dir}).sizes()); n > 0 {
				t.Error("remembered", n)
			}
		})
	}
}

// Memory runs out while one grows: that one ends, the two that stay inside their plan do not.
func TestOnlyTheOneThatGrewEndsWhenMemoryRunsOut(t *testing.T) {
	b := newBench(t)
	b.room(3000, 3072)
	holds := func(name string, mb, seconds int) string {
		return strings.Replace(eat(mb), "print(", "open('"+b.log+"', 'a').write('"+name+" '); time.sleep("+strconv.Itoa(seconds)+"); print(", 1)
	}
	scripts := []string{holds("one", 100, 5), holds("grown", 300, 30), holds("two", 100, 5)}
	steps, outs, saids := []*exec.Cmd{}, []*bytes.Buffer{}, []*bytes.Buffer{}
	for i, script := range scripts {
		b.known(script, run1{[]uint64{200, 60, 200}[i] << 20})
		cmd, out, said := b.inRoom(script)
		if err := cmd.Start(); err != nil {
			t.Fatal(err)
		}
		steps, outs, saids = append(steps, cmd), append(outs, out), append(saids, said)
	}
	for _, name := range []string{"one", "two", "grown"} {
		b.until(name, b.logged(name))
	}
	b.room(100, 3072)
	short := time.Now()
	if got := code(steps[1]); got != 137 || outs[1].Len() > 0 || !strings.Contains(saids[1].String(), "Stopped: this computer ran out of memory, and this step had outgrown its plan the most (it used 0.3 GB)") {
		t.Errorf("the one that grew gave %d: %q %q", got, outs[1], saids[1])
	}
	if d := time.Since(short); d > 3*time.Second {
		t.Error("only after", d)
	}
	for _, i := range []int{0, 2} {
		if got := code(steps[i]); got != 0 || outs[i].String() != "fits\n" || saids[i].Len() > 0 {
			t.Errorf("step %d gave %d: %q %q", i, got, outs[i], saids[i])
		}
	}
}

// The limit the caller gave with its own systemd-run is the one that counts, also when it is larger
// than what this program gave before: 512 MB on this computer.
func TestTheCallersOwnLimitIsKept(t *testing.T) {
	hasScope(t)
	b := newBench(t)
	b.room(1000, 1024)
	run := func(limit string) (int, string) {
		cmd, out, _ := b.inRoom("systemd-run --user --scope -q -p MemoryMax=" + limit + " -p MemorySwapMax=0 " + strings.Replace(eat(560), "print(", "time.sleep(1); print(", 1))
		return code2(cmd), out.String()
	}
	if got, out := run("700M"); got != 0 || out != "fits\n" {
		t.Errorf("under its own limit it gave %d: %q", got, out)
	}
	if got, out := run("300M"); got == 0 || out != "" {
		t.Errorf("over its own limit it gave %d: %q", got, out)
	}
}
