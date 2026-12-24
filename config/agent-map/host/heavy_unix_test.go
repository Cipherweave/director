//go:build !windows

package main

import (
	"bytes"
	"crypto/rand"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"
)

// Real processes: this test program is the helper when the variable is set.
func TestMain(m *testing.M) {
	if os.Getenv("HOST_TEST") == "1" {
		if name := os.Getenv("HOST_TEST_ROOM"); name != "" {
			// Free and total MB, as the test says.
			readRoom = func() (r room) {
				b, _ := os.ReadFile(name)
				fmt.Sscan(string(b), &r.free, &r.total)
				r.free, r.total = r.free<<20, r.total<<20
				return r
			}
		}
		main()
		os.Exit(0)
	}
	folder := runFolder()
	code := m.Run()
	if err := os.RemoveAll(folder); err != nil {
		fmt.Println("The folder of this run stays:", err)
		code = max(code, 1)
	}
	os.Exit(code)
}

// runFolder is where all tests of this run write, so that one removal ends it. A run that was killed
// or ran out of time leaves its folder, and the next one removes it: the name holds the number, the
// start and, for a sandbox that counts from 1 again, the process space of its run. Started by
// go.mjs there is one already.
func runFolder() string {
	if own := os.Getenv("DIRECTOR_RUN_FOLDER"); own != "" && own == os.TempDir() {
		dir, err := os.MkdirTemp("", "g")
		if err != nil {
			panic(err)
		}
		os.Setenv("TMPDIR", dir)
		return dir
	}
	space, _ := os.Readlink("/proc/self/ns/pid")
	space = strings.Trim(space, "pid:[]")
	all, _ := filepath.Glob(filepath.Join(os.TempDir(), "dg-*-*-"+space+"-*"))
	for _, old := range all {
		var pid int
		var start uint64
		if n, _ := fmt.Sscanf(filepath.Base(old), "dg-%d-%d-", &pid, &start); n != 2 || start == 0 {
			continue
		}
		now, _ := born(pid)
		if now != 0 && now != start || syscall.Kill(pid, 0) == syscall.ESRCH {
			os.RemoveAll(old)
		}
	}
	start, _ := born(os.Getpid())
	dir, err := os.MkdirTemp("", fmt.Sprintf("dg-%d-%d-%s-", os.Getpid(), start, space))
	if err != nil {
		panic(err)
	}
	os.Setenv("TMPDIR", dir)
	return dir
}

type bench struct {
	*testing.T
	dir, log string
}

func newBench(t *testing.T) bench {
	if free := readRoom().free; free < guess+least+gib/4 {
		t.Skipf("NOT TESTED: %s of memory is free, this needs %s", gb(free), gb(guess+least+gib/4))
	}
	t.Parallel()
	dir := t.TempDir()
	b := bench{t, dir, filepath.Join(dir, "log")}
	t.Cleanup(func() {
		// Nobody is left, and neither is a row.
		if left := (&queue{dir: dir}).steps(false); len(left) > 0 {
			t.Errorf("still in the queue: %+v", left)
		}
	})
	return b
}

func (b bench) helper(args ...string) *exec.Cmd {
	cmd := exec.Command(self(), args...)
	cmd.Env = append(os.Environ(), "HOST_TEST=1", "DIRECTOR_HEAVY_FOLDER="+b.dir, "LOG="+b.log, "DIRECTOR_HEAVY_WINDOWS="+b.windows())
	cmd.SysProcAttr = endsWithUs()
	// A program left behind holds the output open: that must fail, not wait for ever.
	cmd.WaitDelay = 10 * time.Second
	return cmd
}

// step starts one and waits until it stands in the queue, so that the order is known.
func (b bench) step(script string, also ...io.Writer) (*exec.Cmd, *bytes.Buffer) {
	b.Helper()
	said := &bytes.Buffer{}
	cmd := b.helper("orchestration", "heavy", "--", "bash", "-c", script)
	cmd.Stderr = io.MultiWriter(append(also, said)...)
	if err := cmd.Start(); err != nil {
		b.Fatal(err)
	}
	b.Cleanup(func() { syscall.Kill(cmd.Process.Pid, syscall.SIGKILL) })
	b.until("it stands in the queue, or is over already", func() bool {
		if gone(cmd.Process.Pid) {
			return true
		}
		for _, s := range (&queue{dir: b.dir}).steps(false) {
			if s.PID == cmd.Process.Pid {
				return true
			}
		}
		return false
	})
	return cmd, said
}

func (b bench) until(what string, ok func() bool) {
	b.Helper()
	for end := time.Now().Add(20 * time.Second); !ok(); time.Sleep(10 * time.Millisecond) {
		if time.Now().After(end) {
			b.Fatalf("not within 20 s: %s\n%s", what, b.read())
		}
	}
}

func (b bench) read() string { s, _ := os.ReadFile(b.log); return string(s) }
func (b bench) logged(s string) func() bool {
	return func() bool { return strings.Contains(b.read(), s) }
}

// known says what a command took before, as if it had run.
func (b bench) known(script string, r run1) {
	q := &queue{dir: b.dir}
	_, q.key = identity([]string{"bash", "-c", script})
	q.learn(r, true)
}

