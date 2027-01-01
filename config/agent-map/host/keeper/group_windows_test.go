package keeper

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"

	w "golang.org/x/sys/windows"
)

func TestGroupWindowsPayload(t *testing.T) {
	if os.Getenv("DIRECTOR_GROUP_WINDOWS_PROBE") != "1" {
		return
	}
	last := os.Args[len(os.Args)-1]
	if last == "memory-family" {
		path := os.Args[len(os.Args)-2]
		var names []string
		payload := filepath.Join(filepath.Dir(path), "payload")
		for i := range 8 {
			name := strconv.Itoa(i)
			names = append(names, name)
			ready := filepath.Join(filepath.Dir(path), name)
			cmd := groupTestCmd(t, "sleep", ready)
			if i < 2 {
				cmd = groupTestCmd(t, "allocate", ready, "30")
			}
			if err := cmd.Start(); err != nil {
				t.Fatal(err)
			}
			if err := cmd.Process.Release(); err != nil {
				t.Fatal(err)
			}
		}
		if err := os.WriteFile(payload, []byte(strconv.Itoa(os.Getpid())), 0600); err != nil {
			t.Fatal(err)
		}
		names = append(names, "payload")
		if err := os.WriteFile(path, []byte(strings.Join(names, " ")), 0600); err != nil {
			t.Fatal(err)
		}
		time.Sleep(30 * time.Second)
		return
	}

	if last == "interrupt-payload" {
		receive := make(chan os.Signal, 1)
		signal.Notify(receive, os.Interrupt)
		if err := os.WriteFile(os.Args[len(os.Args)-2], []byte("ready"), 0600); err != nil {
			t.Fatal(err)
		}
		select {
		case <-receive:
			os.Exit(23)
		case <-time.After(8 * time.Second):
			t.Fatal("payload received no Ctrl+C")
		}
	}
	if last == "interrupt-keeper" {
		interrupts := make(chan os.Signal, 1)
		signal.Notify(interrupts, os.Interrupt)
		defer signal.Stop(interrupts)
		g := testGroup(t, "windows-ctrlc")
		path := filepath.Join(t.TempDir(), "ready")
		cmd := windowsGroupProbe(t, path, "interrupt-payload")
		cmd.Stdout, cmd.Stderr = os.Stdout, os.Stderr
		run, err := g.Start(cmd)
		if err != nil {
			t.Fatal(err)
		}
		if err := run(); err != nil {
			t.Fatal(err)
		}
		waitGroupFile(t, path)
		// This keeper was launched in a separate hidden console.
		if err := w.GenerateConsoleCtrlEvent(w.CTRL_C_EVENT, 0); err != nil {
			t.Fatal(err)
		}
		var exit *exec.ExitError
		if err := cmd.Wait(); !errors.As(err, &exit) || exit.ExitCode() != 23 {
			t.Fatalf("Ctrl+C exit: %v", err)
		}
		return
	}
	if last == "breakaway" {
		self, err := os.Executable()
		if err != nil {
			t.Fatal(err)
		}
		cmd := exec.Command(self, "-test.run=^TestGroupPayload$", "--", "io")
		cmd.SysProcAttr = &syscall.SysProcAttr{CreationFlags: w.CREATE_BREAKAWAY_FROM_JOB}
		if err := cmd.Run(); !errors.Is(err, w.ERROR_ACCESS_DENIED) {
			t.Fatalf("breakaway: %v", err)
		}
		return
	}
	if last == "spawn" {
		self, err := os.Executable()
		if err != nil {
			t.Fatal(err)
		}
		cmd := exec.Command(self, "-test.run=^TestGroupPayload$", "--", "sleep", os.Args[len(os.Args)-2])
		cmd.SysProcAttr = &syscall.SysProcAttr{CreationFlags: w.DETACHED_PROCESS | w.CREATE_NEW_PROCESS_GROUP}
		if err := cmd.Start(); err != nil {
			t.Fatal(err)
		}
		if err := cmd.Process.Release(); err != nil {
			t.Fatal(err)
		}
		return
	}
	g, err := NewGroups().Make(fmt.Sprintf("wincrash-%d", os.Getpid()))
	if err != nil {
		t.Fatal(err)
	}
	cmd := groupTestCmd(t, "sleep", os.Args[len(os.Args)-2])
	if last == "before-attach" {
		_, err := startWindowsGate(cmd, func(pid int) error {
			fmt.Printf("%s %s %d\n", g.Identity().Name, g.Identity().Number, pid)
			time.Sleep(30 * time.Second)
			return errors.New("test keeper was supposed to die before attachment")
		})
		t.Fatal(err)
	}
	run, err := g.Start(cmd)
	if err != nil {
		t.Fatal(err)
	}
	if last == "running" {
		if err := run(); err != nil {
			t.Fatal(err)
		}
	}
	fmt.Printf("%s %s %d\n", g.Identity().Name, g.Identity().Number, cmd.Process.Pid)
	time.Sleep(30 * time.Second)
	os.Exit(124)
}

