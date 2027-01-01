package main

import (
	"bufio"
	"director/host/keeper"
	"encoding/json"
	"io"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"
)

type report struct {
	Tasks     int
	Jobs      []job
	Processes []point
	Program   *struct{ PID int }
}

type session struct {
	cmd     *exec.Cmd
	in      io.Closer
	reports chan report
}

// open starts a program under the real host, with a token as every Director session has.
func open(t *testing.T, mode, token string, args ...string) session {
	cmd := exec.Command(self(), append([]string{"--host", mode}, args...)...)
	cmd.Env = append(os.Environ(), "HOST_TEST=1", "DIRECTOR_CALLER="+token)
	in, _ := cmd.StdinPipe()
	if mode == "interactive" {
		io.WriteString(in, `{"rows":24,"cols":80}`+"\n")
	}
	lines, _ := cmd.StderrPipe()
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	s := session{cmd, in, make(chan report, 500)}
	go func() {
		defer close(s.reports)
		for scan := bufio.NewScanner(lines); scan.Scan(); {
			var r report
			if json.Unmarshal(scan.Bytes(), &r) == nil {
				s.reports <- r
			}
		}
	}()
	t.Cleanup(func() { in.Close(); cmd.Process.Kill(); cmd.Wait() })
	return s
}

func (s session) find(t *testing.T, what string, ok func(report) bool) report {
	t.Helper()
	// Long, for a slow computer: a test that is green ends at once.
	end := time.After(40 * time.Second)
	var last report
	for {
		select {
		case r, open := <-s.reports:
			if !open {
				t.Fatalf("ended before: %s. The last: %+v", what, last)
			}
			if last = r; ok(r) {
				return r
			}
		case <-end:
			t.Fatalf("never: %s. The last: %+v", what, last)
		}
	}
}

func pidIn(t *testing.T, path string) int {
	t.Helper()
	for end := time.Now().Add(40 * time.Second); time.Now().Before(end); time.Sleep(20 * time.Millisecond) {
		b, _ := os.ReadFile(path)
		if pid, _ := strconv.Atoi(strings.TrimSpace(string(b))); pid > 0 && strings.HasSuffix(string(b), "\n") {
			return pid
		}
	}
	t.Fatal("no process number in", path)
	return 0
}

func ends(pid int, within time.Duration) bool {
	for end := time.Now().Add(within); time.Now().Before(end); time.Sleep(20 * time.Millisecond) {
		if gone(pid) {
			return true
		}
	}
	return false
}

// The case Linux solves by itself: a worker that left its parent and its session at once. It is
// shown with its last line, counted, and ended with the chat. Node, as a real agent program is:
// macOS hides the environment of its own programs.
func TestADetachedWorkerStaysInTheSession(t *testing.T) {
	node, err := exec.LookPath("node")
	if err != nil {
		t.Fatal("this check needs node")
	}
	dir := t.TempDir()
	worker := filepath.Join(dir, "codex")
	os.WriteFile(worker, []byte(`require('fs').writeFileSync(process.argv[2], process.pid + '\n'); console.log('first'); console.log('Reading the brief'); setInterval(() => {}, 1000)`), 0o600)
	start := `const fs=require('fs');const out=fs.openSync(process.argv[3],'w');require('child_process').spawn(process.execPath,[process.argv[1],process.argv[2]],{detached:true,stdio:['ignore',out,out]}).unref();process.exit()`
	for _, mode := range []string{"session", "interactive"} {
		t.Run(mode, func(t *testing.T) {
			number := filepath.Join(dir, mode+".pid")
			s := open(t, mode, "token-"+mode, "/bin/bash", "-c", `"$1" -e "$2" "$3" "$4" "$5"; sleep 60`, "program", node, start, worker, number, filepath.Join(dir, mode+".log"))
			pid := pidIn(t, number)
			r := s.find(t, "the worker with its last line", func(r report) bool {
				for _, j := range r.Jobs {
					if j.PID == pid && j.Line == "Reading the brief" {
						return true
					}
				}
				return false
			})
			for _, j := range r.Jobs {
				if j.PID == pid && (!j.Top || !strings.Contains(j.Cmd, worker)) {
					t.Errorf("%+v", j)
				}
			}
			s.in.Close()
			if !ends(pid, 20*time.Second) {
				t.Error("the worker outlived its session")
			}
			if err := s.cmd.Wait(); err != nil {
				t.Error("the host did not end cleanly:", err)
			}
		})
	}
}

