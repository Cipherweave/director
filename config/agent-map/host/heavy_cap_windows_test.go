package main

import (
	"bufio"
	"bytes"
	"fmt"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"testing"
	"time"

	w "golang.org/x/sys/windows"
)

// Real processes: this test program is the helper, or a command that takes memory.
func TestMain(m *testing.M) {
	if os.Getenv("HOST_TEST") == "1" {
		main()
		os.Exit(0)
	}
	os.Exit(m.Run())
}

// Not a test: what a step below runs. It takes the MB of EAT, bit by bit, and touches them.
func TestEat(t *testing.T) {
	mb, _ := strconv.Atoi(os.Getenv("EAT"))
	if mb == 0 {
		return
	}
	if os.Getenv("EAT_WAIT") == "1" {
		fmt.Println(os.Getpid())
		time.Sleep(time.Minute)
	}
	kept := [][]byte{}
	for range mb / 20 {
		kept = append(kept, bytes.Repeat([]byte("x"), 20<<20))
		time.Sleep(10 * time.Millisecond)
	}
	os.Stdout.WriteString("fits\n")
	os.Exit(len(kept) - mb/20 + 4)
}

func eatStep(t *testing.T, more ...string) *exec.Cmd {
	exe, _ := os.Executable()
	step := []string{"cmd.exe", "/c", "set HOST_TEST=&& " + exe + " -test.run TestEat"}
	// As if it had run before and was small, so that it need not wait for the room of a new one.
	q := &queue{dir: t.TempDir()}
	_, q.key = identity(step)
	q.learn(run1{50 << 20, 1, 1}, true)
	cmd := exec.Command(exe, append([]string{"orchestration", "heavy", "--"}, step...)...)
	cmd.Env = append(append(os.Environ(), "HOST_TEST=1", "DIRECTOR_HEAVY_LIMIT_MB=200", "DIRECTOR_HEAVY_FOLDER="+q.dir), more...)
	return cmd
}

// Killed: what the command started, two programs down and in the job of the limit, ends too.
func TestAKilledStepEndsAllItStarted(t *testing.T) {
	cmd := eatStep(t, "EAT=20", "EAT_WAIT=1")
	out, _ := cmd.StdoutPipe()
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	line, _ := bufio.NewReader(out).ReadString('\n')
	pid, _ := strconv.Atoi(strings.TrimSpace(line))
	p, err := w.OpenProcess(w.SYNCHRONIZE, false, uint32(pid))
	cmd.Process.Kill()
	if err != nil {
		t.Fatalf("%q: %v", line, err)
	}
	defer w.CloseHandle(p)
	if how, _ := w.WaitForSingleObject(p, 3000); how != w.WAIT_OBJECT_0 {
		t.Error("still runs")
	}
	cmd.Wait()
}

// The limits are small: nothing here can fill the memory.
func TestTheLimitOfAStep(t *testing.T) {
	if free := readRoom().free; free < 2*least {
		t.Skipf("NOT TESTED: %s of memory is free", gb(free))
	}
	for eat, want := range map[string]int{"100": 4, "400": 137} {
		var out, said bytes.Buffer
		cmd := eatStep(t, "EAT="+eat)
		cmd.Stdout, cmd.Stderr = &out, &said
		cmd.Run()
		if got := cmd.ProcessState.ExitCode(); got != want {
			t.Errorf("%s MB gave %d: %q %q", eat, got, &out, &said)
		}
		if strings.Contains(out.String(), "fits") != (want == 4) || strings.Contains(said.String(), "Stopped: this step used more than 0.2 GB") != (want == 137) {
			t.Errorf("%s MB: %q %q", eat, &out, &said)
		}
	}
}
