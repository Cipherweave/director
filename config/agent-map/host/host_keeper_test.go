package main

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"director/host/keeper"
)

var cleanupHostTest = func() {}

func TestMain(m *testing.M) {
	if os.Getenv("HOST_TEST") == "1" {
		if dir := os.Getenv("HOST_TEST_KEEPERS"); dir != "" {
			openHostResources = func() (hostResources, error) {
				var folder keeper.Folder
				var err error
				if exe := os.Getenv("HOST_TEST_LINK"); exe != "" {
					// As in Ubuntu on Windows: another program, a child of this one, has the folder.
					folder = keeper.OpenReconnectFolder(exe, dir, filepath.Join(dir, "local"))
				} else {
					folder, err = keeper.OpenFolder(dir)
				}
				side := keeper.Unix
				if runtime.GOOS == "windows" {
					side = keeper.Windows
				}
				read := func() (keeper.Reading, error) {
					at, err := keeper.ReadingTime()
					free := uint64(16 << 30)
					if _, err := os.Stat(filepath.Join(dir, "short")); err == nil {
						free = keeper.KeepFree
					} else if _, err := os.Stat(filepath.Join(dir, "one")); err == nil {
						free = keeper.KeepFree + uint64(keeper.EstimateBuild)
					}
					return keeper.Reading{At: at, Free: keeper.Memory{keeper.Local: free, keeper.Physical: free, keeper.Commit: free}, Total: keeper.Memory{keeper.Local: 16 << 30, keeper.Physical: 16 << 30, keeper.Commit: 16 << 30}}, err
				}
				return hostResources{folder, keeper.ReaderFuncs{All: read, Fast: read}, side, dir, func() {}}, err
			}
		}
		if len(os.Args) > 1 && os.Args[1] == "--test-stage" {
			r, err := openHostResources()
			if err != nil {
				os.Exit(91)
			}
			req, err := newHostRequest(r, keeper.Build, "stage fixture")
			if err != nil {
				os.Exit(92)
			}
			req.Class = keeper.EstimateBuild
			req.Project, req.Job = "fixture", "stage"
			cmd := exec.Command(os.Args[0], "--test-child")
			cmd.Stdout = os.Stdout
			quiet(cmd)
			_, _ = r.keeper(r.folder).Run(context.Background(), req, stagedFixture{keeper.Command(cmd)})
			os.Exit(93)
		}

		if len(os.Args) > 1 && os.Args[1] == "--test-child" {
			if len(os.Args) > 2 && os.Args[2] == "echo" {
				if text, err := bufio.NewReader(os.Stdin).ReadString('\n'); err == nil {
					fmt.Print(text)
				}
				os.Exit(17)
			}
			if len(os.Args) > 2 && os.Args[2] == "pid" {
				fmt.Println(os.Getpid())
			} else {
				fmt.Println("child ready")
			}
			time.Sleep(15 * time.Second)
			os.Exit(0)
		}
		main()
		os.Exit(0)
	}
	code := m.Run()
	cleanupHostTest()
	os.Exit(code)
}

type bench struct {
	*testing.T
	dir string
}

func newBench(t *testing.T) bench { return bench{t, t.TempDir()} }
func (b bench) helper(args ...string) *exec.Cmd {
	exe, err := os.Executable()
	if err != nil {
		b.Fatal(err)
	}
	cmd := exec.Command(exe, args...)
	cmd.WaitDelay = 2 * time.Second
	quiet(cmd)
	cmd.Env = append(os.Environ(), "HOST_TEST=1", "DIRECTOR_BACKGROUND_LAUNCH=1", "HOST_TEST_KEEPERS="+b.dir, "DIRECTOR_HEAVY_FOLDER="+filepath.Join(b.dir, "receipts"))
	return cmd
}