// The moment in which a parent has ended and the system has not yet moved its children.
func TestAnOrphanIsNeverLostBetweenTwoLooks(t *testing.T) {
	const me, shell, worker, stranger = 900010, 900020, 900030, 900040
	f := family{known: map[int]uint64{}, strangers: map[int]uint64{}, sessions: map[int]bool{}, groups: map[int]bool{}}
	table := func(parent int, with bool) map[int]proc {
		rows := map[int]proc{me: {1, me, 100}, worker: {parent, worker, 120}, stranger: {1, stranger, 130}}
		if with {
			rows[shell] = proc{me, shell, 110}
		}
		return rows
	}
	f.settle(table(shell, true), me)
	for _, step := range []map[int]proc{table(shell, false), table(1, false), table(1, false)} {
		if f.settle(step, me); !slices.Equal(f.under[me], []int{worker}) {
			t.Fatalf("below us: %v", f.under[me])
		}
	}
	reused := table(1, false)
	reused[worker] = proc{1, worker, 500}
	if f.settle(reused, me); len(f.under[me]) > 0 {
		t.Error("another process with the same number is not ours")
	}
}

// The keeper is an orphan in its own group once its owner is killed, and must not end itself first.
func TestAnOrphanedKeeperIsNotBelowItself(t *testing.T) {
	const me, command, worker = 900010, 900020, 900030
	f := family{known: map[int]uint64{}, strangers: map[int]uint64{}, sessions: map[int]bool{}, groups: map[int]bool{me: true}}
	for _, parent := range []int{900001, 1} {
		f.settle(map[int]proc{me: {parent, me, 100}, command: {me, me, 110}, worker: {1, me, 120}}, me)
		if !slices.Equal(f.under[me], []int{command, worker}) {
			t.Fatalf("below us: %v", f.under[me])
		}
	}
}

// The program ends after the host looked for ended children and before it reads the process table:
// the table no longer has it, and its end must still be told.
func TestAnEndBetweenReapAndLookIsStillTold(t *testing.T) {
	cmd := exec.Command("/bin/bash", "-c", "sleep 0.3; exit 4")
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	kin.Lock()
	at, rows, under := kin.at, kin.rows, kin.under
	// A reading without the program, which stays the newest one.
	kin.at, kin.rows, kin.under = time.Now().Add(time.Hour), map[int]proc{}, map[int][]int{}
	kin.Unlock()
	defer func() {
		kin.Lock()
		kin.at, kin.rows, kin.under = at, rows, under
		kin.Unlock()
		untold = 0
	}()
	untold = cmd.Process.Pid
	if !stop() || untold != 0 {
		t.Error("the host was done before it told how the program ended")
	}
}

// Another program of the same person that lost its parent is never touched.
func TestAStrangerIsLeftAlone(t *testing.T) {
	number := filepath.Join(t.TempDir(), "pid")
	s := open(t, "session", "mine", "/bin/bash", "-c", "sleep 60")
	r := s.find(t, "the program", func(r report) bool { return r.Program != nil })
	if err := exec.Command("/bin/bash", "-c", `sleep 61 > /dev/null 2>&1 & echo $! > "$0"`, number).Run(); err != nil {
		t.Fatal(err)
	}
	stranger := pidIn(t, number)
	defer syscall.Kill(stranger, syscall.SIGKILL)
	s.find(t, "two more readings", func(r report) bool { return len(r.Processes) > 0 })
	s.in.Close()
	if !ends(r.Program.PID, 20*time.Second) {
		t.Error("the program outlived its session")
	}
	s.cmd.Wait()
	if gone(stranger) {
		t.Error("a program that is not ours was ended")
	}
}

