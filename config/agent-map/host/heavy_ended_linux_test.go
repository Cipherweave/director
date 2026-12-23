package main

import (
	"bufio"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"
)

// chat runs a script as the program of a chat, under a real host. $STEP begins a heavy step.
type chatRun struct {
	cmd  *exec.Cmd
	stop func()
	sync.Mutex
	told map[string]ending
}

func (b bench) chat(script string) *chatRun {
	exe, _ := os.Executable()
	cmd := b.helper("--host", "session", "/bin/bash", "-c", script)
	cmd.Env = append(cmd.Env, "DIRECTOR_CALLER=water", "STEP="+exe+" orchestration heavy --", "OUT="+filepath.Join(b.dir, "out.txt"))
	in, _ := cmd.StdinPipe()
	out, _ := cmd.StderrPipe()
	if err := cmd.Start(); err != nil {
		b.Fatal(err)
	}
	s := &chatRun{cmd: cmd, told: map[string]ending{}}
	read := make(chan struct{})
	go func() {
		defer close(read)
		for lines := bufio.NewScanner(out); lines.Scan(); {
			var l struct{ HeavyEnded []ending }
			if json.Unmarshal(lines.Bytes(), &l) == nil {
				s.Lock()
				for _, e := range l.HeavyEnded {
					s.told[e.ID] = e
				}
				s.Unlock()
			}
		}
	}()
	s.stop = sync.OnceFunc(func() { in.Close(); <-read; cmd.Wait() })
	b.Cleanup(s.stop)
	return s
}

func (s *chatRun) all() (list []ending) {
	s.Lock()
	defer s.Unlock()
	for _, e := range s.told {
		list = append(list, e)
	}
	return
}

func (b bench) ends() int {
	names, _ := filepath.Glob(filepath.Join(b.dir, "*.end"))
	return len(names)
}
func (b bench) running() (list []step) { return (&queue{dir: b.dir}).steps(false) }

const until = `until [ -e $LOG.go ]; do sleep 0.05; done`

// closed: the shell that waits for the step is ended, the step goes on.
const closed = `bash -c '$STEP bash -c "echo ready >> $LOG; ` + until + `; exit $CODE" > $OUT; :' & W=$!
until [ -e $LOG ]; do sleep 0.05; done; sleep 0.3; kill -9 $W; echo closed >> $LOG; sleep 60`

func TestTheEndOfAStepNobodyWaitsForIsTold(t *testing.T) {
	for code, passed := range map[string]bool{"0": true, "3": false} {
		t.Run("exit "+code, func(t *testing.T) {
			b := newBench(t)
			c := b.chat("export CODE=" + code + "; " + closed)
			b.until("the waiter is closed", b.logged("closed"))
			if l := b.running(); len(l) != 1 || l[0].Owner != mark("water") {
				t.Fatalf("it does not go on: %+v", l)
			}
			if b.ends() > 0 {
				t.Fatal("told before its end")
			}
			os.WriteFile(b.log+".go", nil, 0o600)
			b.until("the end is told", func() bool { return len(c.all()) > 0 })
			e := c.all()[0]
			if e.Passed != passed || e.Owner != mark("water") || e.Name != "bash" || e.Log != filepath.Join(b.dir, "out.txt") || time.Since(time.UnixMilli(e.At)) > time.Minute {
				t.Errorf("%+v", e)
			}
			// Another host tells the same one, and a new one begins with those from before.
			other := b.chat("sleep 60")
			b.until("a second host tells it", func() bool { return len(other.all()) > 0 })
			if o := other.all(); len(o) != 1 || o[0] != e || b.ends() != 1 {
				t.Errorf("%+v, %d files", o, b.ends())
			}
		})
	}
}

func TestAKilledStepNobodyWaitsForFailed(t *testing.T) {
	b := newBench(t)
	c := b.chat("export CODE=0; " + closed)
	b.until("the waiter is closed", b.logged("closed"))
	b.until("the step knows it", func() bool { l := b.running(); return len(l) == 1 && l[0].Alone })
	syscall.Kill(b.running()[0].PID, syscall.SIGKILL)
	b.until("the end is told", func() bool { return len(c.all()) > 0 })
	if e := c.all()[0]; e.Passed || e.Log == "" {
		t.Errorf("%+v", e)
	}
}

// Left running on purpose: the shell that started it was gone before the step began.
func TestAStepLeftBehindIsTold(t *testing.T) {
	b := newBench(t)
	c := b.chat(`(nohup $STEP bash -c "sleep 0.5" 2>/dev/null | cat > /dev/null &); sleep 60`)
	b.until("the end is told", func() bool { return len(c.all()) > 0 })
	if e := c.all()[0]; !e.Passed || e.Log != "" {
		t.Errorf("%+v", e)
	}
}

// The program sees these ends by itself: in front, in its own background, and when the chat closes.
func TestAStepSomebodyWaitsForIsNotTold(t *testing.T) {
	for name, script := range map[string]string{
		"in front":         `$STEP bash -c "sleep 1.2"; echo over >> $LOG; sleep 60`,
		"in background":    `bash -c '$STEP bash -c "sleep 1.2"; exit 4' & wait; echo over >> $LOG; sleep 60`,
		"stopped with all": `bash -c '$STEP bash -c "echo over >> $LOG; sleep 60"; :' & wait; sleep 60`,
	} {
		t.Run(name, func(t *testing.T) {
			b := newBench(t)
			c := b.chat(script)
			b.until("it is over", b.logged("over"))
			if strings.HasPrefix(name, "stopped") {
				time.Sleep(1500 * time.Millisecond)
				c.stop()
				b.until("the step went with its chat", func() bool { return len(b.running()) == 0 })
			}
			if n := b.ends(); n != 0 || len(c.all()) != 0 {
				t.Errorf("%d told", n)
			}
		})
	}
}

func TestOldEndingsLeave(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("DIRECTOR_HEAVY_FOLDER", dir)
	q := &queue{dir: dir}
	ages := []time.Duration{endingKept + time.Hour, endingKept + time.Hour, time.Hour, 0}
	for i, age := range ages {
		q.leaves(step{Place: int64(i + 1), Name: "bash", origin: origin{Owner: "x", Alone: true}}, true)
		at := time.Now().Add(-age)
		os.Chtimes(filepath.Join(dir, fmt.Sprintf("%020d.end", i+1)), at, at)
	}
	// The file of the second one, killed, is still there: without its ending it would be told again.
	os.WriteFile(filepath.Join(dir, fmt.Sprintf("%020d.step", 2)), nil, 0o600)
	ids := func() (all string) {
		for _, e := range heavyEnded() {
			all += e.ID
		}
		return
	}
	if got, left := ids(), (bench{T: t, dir: dir}).ends(); got != "34" || left != 3 {
		t.Errorf("a new host tells %s, %d are left", got, left)
	}
	defer func(at time.Time) { began = at }(began)
	began = began.Add(-time.Hour)
	if got := ids(); got != "4" {
		t.Errorf("an older host tells %s", got)
	}
}