func windowsGroupProbe(t *testing.T, args ...string) *exec.Cmd {
	t.Helper()
	self, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command(self, append([]string{"-test.run=^TestGroupWindowsPayload$", "--"}, args...)...)
	cmd.Env = append(cmd.Environ(), "DIRECTOR_GROUP_WINDOWS_PROBE=1")
	return cmd
}

func TestGroupWindowsBreakawayAndDetach(t *testing.T) {
	t.Run("breakaway", func(t *testing.T) {
		g := testGroup(t, "windows-breakaway")
		cmd := windowsGroupProbe(t, "breakaway")
		cmd.Stderr = os.Stderr
		cmd.Stdout = os.Stdout
		run, err := g.Start(cmd)
		if err != nil {
			t.Fatal(err)
		}
		if err := run(); err != nil {
			t.Fatal(err)
		}
		if err := cmd.Wait(); err != nil {
			t.Fatal(err)
		}
	})
	t.Run("detached", func(t *testing.T) {
		g := testGroup(t, "windows-detached")
		path := filepath.Join(t.TempDir(), "leaf")
		cmd := windowsGroupProbe(t, path, "spawn")
		run, err := g.Start(cmd)
		if err != nil {
			t.Fatal(err)
		}
		if err := run(); err != nil {
			t.Fatal(err)
		}
		if err := cmd.Wait(); err != nil {
			t.Fatal(err)
		}
		pid, err := strconv.Atoi(string(waitGroupFile(t, path)))
		if err != nil {
			t.Fatal(err)
		}
		process, err := w.OpenProcess(w.SYNCHRONIZE, false, uint32(pid))
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() {
			if err := w.CloseHandle(process); err != nil {
				t.Error(err)
			}
		})
		if held, err := g.Held(); held[Commit] == 0 || held[Physical] == 0 || err != nil {
			t.Errorf("expected live commit and private resident samples: %v %v", held, err)
		}
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		if err := g.End(ctx); err != nil {
			t.Fatal(err)
		}
		if status, err := w.WaitForSingleObject(process, 0); status != w.WAIT_OBJECT_0 || err != nil {
			t.Fatalf("detached child still active: %d %v", status, err)
		}
	})
}

func TestGroupWindowsCrash(t *testing.T) {
	for _, phase := range []string{"before-attach", "gated", "running"} {
		t.Run(phase, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "ready")
			driver := windowsGroupProbe(t, path, phase)
			out, err := driver.StdoutPipe()
			if err != nil {
				t.Fatal(err)
			}
			driver.Stderr = os.Stderr
			if err := driver.Start(); err != nil {
				t.Fatal(err)
			}
			var id Identity
			id.How, id.Certain = "job object", true
			var wrapperPID int
			if _, err := fmt.Fscan(out, &id.Name, &id.Number, &wrapperPID); err != nil {
				t.Fatal(err)
			}
			wrapper, err := w.OpenProcess(w.SYNCHRONIZE, false, uint32(wrapperPID))
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() {
				if err := w.CloseHandle(wrapper); err != nil {
					t.Error(err)
				}
			})
			if phase == "running" {
				pid, err := strconv.Atoi(string(waitGroupFile(t, path)))
				if err != nil {
					t.Fatal(err)
				}
				process, err := w.OpenProcess(w.SYNCHRONIZE, false, uint32(pid))
				if err != nil {
					t.Fatal(err)
				}
				t.Cleanup(func() {
					if err := w.CloseHandle(process); err != nil {
						t.Error(err)
					}
				})
				t.Cleanup(func() {
					if state, err := w.WaitForSingleObject(process, 5000); state != w.WAIT_OBJECT_0 || err != nil {
						t.Errorf("keeper's payload survived: %d %v", state, err)
					}
				})
			}
			if err := driver.Process.Kill(); err != nil {
				t.Fatal(err)
			}
			if err := driver.Wait(); err == nil {
				t.Fatal("keeper death not observed")
			}
			if state, err := w.WaitForSingleObject(wrapper, 5000); state != w.WAIT_OBJECT_0 || err != nil {
				t.Fatalf("keeper's gate survived: %d %v", state, err)
			}
			if other, err := NewGroups().Find(id); !errors.Is(err, ErrGone) {
				if other != nil {
					t.Cleanup(func() {
						if err := other.Close(); err != nil {
							t.Error(err)
						}
					})
				}
				t.Fatalf("old job name survived: %v", err)
			}
			if phase != "running" {
				if _, err := os.Stat(path); !errors.Is(err, os.ErrNotExist) {
					t.Fatalf("unreleased payload ran: %v", err)
				}
			}
		})
	}
}