// large says that a command took so much that no second one fits beside it.
func (b bench) large(script string) string {
	b.known(script, run1{readRoom().free / 2})
	return script
}

// windows is a Windows with much free memory.
func (b bench) windows() string {
	name := filepath.Join(b.dir, "windows")
	os.WriteFile(name, []byte("#!/bin/bash\necho $$ >> $0.pids\nwhile echo 99999999999; do read -t 0.5; [ $? -gt 128 ] || exit; done\n"), 0o700)
	return name
}

func gone(pid int) bool { _, ok := birth(pid); return !ok }
func code(cmd *exec.Cmd) int {
	cmd.Wait()
	return cmd.ProcessState.ExitCode()
}

func TestOutputInputAndCodePass(t *testing.T) {
	b := newBench(t)
	for script, want := range map[string]int{"exit 0": 0, "exit 3": 3, "exit 137": 137, "kill -9 $$": 137, "kill -TERM $$": 143} {
		cmd := b.helper("orchestration", "heavy", "--", "bash", "-c", script)
		if got := code2(cmd); got != want {
			t.Errorf("%s gave %d", script, got)
		}
	}
	data := make([]byte, 3<<20)
	rand.Read(data)
	var out, errs bytes.Buffer
	cmd := b.helper("orchestration", "heavy", "--", "bash", "-c", "tee /dev/stderr; ps -o nice= -p $$ >> $LOG")
	cmd.Stdin, cmd.Stdout, cmd.Stderr = bytes.NewReader(data), &out, &errs
	if code2(cmd) != 0 || !bytes.Equal(out.Bytes(), data) || !bytes.Equal(errs.Bytes(), data) {
		t.Errorf("the output changed: %d and %d bytes", out.Len(), errs.Len())
	}
	if n, _ := strconv.Atoi(strings.TrimSpace(b.read())); n < 10 {
		t.Error("not at low priority:", n)
	}
	if got := code2(b.helper("orchestration", "heavy", "--", "no-such-program")); got != 127 {
		t.Error("a wrong name gave", got)
	}
	if got := code2(b.helper("orchestration", "heavy")); got != 2 {
		t.Error("no command gave", got)
	}
}

func code2(cmd *exec.Cmd) int { cmd.Run(); return cmd.ProcessState.ExitCode() }

func TestThreeInOrderOneAtATime(t *testing.T) {
	b := newBench(t)
	var steps []*exec.Cmd
	var said []*bytes.Buffer
	third, err := os.Create(b.log + ".third")
	if err != nil {
		t.Fatal(err)
	}
	defer third.Close()
	// Each of the first two goes on until the third has said its place, however busy the computer is.
	for n, until := range []string{"2 before you", "1 before you", ""} {
		n := strconv.Itoa(n + 1)
		wait := "for i in $(seq 200); do grep -q '" + until + "' $LOG.third && break; sleep 0.1; done"
		also := []io.Writer{}
		if until == "" {
			wait, also = "true", append(also, third)
		}
		c, s := b.step(b.large("echo in"+n+" >> $LOG; "+wait+"; echo out"+n+" >> $LOG"), also...)
		steps, said = append(steps, c), append(said, s)
	}
	for i, c := range steps {
		if got := code(c); got != 0 {
			t.Error(i, "gave", got)
		}
	}
	if want := "in1 out1 in2 out2 in3 out3"; strings.Join(strings.Fields(b.read()), " ") != want {
		t.Errorf("order: %s", b.read())
	}
	text := said[2].String()
	two, one := strings.Index(text, "Waiting for a turn, 2 before you. Running now: bash ("), strings.Index(text, "Waiting for a turn, 1 before you.")
	if said[0].Len() > 0 || two < 0 || one < two || !strings.Contains(text, "Started after waiting ") || strings.Count(text, "\n") > 4 {
		t.Errorf("the first said %q, the third %q", said[0], text)
	}
}

func TestTenLargeOnesAtTheSameMomentNeverOverlap(t *testing.T) {
	b := newBench(t)
	steps := []*exec.Cmd{}
	script := b.large("mkdir $LOG.one || echo two >> $LOG; sleep 0.1; rmdir $LOG.one; echo ran >> $LOG")
	for range 10 {
		c := b.helper("orchestration", "heavy", "--", "bash", "-c", script)
		if c.Start() != nil {
			t.Fatal("not started")
		}
		steps = append(steps, c)
	}
	for _, c := range steps {
		if got := code(c); got != 0 {
			t.Error("gave", got)
		}
	}
	if b.read() != strings.Repeat("ran\n", 10) {
		t.Errorf("%q", b.read())
	}
}

func TestAKilledWaiterLeaves(t *testing.T) {
	b := newBench(t)
	first, _ := b.step(b.large("sleep 2; echo first >> $LOG"))
	second, _ := b.step(b.large("echo second >> $LOG"))
	third, said := b.step(b.large("echo third >> $LOG"))
	time.Sleep(400 * time.Millisecond)
	second.Process.Kill()
	second.Wait()
	killed := time.Now()
	b.until("the third moves up", func() bool { return len((&queue{dir: b.dir}).steps(false)) == 2 })
	if d := time.Since(killed); d > time.Second {
		t.Error("it left only after", d)
	}
	if code(first) != 0 || code(third) != 0 || b.read() != "first\nthird\n" {
		t.Errorf("%q, the third said %q", b.read(), said)
	}
}

