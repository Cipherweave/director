package main

import (
	"bufio"
	"encoding/json"
	"math"
	"os/exec"
	"strconv"
	"strings"
	"testing"
)

// hog takes memory and keeps it, or shares it with a second process, or keeps one core busy.
const hog = `import os,sys,time
kind,mb=sys.argv[1],int(sys.argv[2])
b=os.urandom(1<<20)*mb
if kind=="share" and os.fork()==0: time.sleep(60)
while kind=="busy": pass
time.sleep(60)`

func near(got, want uint64) bool { return math.Abs(float64(got)-float64(want)) <= 0.1*float64(want) }

// rss is what the system's own tool says.
func rss(pids ...int) (sum uint64) {
	for _, pid := range pids {
		out, _ := exec.Command("ps", "-o", "rss=", "-p", strconv.Itoa(pid)).Output()
		n, _ := strconv.ParseUint(strings.TrimSpace(string(out)), 10, 64)
		sum += n * 1024
	}
	return sum
}

type line struct {
	Tasks     int
	Processes []point
	Heavy     []struct {
		Project      string
		Waiting      bool
		Memory, Need uint64
	}
	Ubuntu map[string]uint64
}

// listen starts a session under the host and gives every line of its list.
func (b bench) listen(script string) <-chan line {
	cmd := b.helper("--host", "session", "/bin/bash", "-c", script)
	in, _ := cmd.StdinPipe()
	out, _ := cmd.StderrPipe()
	if err := cmd.Start(); err != nil {
		b.Fatal(err)
	}
	lines := make(chan line, 100)
	go func() {
		defer close(lines)
		for s := bufio.NewScanner(out); s.Scan(); {
			var l line
			if strings.HasPrefix(s.Text(), `{"heavy"`) && json.Unmarshal(s.Bytes(), &l) == nil {
				lines <- l
			}
		}
	}()
	b.Cleanup(func() { in.Close(); cmd.Wait() })
	return lines
}

func (b bench) find(lines <-chan line, what string, ok func(line) bool) line {
	b.Helper()
	var last line
	for range 12 {
		l, open := <-lines
		if !open {
			break
		}
		if last = l; ok(l) {
			return l
		}
	}
	b.Fatalf("never: %s. The last: %+v", what, last)
	return last
}

func total(l line) (memory uint64, cpu float64, pids []int) {
	for _, p := range l.Processes {
		memory, cpu, pids = memory+p.Memory, cpu+p.CPU, append(pids, p.PID)
	}
	return
}

func TestTheHostTellsMemoryAndProcessor(t *testing.T) {
	b := newBench(t)
	lines := b.listen("python3 -c '" + hog + "' keep 300 & python3 -c '" + hog + "' busy 150 & wait")
	l := b.find(lines, "450 MB and one busy core", func(l line) bool {
		memory, cpu, _ := total(l)
		return memory > 440<<20 && cpu > 60
	})
	memory, cpu, pids := total(l)
	system := rss(pids...)
	t.Logf("told %d MB, the system %d MB, %.0f%% of one core, %d processes", memory>>20, system>>20, cpu, len(pids))
	if !near(memory, system) || len(pids) != 3 || cpu > 115 {
		t.Error("memory or processor is wrong")
	}
	seen := map[int]bool{}
	for _, p := range pids {
		if seen[p] {
			t.Error("twice:", p)
		}
		seen[p] = true
	}
	if inWindows() {
		m := numbers("/proc/meminfo", "MemTotal", "MemAvailable")
		if l.Ubuntu["total"] != m["MemTotal"] || l.Ubuntu["unused"] == 0 || math.Abs(float64(l.Ubuntu["free"])-float64(m["MemAvailable"])) > float64(gib) {
			t.Errorf("%v but %v", l.Ubuntu, m)
		}
	} else if l.Ubuntu != nil {
		t.Error("a plain Linux is no Ubuntu in Windows")
	}
	// It goes on although nothing changes.
	for range 2 {
		b.find(lines, "another reading", func(l line) bool { return len(l.Processes) == 3 })
	}
}

func TestSharedMemoryCountsOnce(t *testing.T) {
	b := newBench(t)
	l := b.find(b.listen("exec python3 -c '"+hog+"' share 200"), "two processes", func(l line) bool {
		memory, _, pids := total(l)
		return len(pids) == 2 && memory > 190<<20
	})
	memory, _, pids := total(l)
	t.Logf("told %d MB; added up by itself ps says %d MB", memory>>20, rss(pids...)>>20)
	if memory > 230<<20 {
		t.Error("counted twice")
	}
}

func TestAHeavyStepIsToldApartAndLearned(t *testing.T) {
	b := newBench(t)
	script := "python3 -c '" + strings.ReplaceAll(hog, "60", "4") + "' keep 300"
	lines := b.listen(`"$(readlink /proc/$PPID/exe)" orchestration heavy -- bash -c "` + strings.ReplaceAll(script, `"`, `\"`) + `" & sleep 60`)
	l := b.find(lines, "the step with its memory", func(l line) bool {
		return len(l.Heavy) == 1 && !l.Heavy[0].Waiting && l.Heavy[0].Memory > 290<<20
	})
	if memory, _, _ := total(l); memory > 30<<20 || l.Heavy[0].Project == "" || l.Heavy[0].Need != guess {
		t.Errorf("it counts as a part of the agent, or a field is missing: %d MB, %+v", memory>>20, l.Heavy)
	}
	b.find(lines, "the step is gone", func(l line) bool { return len(l.Heavy) == 0 })
	for _, s := range (&queue{dir: b.dir}).sizes() {
		memory, _, seconds := s.most()
		t.Logf("learned %d MB, %.1f s", memory>>20, seconds)
		if !near(memory, 312<<20) || seconds < 3 || seconds > 20 {
			t.Error("learned a wrong size")
		}
		return
	}
	t.Error("nothing learned")
}