func TestGroupWindowsTerminalInterrupt(t *testing.T) {
	cmd := windowsGroupProbe(t, "interrupt-keeper")
	cmd.SysProcAttr = &syscall.SysProcAttr{CreationFlags: w.CREATE_NEW_CONSOLE, HideWindow: true}
	output, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("isolated Ctrl+C probe: %v\n%s", err, output)
	}
}

func TestGroupWindowsPrivateWorkingSet(t *testing.T) {
	g := testGroup(t, "windows-private-working-set")
	ready := filepath.Join(t.TempDir(), "ready")
	cmd := windowsGroupProbe(t, ready, "memory-family")
	run, err := g.Start(cmd)
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		if err := g.Close(); err != nil {
			t.Error(err)
		}
		cmd.Wait()
	}()
	if err := run(); err != nil {
		t.Fatal(err)
	}
	children := string(waitGroupFile(t, ready))
	for _, path := range strings.Fields(children) {
		waitGroupFile(t, filepath.Join(filepath.Dir(ready), path))
	}
	memory, err := g.Held()
	if err != nil || memory[Physical] < 60*MB {
		t.Fatalf("job private working set: held=%v err=%v, want at least 60 MiB", memory, err)
	}
	pids := []string{strconv.Itoa(cmd.Process.Pid)}
	for _, path := range strings.Fields(children) {
		pids = append(pids, string(waitGroupFile(t, filepath.Join(filepath.Dir(ready), path))))
	}
	if len(pids) != 10 {
		t.Fatalf("wanted ten processes, got %d", len(pids))
	}
	for _, pid := range pids {
		if _, err := strconv.Atoi(pid); err != nil {
			t.Fatal(err)
		}
	}
	conditions := make([]string, 0, len(pids))
	for _, pid := range pids {
		conditions = append(conditions, "IDProcess = "+pid)
	}
	script := "$ErrorActionPreference='Stop'; $p=Get-CimInstance Win32_PerfFormattedData_PerfProc_Process -Filter '" +
		strings.Join(conditions, " OR ") + "'; Write-Output ($p.Count); Write-Output (($p | Measure-Object WorkingSetPrivate -Sum).Sum)"
	counter := exec.Command("powershell.exe", "-NoProfile", "-NonInteractive", "-Command", script)
	counter.SysProcAttr = &syscall.SysProcAttr{CreationFlags: w.CREATE_NO_WINDOW}
	data, err := counter.CombinedOutput()
	fields := strings.Fields(string(data))
	if err != nil || len(fields) != 2 || fields[0] != "10" {
		t.Fatalf("Working Set - Private counter: %s (%v)", data, err)
	}
	other, err := strconv.ParseUint(fields[1], 10, 64)
	if err != nil || other < 60*MB || other > memory[Physical]+8*MB || memory[Physical] > other+8*MB {
		t.Fatalf("private working set %d bytes, counter %d bytes, parse error %v", memory[Physical], other, err)
	}
	began := time.Now()
	for range 100 {
		if _, err := g.Held(); err != nil {
			t.Fatal(err)
		}
	}
	t.Logf("private working set %d bytes, independent counter %d bytes, ten-process Held average %v", memory[Physical], other, time.Since(began)/100)
}