func TestTwoThatFitRunTogether(t *testing.T) {
	b := newBench(t)
	script := func(me, other string) string {
		return "echo " + me + " >> $LOG; for i in $(seq 100); do grep -q " + other + " $LOG && exit 0; sleep 0.1; done; exit 1"
	}
	one, two := script("one", "two"), script("two", "one")
	b.known(one, run1{50 << 20})
	b.known(two, run1{50 << 20})
	first, _ := b.step(one)
	second, _ := b.step(two)
	if code(first) != 0 || code(second) != 0 {
		t.Errorf("they did not run at the same time: %q", b.read())
	}
}

func TestAStepInsideAStepDoesNotWaitForItself(t *testing.T) {
	b := newBench(t)
	began := time.Now()
	own, _ := os.Executable()
	c, said := b.step(`director() { "` + own + `" orchestration heavy -- "$@"; }; director bash -c "echo inner >> \$LOG; exit 5"`)
	if got := code(c); got != 5 || b.read() != "inner\n" || time.Since(began) > 10*time.Second || said.Len() > 0 {
		t.Errorf("gave %d: %q %q", got, b.read(), said)
	}
	// The mark of a step that is over does not let anybody pass.
	holder, _ := b.step(b.large("sleep 1.5; echo holder >> $LOG"))
	late := b.helper("orchestration", "heavy", "--", "bash", "-c", b.large("echo late >> $LOG"))
	late.Env = append(late.Env, turnMark+"=12345")
	if code2(late) != 0 || code(holder) != 0 || b.read() != "inner\nholder\nlate\n" {
		t.Errorf("%q", b.read())
	}
}

func TestCopiesOfOneProjectShareTheirSizes(t *testing.T) {
	dir, _ := filepath.EvalSymlinks(t.TempDir())
	t.Setenv("GIT_CEILING_DIRECTORIES", dir)
	git := func(args ...string) {
		if out, err := exec.Command("git", append([]string{"-C", filepath.Join(dir, "main"), "-c", "user.name=a", "-c", "user.email=a@b.c"}, args...)...).CombinedOutput(); err != nil {
			t.Fatalf("%v: %s", args, out)
		}
	}
	os.MkdirAll(filepath.Join(dir, "main"), 0o700)
	git("init", "-q")
	git("commit", "-q", "--allow-empty", "-m", "one")
	git("worktree", "add", "-q", "../copy")
	os.MkdirAll(filepath.Join(dir, "plain"), 0o700)
	name := func(folder string) string {
		t.Chdir(filepath.Join(dir, folder))
		cwd, _ := os.Getwd()
		project, key := identity([]string{"build", cwd + "/out"})
		return filepath.Base(project) + " " + key
	}
	if a, b, c := name("main"), name("copy"), name("plain"); a != b || a == c || !strings.HasPrefix(c, "plain ") {
		t.Error(a, b, c)
	}
}

func TestTheAppIsToldThePlannedSize(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("DIRECTOR_HEAVY_FOLDER", dir)
	q, err := join([]string{"true"})
	if err != nil {
		t.Fatal(err)
	}
	defer q.leave()
	q.me.Began, q.me.Memory, q.me.High = time.Now().Add(-time.Minute).Unix(), 5<<20, 5<<20
	if err := q.write(); err != nil {
		t.Fatal(err)
	}
	// Another process reads it, as the host does: its own open file cannot take the lock.
	rows := heavyRows()
	if len(rows) != 1 || rows[0]["need"] != uint64(5<<20) {
		t.Errorf("%v", rows)
	}
}

// Hosts from before 23 December 2026 share the list for a while: their rows have no rise and a fixed
// guess, and they read ours.
func TestAnOlderHostSharesTheList(t *testing.T) {
	q := &queue{dir: t.TempDir(), usual: gib / 2}
	row := fmt.Sprintf(`{"place":7,"pid":1,"name":"a","project":"b","began":%d,"need":%d,"known":false,"memory":5,"high":%d,"limit":9}`,
		time.Now().Add(-time.Hour).Unix(), guess, 2*gib)
	name := filepath.Join(q.dir, "00000000000000000007.step")
	os.WriteFile(name, []byte(row), 0o600)
	f, _ := os.OpenFile(name, os.O_RDWR, 0)
	defer f.Close()
	tryLock(f)
	all := q.steps(false)
	if len(all) != 1 || all[0].Need != gib/2 || all[0].plan(time.Now()) != 2*gib {
		t.Fatalf("%+v", all)
	}
	ours, _ := json.Marshal(all[0])
	for _, field := range []string{"place", "pid", "name", "project", "began", "need", "known", "memory", "high", "limit"} {
		if !strings.Contains(string(ours), `"`+field+`":`) {
			t.Error("an older host misses", field)
		}
	}
}
