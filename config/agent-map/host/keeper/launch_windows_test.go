package keeper

import (
	"bufio"
	"bytes"
	"context"
	"fmt"
	"os"
	"os/exec"
	"strings"
	"syscall"
	"testing"
	"time"

	"golang.org/x/sys/windows"
)

func TestLaunchWindowsPTYHelper(t *testing.T) {
	if os.Getenv("DIRECTOR_KEEPER_PTY_TEST") != "1" {
		return
	}
	size := func(tag string) {
		var info windows.ConsoleScreenBufferInfo
		if err := windows.GetConsoleScreenBufferInfo(windows.Handle(os.Stdout.Fd()), &info); err != nil {
			fmt.Println(err)
			os.Exit(91)
		}
		fmt.Printf("%s=%d %d\n", tag, info.Window.Bottom-info.Window.Top+1, info.Window.Right-info.Window.Left+1)
	}
	size("terminal")
	input := bufio.NewScanner(os.Stdin)
	for input.Scan() {
		switch strings.TrimSpace(input.Text()) {
		case "size":
			size("resized")
		case "quit":
			os.Exit(17)
		}
	}
	os.Exit(92)
}

func TestLaunchWindowsTerminal(t *testing.T) {
	group, err := NewGroups().Make("launch-windows-pty")
	if err != nil {
		t.Fatal(err)
	}
	defer group.Close()
	self, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	command := exec.Command(self, "-test.run=^TestLaunchWindowsPTYHelper$")
	command.Env = append(command.Environ(), "DIRECTOR_KEEPER_PTY_TEST=1")
	terminal, err := OpenPTY(command, 23, 81)
	if err != nil {
		t.Fatal(err)
	}
	defer terminal.Close()
	release, err := terminal.Stage(group)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	defer group.End(ctx)
	empty, err := group.Empty()
	if empty || err != nil {
		t.Fatalf("staged process was outside the job: empty %v, error %v", empty, err)
	}
	lines := launchLines(terminal)
	select {
	case line := <-lines:
		t.Fatalf("output before release: %q", line)
	case <-time.After(100 * time.Millisecond):
	}
	if err := release(); err != nil {
		t.Fatal(err)
	}
	launchExpect(t, ctx, lines, "terminal=23 81")
	if err := terminal.Resize(31, 103); err != nil {
		t.Fatal(err)
	}
	if _, err := terminal.Write([]byte("size\r")); err != nil {
		t.Fatal(err)
	}
	launchExpect(t, ctx, lines, "resized=31 103")
	if _, err := terminal.Write([]byte("quit\r")); err != nil {
		t.Fatal(err)
	}
	if code, err := terminal.Wait(); code != 17 || err != nil {
		t.Fatalf("exit %d: %v", code, err)
	}
}

func TestLaunchWindowsNestedJob(t *testing.T) {
	if os.Getenv("DIRECTOR_KEEPER_NATIVE_LEAF") == "1" {
		input := bufio.NewReader(os.Stdin)
		fmt.Println("baseline ready")
		if _, err := input.ReadByte(); err != nil {
			t.Fatal(err)
		}
		heap := launchTouched(t, 200*MB)
		defer windows.VirtualFree(heap, 0, windows.MEM_RELEASE)
		fmt.Println("memory ready")
		_, _ = input.ReadByte()
		return
	}
	if number := os.Getenv("DIRECTOR_KEEPER_NATIVE_NESTED"); number != "" {
		outer := Identity{How: "job object", Name: "native-nested-outer", Number: number, Certain: true}
		inner, err := NewGroups().Make("native-nested-inner")
		if err != nil {
			t.Fatal(err)
		}
		defer inner.Close()
		inside, err := runInside(NewGroups(), outer, inner.Identity())
		if err != nil || !inside {
			t.Fatalf("inner keeper in outer job = %t, err = %v", inside, err)
		}
		self, err := os.Executable()
		if err != nil {
			t.Fatal(err)
		}
		cmd := exec.Command(self, "-test.run=^TestLaunchWindowsNestedJob$")
		cmd.Env = append(cmd.Environ(), "DIRECTOR_KEEPER_NATIVE_LEAF=1")
		cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: windows.CREATE_NO_WINDOW}
		stdout, err := cmd.StdoutPipe()
		if err != nil {
			t.Fatal(err)
		}
		stdin, err := cmd.StdinPipe()
		if err != nil {
			t.Fatal(err)
		}
		defer stdin.Close()
		leaf := Command(cmd)
		start, err := leaf.Stage(inner)
		if err != nil {
			t.Fatal(err)
		}
		defer func() { stdin.Close(); _, _ = leaf.Wait() }()
		if err := start(); err != nil {
			t.Fatal(err)
		}
		lines := launchLines(stdout)
		ctx, cancel := context.WithTimeout(context.Background(), 6*time.Second)
		defer cancel()
		launchExpect(t, ctx, lines, "baseline ready")
		wrapped, err := NewGroups().Find(outer)
		if err != nil {
			t.Fatal(err)
		}
		defer wrapped.Close()
		sample := func() (Memory, Memory) {
			total, err := wrapped.Held()
			if err != nil {
				t.Fatal(err)
			}
			child, err := inner.Held()
			if err != nil {
				t.Fatal(err)
			}
			return total, child
		}
		beforeTotal, beforeChild := sample()
		heap := launchTouched(t, 100*MB)
		defer windows.VirtualFree(heap, 0, windows.MEM_RELEASE)
		if _, err := stdin.Write([]byte{1}); err != nil {
			t.Fatal(err)
		}
		launchExpect(t, ctx, lines, "memory ready")
		total, child := sample()
		for _, limit := range []Limit{Commit, Physical} {
			total[limit] = ruleSubtract(total[limit], beforeTotal[limit])
			child[limit] = ruleSubtract(child[limit], beforeChild[limit])
		}
		exclusive := runExclusiveHeld("outer", total, []Seen{{Alive: true, Row: Row{Inside: "outer", Held: child}}})
		for _, limit := range []Limit{Commit, Physical} {
			if exclusive[limit] < 95*MB || exclusive[limit] > 145*MB || child[limit] < 195*MB || child[limit] > 245*MB {
				t.Fatalf("%s: total=%d MiB outer=%d MiB inner=%d MiB", limit, total[limit]/MB, exclusive[limit]/MB, child[limit]/MB)
			}
			t.Logf("%s: total=%d MiB outer=%d MiB inner=%d MiB", limit, total[limit]/MB, exclusive[limit]/MB, child[limit]/MB)
		}
		return
	}
	outer, err := NewGroups().Make("native-nested-outer")
	if err != nil {
		t.Fatal(err)
	}
	defer outer.Close()
	self, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, self, "-test.v", "-test.run=^TestLaunchWindowsNestedJob$")
	cmd.Env = append(cmd.Environ(), "DIRECTOR_KEEPER_NATIVE_NESTED="+outer.Identity().Number)
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: windows.CREATE_NO_WINDOW}
	var output bytes.Buffer
	cmd.Stdout, cmd.Stderr = &output, &output
	launch := Command(cmd)
	start, err := launch.Stage(outer)
	if err != nil {
		t.Fatal(err)
	}
	if err := start(); err != nil {
		t.Fatal(err)
	}
	if code, err := launch.Wait(); err != nil || code != 0 {
		t.Fatalf("native nested job exited %d: %v\n%s", code, err, output.String())
	}
	t.Log(output.String())
}