func TestKeeperBuildPreservesStreamsAndExit(t *testing.T) {
	b := newBench(t)
	exe, _ := os.Executable()
	cmd := b.helper("orchestration", "heavy", "--", exe, "--test-child", "echo")
	cmd.Stdin = strings.NewReader("fixture output\n")
	out, err := cmd.CombinedOutput()
	exit, ok := err.(*exec.ExitError)
	if !ok || exit.ExitCode() != 17 || string(out) != "fixture output\n" {
		t.Fatalf("build output %q, error %v", out, err)
	}
}

func TestKeeperListAndWaitingChatEOF(t *testing.T) {
	b := newBench(t)
	if err := os.WriteFile(filepath.Join(b.dir, "short"), []byte("1"), 0600); err != nil {
		t.Fatal(err)
	}
	exe, _ := os.Executable()
	chat := b.helper("--host", "session", exe, "--test-child")
	in, _ := chat.StdinPipe()
	stderr, _ := chat.StderrPipe()
	if err := chat.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() { _ = chat.Process.Kill(); _ = chat.Wait() }()
	waiting := make(chan keeper.Tell, 1)
	go func() {
		scan := bufio.NewScanner(stderr)
		for scan.Scan() {
			var value struct{ Keeper keeper.Tell }
			if json.Unmarshal(scan.Bytes(), &value) == nil && value.Keeper.Short != "" {
				select {
				case waiting <- value.Keeper:
				default:
				}
			}
		}
	}()
	select {
	case <-waiting:
	case <-time.After(5 * time.Second):
		t.Fatal("waiting chat did not report shortage")
	}
	list := b.helper("--keepers")
	out, _ := list.StdoutPipe()
	if err := list.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() { _ = list.Process.Kill(); _ = list.Wait() }()
	var snapshot keeper.List
	if err := json.NewDecoder(out).Decode(&snapshot); err != nil || len(snapshot.Rows) != 1 || snapshot.Rows[0].State != keeper.Waiting {
		t.Fatalf("list %+v: %v", snapshot, err)
	}
	out.Close()
	stopped := make(chan error, 1)
	go func() { stopped <- list.Wait() }()
	select {
	case err := <-stopped:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(4 * time.Second):
		t.Fatal("list writer stayed after pipe closed")
	}
	in.Close()
	ended := make(chan error, 1)
	go func() { ended <- chat.Wait() }()
	select {
	case <-ended:
	case <-time.After(5 * time.Second):
		t.Fatal("waiting chat stayed after input closed")
	}
}

func TestKeeperStartAnyway(t *testing.T) {
	b := newBench(t)
	if err := os.WriteFile(filepath.Join(b.dir, "short"), nil, 0600); err != nil {
		t.Fatal(err)
	}
	exe, _ := os.Executable()
	cmd := b.helper("--host", "--start-anyway", "session", exe, "--test-child")
	in, _ := cmd.StdinPipe()
	out, _ := cmd.StdoutPipe()
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() { in.Close(); _ = cmd.Process.Kill(); _ = cmd.Wait() }()
	ready := make(chan string, 1)
	go func() { s := bufio.NewScanner(out); s.Scan(); ready <- s.Text() }()
	select {
	case line := <-ready:
		if line != "child ready" {
			t.Fatalf("read %q", line)
		}
	case <-time.After(4 * time.Second):
		t.Fatal("unchecked start kept waiting")
	}
}

func waitHostRows(t *testing.T, root string, want func([]keeper.Seen) bool) []keeper.Seen {
	t.Helper()
	f, err := keeper.OpenFolder(root)
	if err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(5 * time.Second)
	for {
		rows, err := f.Rows()
		if err != nil {
			t.Fatal(err)
		}
		if want(rows) {
			return rows
		}
		if time.Now().After(deadline) {
			t.Fatalf("unexpected keeper rows: %+v", rows)
		}
		time.Sleep(20 * time.Millisecond)
	}
}