// A chat whose owner is killed must not go on unseen, or it could be opened a second time.
func TestAKilledOwnerTakesTheProgramAlong(t *testing.T) {
	for _, mode := range []string{"session", "interactive"} {
		s := open(t, mode, "killed", "/bin/bash", "-c", `trap "" HUP TERM; while :; do sleep 0.2; done`)
		r := s.find(t, "the program", func(r report) bool { return r.Program != nil })
		s.find(t, "a reading", func(r report) bool { return len(r.Processes) > 0 })
		s.cmd.Process.Kill()
		if !ends(r.Program.PID, 20*time.Second) {
			syscall.Kill(r.Program.PID, syscall.SIGKILL)
			t.Error(mode, "outlived its killed owner")
		}
	}
}

func TestOneChatOpensOnce(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("DIRECTOR_DATA", dir)
	chat := []string{"/bin/bash", "-c", "sleep 60", "program", "--session-id", "0f0f0f0f-0000-4000-8000-000000000001"}
	first := open(t, "session", "a", chat...)
	first.find(t, "the program", func(r report) bool { return r.Program != nil })
	second := open(t, "session", "b", chat...)
	if second.cmd.Wait(); second.cmd.ProcessState.ExitCode() != refusedExit {
		t.Error("a second start gave", second.cmd.ProcessState.ExitCode())
	}
	first.cmd.Process.Kill()
	third := open(t, "session", "c", chat...)
	third.find(t, "the chat opens again after a crash", func(r report) bool { return r.Program != nil })
}

func TestTheHostTellsMemoryAndProcessor(t *testing.T) {
	dir := t.TempDir()
	hog := `import sys,time
b=bytearray(int(sys.argv[2])<<20)
for i in range(0,len(b),4096): b[i]=i//4096%251+1
open(sys.argv[3],"w").close()
end=time.time()+90
while time.time()<end:
  if sys.argv[1]=="keep": time.sleep(0.1)`
	s := open(t, "session", "sizes", "/bin/bash", "-c", `python3 -c "$0" keep 100 "$1/keep" & python3 -c "$0" busy 50 "$1/busy" & wait`, hog, dir)
	// Not the clock but the two programs say when they have their memory.
	for end := time.Now().Add(60 * time.Second); ; time.Sleep(50 * time.Millisecond) {
		if full, _ := filepath.Glob(filepath.Join(dir, "*")); len(full) == 2 {
			break
		}
		if time.Now().After(end) {
			t.Fatal("the two programs did not get their memory")
		}
	}
	r := s.find(t, "150 MB and one busy core", func(r report) bool {
		var memory uint64
		cpu := 0.0
		for _, p := range r.Processes {
			memory, cpu = memory+p.Memory, cpu+p.CPU
		}
		return memory > 145<<20 && memory < 320<<20 && cpu > 50 && cpu < 130
	})
	t.Logf("%+v", r.Processes)
}

func TestTheComputerIsRead(t *testing.T) {
	now, err := keeper.NewReader(nil).Read()
	if err != nil || now.Total[keeper.Local] < 2<<30 || now.Free[keeper.Local] == 0 || now.Free[keeper.Local] > now.Total[keeper.Local] {
		t.Errorf("%+v", now)
	}
}

func TestTheCommandReachesTheApp(t *testing.T) {
	path := filepath.Join(t.TempDir(), "s")
	if len(path) > 100 {
		dir, _ := os.MkdirTemp("/tmp", "d")
		defer os.RemoveAll(dir)
		path = filepath.Join(dir, "s")
	}
	app, err := net.Listen("unix", path)
	if err != nil {
		t.Fatal(err)
	}
	defer app.Close()
	go func() {
		c, err := app.Accept()
		if err == nil {
			bufio.NewReader(c).ReadString('\n')
			io.WriteString(c, `{"ok":true,"result":"connected"}`)
			c.Close()
		}
	}()
	cmd := exec.Command(self(), "ping")
	cmd.Env = append(os.Environ(), "HOST_TEST=1", "DIRECTOR_SOCKET="+path)
	if out, err := cmd.CombinedOutput(); err != nil || strings.TrimSpace(string(out)) != `"connected"` {
		t.Errorf("%v %q", err, out)
	}
}