func launchTouched(t *testing.T, size uint64) uintptr {
	t.Helper()
	address, err := windows.VirtualAlloc(0, uintptr(size), windows.MEM_COMMIT|windows.MEM_RESERVE, windows.PAGE_READWRITE)
	if err != nil {
		t.Fatal(err)
	}
	var block [MB]byte
	for i := 0; i < len(block); i += 4096 {
		block[i] = 1
	}
	for offset := uint64(0); offset < size; offset += MB {
		if err := windows.WriteProcessMemory(windows.CurrentProcess(), address+uintptr(offset), &block[0], uintptr(MB), nil); err != nil {
			_ = windows.VirtualFree(address, 0, windows.MEM_RELEASE)
			t.Fatal(err)
		}
	}
	return address
}

func launchStay(t *testing.T) (Group, *PTY) {
	t.Helper()
	group, err := NewGroups().Make("launch-windows-stay")
	if err != nil {
		t.Fatal(err)
	}
	self, _ := os.Executable()
	command := exec.Command(self, "-test.run=^TestLaunchWindowsPTYHelper$")
	command.Env = append(command.Environ(), "DIRECTOR_KEEPER_PTY_TEST=1")
	terminal, err := OpenPTY(command, 23, 81)
	if err != nil {
		t.Fatal(err)
	}
	release, err := terminal.Stage(group)
	if err == nil {
		err = release()
	}
	if err != nil {
		t.Fatal(err)
	}
	return group, terminal
}

// A closed chat is given up by the app after 3.8 seconds. Nobody can ask its terminal politely.
func TestLaunchWindowsTerminalEndsAtOnce(t *testing.T) {
	group, terminal := launchStay(t)
	defer group.Close()
	defer terminal.Close()
	launchExpect(t, t.Context(), launchLines(terminal), "terminal=23 81")
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	from := time.Now()
	if err := group.End(ctx); err != nil {
		t.Fatal(err)
	}
	if took := time.Since(from); took > time.Second {
		t.Fatalf("the end took %s", took)
	}
}

// What a program writes last reaches the one who reads, not the drain of the closing terminal.
func TestLaunchWindowsKeepsTheLastWords(t *testing.T) {
	for round := range 12 {
		self, _ := os.Executable()
		command := exec.Command(self, "-test.run=^TestLaunchWindowsLastWords$")
		command.Env = append(command.Environ(), "DIRECTOR_KEEPER_LAST_WORDS=1")
		group, err := NewGroups().Make(fmt.Sprintf("launch-windows-words-%d", round))
		if err != nil {
			t.Fatal(err)
		}
		terminal, err := OpenPTY(command, 40, 120)
		if err != nil {
			t.Fatal(err)
		}
		var got bytes.Buffer
		done := make(chan struct{})
		go func() {
			defer close(done)
			part := make([]byte, 512)
			for {
				n, err := terminal.Read(part)
				got.Write(part[:n])
				if err != nil {
					return
				}
				time.Sleep(2 * time.Millisecond) // as an app that has more to do
			}
		}()
		release, err := terminal.Stage(group)
		if err == nil {
			err = release()
		}
		if err != nil {
			t.Fatal(err)
		}
		if _, err := terminal.Wait(); err != nil {
			t.Fatal(err)
		}
		if err := terminal.Close(); err != nil {
			t.Error(err)
		}
		<-done
		group.Close()
		if !strings.Contains(got.String(), "the very last word") {
			t.Fatalf("round %d lost the last words: %d bytes", round, got.Len())
		}
	}
}

func TestLaunchWindowsLastWords(t *testing.T) {
	if os.Getenv("DIRECTOR_KEEPER_LAST_WORDS") != "1" {
		return
	}
	for i := range 30 {
		fmt.Printf("line %d %s\n", i, strings.Repeat("x", 90))
	}
	fmt.Println("the very last word")
	os.Exit(0)
}