func TestKeeperConcurrentBuildsAndNestedBuild(t *testing.T) {
	b := newBench(t)
	if err := os.WriteFile(filepath.Join(b.dir, "one"), nil, 0600); err != nil {
		t.Fatal(err)
	}
	exe, _ := os.Executable()
	first := b.helper("orchestration", "heavy", "--", exe, "orchestration", "heavy", "--", exe, "--test-child", "echo")
	second := b.helper("orchestration", "heavy", "--", exe, "--test-child", "echo")
	type child struct {
		cmd   *exec.Cmd
		input io.WriteCloser
		done  chan error
	}
	start := func(cmd *exec.Cmd) child {
		t.Helper()
		in, err := cmd.StdinPipe()
		if err != nil {
			t.Fatal(err)
		}
		if err := cmd.Start(); err != nil {
			t.Fatal(err)
		}
		done := make(chan error, 1)
		go func() { done <- cmd.Wait(); close(done) }()
		t.Cleanup(func() { in.Close(); _ = cmd.Process.Kill(); <-done })
		return child{cmd, in, done}
	}
	a, c := start(first), start(second)
	rows := waitHostRows(t, b.dir, func(rows []keeper.Seen) bool {
		if len(rows) != 2 {
			return false
		}
		return rows[0].Row.State == keeper.Running && rows[1].Row.State == keeper.Waiting ||
			rows[1].Row.State == keeper.Running && rows[0].Row.State == keeper.Waiting
	})
	// Both children get input; only the admitted one can consume it until it exits.
	running, waiting := a, c
	for _, row := range rows {
		if row.Row.State == keeper.Running && row.Row.Keeper.PID == c.cmd.Process.Pid {
			running, waiting = c, a
		}
	}
	for i, x := range []child{running, waiting} {
		if _, err := io.WriteString(x.input, "fixture\n"); err != nil {
			t.Fatal(err)
		}
		x.input.Close()
		select {
		case err := <-x.done:
			exit, ok := err.(*exec.ExitError)
			if !ok || exit.ExitCode() != 17 {
				t.Fatalf("build %d returned %v", i, err)
			}
		case <-time.After(6 * time.Second):
			t.Fatalf("build %d did not finish", i)
		}
	}
}

func TestKeeperReaderEOFEndsRunningChat(t *testing.T) {
	b := newBench(t)
	exe, _ := os.Executable()
	chat := b.helper("--host", "session", exe, "--test-child")
	in, _ := chat.StdinPipe()
	out, _ := chat.StdoutPipe()
	if err := chat.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() { _ = chat.Process.Kill() }()
	line := make(chan string, 1)
	go func() { s := bufio.NewScanner(out); s.Scan(); line <- s.Text() }()
	select {
	case got := <-line:
		if got != "child ready" {
			t.Fatalf("read %q", got)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("chat did not start")
	}
	waitHostRows(t, b.dir, func(rows []keeper.Seen) bool { return len(rows) == 1 && rows[0].Row.State == keeper.Running })
	in.Close()
	done := make(chan error, 1)
	go func() { done <- chat.Wait() }()
	select {
	case err := <-done:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(7 * time.Second):
		t.Fatal("chat survived closed app input")
	}
	waitHostRows(t, b.dir, func(rows []keeper.Seen) bool { return len(rows) == 0 })
}

func TestKeeperOwnerCrashRecoversRunningJob(t *testing.T) {
	if runtime.GOOS == "darwin" {
		t.Skip("native macOS recovery requires a native host")
	}
	b := newBench(t)
	exe, _ := os.Executable()
	cmd := b.helper("orchestration", "heavy", "--", exe, "--test-child", "pid")
	out, _ := cmd.StdoutPipe()
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() { _ = cmd.Process.Kill(); _ = cmd.Wait() }()
	pids := make(chan int, 1)
	go func() { var pid int; _, _ = fmt.Fscan(out, &pid); pids <- pid }()
	var pid int
	select {
	case pid = <-pids:
		if pid <= 1 {
			t.Fatal("job did not report PID")
		}
	case <-time.After(4 * time.Second):
		t.Fatal("job did not start")
	}
	waitHostRows(t, b.dir, func(rows []keeper.Seen) bool { return len(rows) == 1 && rows[0].Row.State == keeper.Running })
	if err := cmd.Process.Kill(); err != nil {
		t.Fatal(err)
	}
	_ = cmd.Wait()
	folder, err := keeper.OpenFolder(b.dir)
	if err != nil {
		t.Fatal(err)
	}
	k := keeper.New(keeper.Parts{Folder: folder, Groups: keeper.NewGroups(), Clock: hostClock{}})
	if err := k.Clean(context.Background()); err != nil {
		t.Fatal(err)
	}
	for until := time.Now().Add(3 * time.Second); ; {
		if _, ok := birth(pid); !ok {
			break
		}
		if time.Now().After(until) {
			t.Fatal("cleanup left the job running")
		}
		time.Sleep(20 * time.Millisecond)
	}
}

func TestKeeperInteractiveChatUsesTerminal(t *testing.T) {
	b := newBench(t)
	exe, _ := os.Executable()
	chat := b.helper("--host", "interactive", exe, "--test-child", "echo")
	in, _ := chat.StdinPipe()
	out, _ := chat.StdoutPipe()
	if err := chat.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() { _ = chat.Process.Kill(); _ = chat.Wait() }()
	if err := json.NewEncoder(in).Encode(map[string]any{"rows": 24, "cols": 80}); err != nil {
		t.Fatal(err)
	}
	if err := json.NewEncoder(in).Encode(map[string]any{"data": "terminal fixture\r"}); err != nil {
		t.Fatal(err)
	}
	wait := make(chan string, 1)
	go func() { data, _ := io.ReadAll(out); wait <- string(data) }()
	select {
	case data := <-wait:
		if !strings.Contains(data, "terminal fixture") {
			t.Fatalf("terminal output %q", data)
		}
	case <-time.After(7 * time.Second):
		t.Fatal("terminal payload did not exit")
	}
	in.Close()
}

type stagedFixture struct{ keeper.Launch }

func (s stagedFixture) Stage(group keeper.Group) (func() error, error) {
	_, err := s.Launch.Stage(group)
	if err != nil {
		return nil, err
	}
	return func() error {
		fmt.Println("staged")
		for {
			time.Sleep(time.Hour)
		}
	}, nil
}

func TestKeeperOwnerCrashBeforeRelease(t *testing.T) {
	for _, scenario := range []string{"waiting", "staged"} {
		t.Run(scenario, func(t *testing.T) {
			b := newBench(t)
			exe, _ := os.Executable()
			cmd := b.helper("--test-stage")
			if scenario == "waiting" {
				if err := os.WriteFile(filepath.Join(b.dir, "short"), nil, 0600); err != nil {
					t.Fatal(err)
				}
				cmd = b.helper("orchestration", "heavy", "--", exe, "--test-child")
			}
			out, err := cmd.StdoutPipe()
			if err != nil {
				t.Fatal(err)
			}
			if err := cmd.Start(); err != nil {
				t.Fatal(err)
			}
			defer func() { _ = cmd.Process.Kill(); _ = cmd.Wait() }()
			output := make(chan string, 4)
			go func() {
				defer close(output)
				scan := bufio.NewScanner(out)
				for scan.Scan() {
					output <- scan.Text()
				}
			}()
			if scenario == "staged" {
				select {
				case text := <-output:
					if text != "staged" {
						t.Fatalf("output before death: %q", text)
					}
				case <-time.After(4 * time.Second):
					t.Fatal("leader was not staged")
				}
			}

			dead := waitHostRows(t, b.dir, func(rows []keeper.Seen) bool {
				if len(rows) != 1 {
					return false
				}
				if scenario == "staged" {
					return rows[0].Row.State == keeper.Starting && rows[0].Row.Group != nil
				}
				return rows[0].Row.State == keeper.Waiting
			})
			if err := cmd.Process.Kill(); err != nil {
				t.Fatal(err)
			}
			_ = cmd.Wait()
			for line := range output {
				if strings.Contains(line, "child ready") {
					t.Fatal("the gated child was released")
				}
			}

			folder, err := keeper.OpenFolder(b.dir)
			if err != nil {
				t.Fatal(err)
			}
			k := keeper.New(keeper.Parts{Folder: folder, Groups: keeper.NewGroups(), Clock: hostClock{}})
			if err := k.Clean(context.Background()); err != nil {
				t.Fatal(err)
			}
			rows, err := folder.Rows()
			if err != nil {
				t.Fatal(err)
			}
			if scenario == "waiting" && len(rows) != 0 {
				t.Fatalf("dead waiter %+v", rows)
			}
			for _, row := range rows {
				if row.Row.ID != dead[0].Row.ID || !row.Row.Loose || row.Alive || row.Row.State != keeper.Recovering {
					t.Fatalf("staged recovery %+v", rows)
				}
			}
		})
	}
}

func TestKeeperBuildReceiptsKeepOwner(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("DIRECTOR_HEAVY_FOLDER", dir)
	t.Setenv("DIRECTOR_CALLER", "fixture-owner")
	fingerprint := owner()
	if fingerprint == "fixture-owner" || len(fingerprint) != 24 {
		t.Fatal("caller was not fingerprinted")
	}
	for _, end := range []string{"finished", "stopped for memory", "lost"} {
		if end == "lost" {
			lostEnding(keeper.Row{ID: end, Kind: keeper.Build, Name: "fixture", Owner: fingerprint})
		} else {
			writeEnding(ending{ID: strings.ReplaceAll(end, " ", "-"), Name: "fixture", Owner: fingerprint, Passed: end == "finished", End: end})
		}
	}
	rows := heavyEnded()
	if len(rows) != 3 {
		t.Fatalf("received %d receipts", len(rows))
	}
	for _, row := range rows {
		if row.Owner != fingerprint || row.Name != "fixture" || row.Passed != (row.End == "finished") {
			t.Errorf("receipt %+v", row)
		}
	}
}

func TestKeeperFolderOpenFailureChat(t *testing.T) {
	for _, manual := range []bool{false, true} {
		t.Run(fmt.Sprint(manual), func(t *testing.T) {
			b := newBench(t)
			blocked := filepath.Join(b.dir, "file")
			if err := os.WriteFile(blocked, nil, 0600); err != nil {
				t.Fatal(err)
			}
			exe, _ := os.Executable()
			args := []string{"--host", "session"}
			if manual {
				args = []string{"--host", "--manual", "session"}
			}
			cmd := b.helper(append(args, exe, "--test-child", "echo")...)
			cmd.Env = append(cmd.Env, "HOST_TEST_KEEPERS="+blocked, "XDG_CACHE_HOME="+b.dir, "LOCALAPPDATA="+b.dir, "HOME="+b.dir, "USERPROFILE="+b.dir)
			in, _ := cmd.StdinPipe()
			stderr, _ := cmd.StderrPipe()
			stdout, _ := cmd.StdoutPipe()
			if err := cmd.Start(); err != nil {
				t.Fatal(err)
			}
			defer cmd.Wait()
			defer cmd.Process.Kill()
			defer in.Close()
			_, _ = io.WriteString(in, "started unchecked\n")
			payload := make(chan string, 1)
			go func() {
				line, _ := bufio.NewReader(stdout).ReadString('\n')
				payload <- line
			}()
			lines := make(chan string, 64)
			go func() {
				defer close(lines)
				scanner := bufio.NewScanner(stderr)
				for scanner.Scan() {
					lines <- scanner.Text()
				}
			}()
			want := "admission folder is unavailable"
			if manual {
				want = "Started without a memory check"
			}
			timer := time.NewTimer(8 * time.Second)
			defer timer.Stop()
			for {
				select {
				case line, ok := <-lines:
					if !ok {
						t.Fatalf("chat stopped before reporting %q", want)
					}
					if strings.Contains(line, want) {
						if manual {
							select {
							case got := <-payload:
								if strings.TrimSpace(got) != "started unchecked" {
									t.Fatalf("unchecked payload output: %q", got)
								}
							case <-timer.C:
								t.Fatal("manual chat reported an unchecked start but ran no payload")
							}
						}
						return
					}
				case <-timer.C:
					t.Fatalf("chat did not report %q", want)
				}
			}
		})
	}
}
