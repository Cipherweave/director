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

	"github.com/creack/pty"
	"golang.org/x/sys/unix"
)

func TestGroupLinuxForcedDetach20(t *testing.T) {
	if _, err := exec.LookPath("setsid"); err != nil {
		t.Skip(err)
	}
	for i := 0; i < 20; i++ {
		t.Run(strconv.Itoa(i), func(t *testing.T) {
			t.Parallel()
			g := testGroup(t, "force-"+strconv.Itoa(i))
			ready := filepath.Join(t.TempDir(), "leaf")
			cmd := exec.Command("/bin/sh", "-c", `setsid /bin/sh -c 'trap "" TERM; echo $$ > "$1"; exec /bin/sleep 30' leaf "$1" & wait`, "root", ready)
			run, err := g.Start(cmd)
			if err != nil {
				t.Fatal(err)
			}
			if err := run(); err != nil {
				t.Fatal(err)
			}
			data := waitGroupFile(t, ready)
			pid, err := strconv.Atoi(strings.TrimSpace(string(data)))
			if err != nil {
				t.Fatal(err)
			}
			fd, err := unix.PidfdOpen(pid, 0)
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() {
				if err := unix.PidfdSendSignal(fd, unix.SIGKILL, nil, 0); err != nil && !errors.Is(err, unix.ESRCH) {
					t.Error(err)
				}
				if err := unix.Close(fd); err != nil {
					t.Error(err)
				}
			})
			ctx, cancel := context.WithTimeout(context.Background(), 12*time.Second)
			defer cancel()
			begin := time.Now()
			if err := g.End(ctx); err != nil {
				t.Fatal(err)
			}
			if time.Since(begin) < Politely {
				t.Fatalf("TERM-ignoring detached member disappeared %v before force deadline", Politely-time.Since(begin))
			}
			poll := []unix.PollFd{{Fd: int32(fd), Events: unix.POLLIN}}
			if n, err := unix.Poll(poll, 0); n != 1 || err != nil || poll[0].Revents&unix.POLLIN == 0 {
				t.Fatalf("detached member did not exit: %v %v", poll, err)
			}
			if err := cmd.Wait(); err == nil {
				t.Fatal("root was not terminated")
			}
		})
	}
}

func TestGroupLinuxCrashWorker(t *testing.T) {
	if os.Getenv("DIRECTOR_TEST_GROUP_CRASH") != "1" {
		return
	}
	g, err := NewGroups().Make(fmt.Sprintf("crash-%d", os.Getpid()))
	if err != nil {
		t.Fatal(err)
	}
	args := os.Args[len(os.Args)-2:]
	cmd := groupTestCmd(t, "sleep", args[1])
	run, err := g.Start(cmd)
	if err != nil {
		t.Fatal(err)
	}
	if args[0] == "running" {
		if err := run(); err != nil {
			t.Fatal(err)
		}
	}
	fmt.Printf("%s %s %s %t %d\n", g.Identity().How, g.Identity().Name, g.Identity().Number, g.Identity().Certain, cmd.Process.Pid)
	signal.Reset(unix.SIGTERM)
	select {
	case <-time.After(30 * time.Second):
		os.Exit(124)
	}
}

func TestGroupLinuxCrash(t *testing.T) {
	for _, phase := range []string{"gated", "running"} {
		t.Run(phase, func(t *testing.T) {
			self, err := os.Executable()
			if err != nil {
				t.Fatal(err)
			}
			path := filepath.Join(t.TempDir(), "ready")
			driver := exec.Command(self, "-test.run=^TestGroupLinuxCrashWorker$", "--", phase, path)
			driver.Env = append(driver.Environ(), "DIRECTOR_TEST_GROUP_CRASH=1")
			out, err := driver.StdoutPipe()
			if err != nil {
				t.Fatal(err)
			}
			driver.Stderr = os.Stderr
			if err := driver.Start(); err != nil {
				t.Fatal(err)
			}
			defer driver.Process.Kill()
			var identity Identity
			var pid int
			if _, err := fmt.Fscan(out, &identity.How, &identity.Name); err != nil {
				t.Fatal(err)
			}
			if _, err := fmt.Fscan(out, &identity.Number); err != nil {
				t.Fatal(err)
			}
			if _, err := fmt.Fscan(out, &identity.Certain, &pid); err != nil {
				t.Fatal(err)
			}
			fd, err := unix.PidfdOpen(pid, 0)
			if err != nil {
				t.Fatal(err)
			}
			defer unix.Close(fd)
			if phase == "running" {
				waitGroupFile(t, path)
			}
			if err := driver.Process.Kill(); err != nil {
				t.Fatal(err)
			}
			if err := driver.Wait(); err == nil {
				t.Fatal("keeper death not observed")
			}
			if identity.Certain {
				recovered, err := NewGroups().Find(identity)
				if err == nil {
					ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
					defer cancel()
					if err := recovered.End(ctx); err != nil {
						t.Error(err)
					}
					if err := recovered.Close(); err != nil {
						t.Error(err)
					}
				} else if !errors.Is(err, ErrGone) {
					t.Fatal(err)
				}
			} else {
				if phase == "running" {
					if _, err := NewGroups().Find(identity); !errors.Is(err, errGroupUncertain) {
						t.Errorf("fallback claimed recovery: %v", err)
					}
					if err := unix.PidfdSendSignal(fd, unix.SIGKILL, nil, 0); err != nil {
						t.Fatal(err)
					}
				}
			}
			poll := []unix.PollFd{{Fd: int32(fd), Events: unix.POLLIN}}
			if n, err := unix.Poll(poll, 5000); n != 1 || err != nil || poll[0].Revents&unix.POLLIN == 0 {
				t.Fatalf("payload did not exit: %v %v", poll, err)
			}
			if phase == "gated" {
				if !identity.Certain {
					if _, err := NewGroups().Find(identity); !groupMissingLookup(err) {
						t.Errorf("dead marked group: %v", err)
					}
				}
				if _, err := os.Stat(path); !errors.Is(err, os.ErrNotExist) {
					t.Fatalf("unreleased payload ran: %v", err)
				}
			}
			t.Logf("crash checkpoint=%s backend=%s", phase, identity.How)
		})
	}
}

func TestGroupLinuxRefusedOrSlowSystemd(t *testing.T) {
	for _, tc := range []struct {
		name, script string
		timeout      bool
	}{
		{"no-bus", "echo 'Failed to connect to bus: No medium found' >&2; exit 1", false},
		{"timeout", "exec /bin/sleep 10", true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			dir := t.TempDir()
			if err := os.WriteFile(filepath.Join(dir, "systemctl"), []byte("#!/bin/sh\n"+tc.script+"\n"), 0700); err != nil {
				t.Fatal(err)
			}
			t.Setenv("PATH", dir+string(os.PathListSeparator)+os.Getenv("PATH"))
			began := time.Now()
			g, err := NewGroups().Make(fmt.Sprintf("test-%d-scope-failure", os.Getpid()))
			if g != nil {
				defer g.Close()
			}
			if tc.timeout {
				if err != nil || g == nil || g.Identity().How == "scope" || time.Since(began) < 5*time.Second {
					t.Fatalf("manager timeout selected group %v, err %v after %s", g, err, time.Since(began))
				}
				wantNote := ""
				if !g.Identity().Certain {
					wantNote = "started without a group of its own"
				}
				if note := g.(interface{ Note() string }).Note(); note != wantNote {
					t.Fatalf("fallback note %q, want %q", note, wantNote)
				}
				return
			}
			if err != nil || g == nil || g.Identity().How == "scope" || time.Since(began) > 2500*time.Millisecond {
				t.Fatalf("missing manager selected group %v, err %v after %s", g, err, time.Since(began))
			}
			cmd := exec.Command("/bin/true")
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
	}
}

// Seen on a clean Ubuntu 26.04 on 1 January 2027: without a user manager no agent started at all,
// because systemd had changed the words of its answer. No wording may decide that.
func TestGroupLinuxWithoutUserManager(t *testing.T) {
	for name, words := range map[string]string{
		"systemd 255": "Failed to connect to bus: No such file or directory",
		"systemd 257": "Failed to connect to user scope bus via local transport: No such file or directory",
		"refused":     "Failed to connect to user scope bus via local transport: Connection refused",
	} {
		t.Run(name, func(t *testing.T) {
			dir := t.TempDir()
			t.Setenv("PATH", dir+string(os.PathListSeparator)+os.Getenv("PATH"))
			t.Setenv("GROUP_TEST_WORDS", words)
			body := "#!/bin/sh\necho \"$GROUP_TEST_WORDS\" >&2\nexit 1\n"
			if err := os.WriteFile(filepath.Join(dir, "systemctl"), []byte(body), 0700); err != nil {
				t.Fatal(err)
			}
			id := fmt.Sprintf("test-%d-no-manager", os.Getpid())
			g, err := NewGroups().Make(id)
			if err != nil {
				t.Fatalf("no group without a user manager: %v", err)
			}
			defer g.Close()
			if g.Identity().How == "scope" {
				t.Fatalf("a scope without a manager: %+v", g.Identity())
			}
			if _, err := NewGroups().Find(Identity{Name: id + "-gone"}); !groupMissingLookup(err) {
				t.Fatalf("lookup without a user manager: %v", err)
			}
		})
	}
}

func TestGroupLinuxTimedOutScopeIsStopped(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("PATH", dir+string(os.PathListSeparator)+os.Getenv("PATH"))
	t.Setenv("GROUP_TEST_DIRECTORY", dir)
	systemctl := `#!/bin/sh
case "$*" in
  *property=Version*) exit 0 ;;
  *" show "*) printf 'LoadState=loaded
ControlGroup=/test
InvocationID=1234567890abcdef1234567890abcdef
' ;;
  *" stop "*) printf 'stopped' > "$GROUP_TEST_DIRECTORY/stopped" ;;
  *) exit 1 ;;
esac
`
	busctl := `#!/bin/sh
printf '%s' "${14}" > "$GROUP_TEST_DIRECTORY/anchor"
exec /bin/sleep 10
`
	for name, body := range map[string]string{"systemctl": systemctl, "busctl": busctl} {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(body), 0700); err != nil {
			t.Fatal(err)
		}
	}
	g, err := NewGroups().Make(fmt.Sprintf("test-%d-timeout-created", os.Getpid()))
	if g != nil {
		g.Close()
	}
	if err != nil || g == nil || g.Identity().How == "scope" {
		t.Fatalf("timed-out start selected group %v, err %v", g, err)
	}
	pid, err := strconv.Atoi(string(waitGroupFile(t, filepath.Join(dir, "anchor"))))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat("/proc/" + strconv.Itoa(pid)); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("anchor PID %d still exists: %v", pid, err)
	}
	waitGroupFile(t, filepath.Join(dir, "stopped"))
}

func TestGroupLinuxForkDuringEnd(t *testing.T) {
	g := testGroup(t, "fork-during-end")
	dir := t.TempDir()
	ready, next := filepath.Join(dir, "ready"), filepath.Join(dir, "next")
	cmd := exec.Command("/bin/sh", "-c", `
		trap 'trap "" TERM; setsid /bin/sh -c '\''trap "" TERM; echo $$ > "$1"; exec /bin/sleep 30'\'' next "$2" & wait' TERM
		echo ready > "$1"
		while :; do /bin/sleep 1 & wait; done
	`, "root", ready, next)
	run, err := g.Start(cmd)
	if err != nil {
		t.Fatal(err)
	}
	if err := run(); err != nil {
		t.Fatal(err)
	}
	waitGroupFile(t, ready)
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	deadline, stop := context.WithCancel(ctx)
	defer stop()
	ended := make(chan error, 1)
	go func() { ended <- g.End(deadline) }()
	pidText := waitGroupFile(t, next)
	pid, err := strconv.Atoi(strings.TrimSpace(string(pidText)))
	if err != nil {
		t.Fatal(err)
	}
	fd, err := unix.PidfdOpen(pid, 0)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := unix.PidfdSendSignal(fd, unix.SIGKILL, nil, 0); err != nil && !errors.Is(err, unix.ESRCH) {
			t.Error(err)
		}
		if err := unix.Close(fd); err != nil {
			t.Error(err)
		}
	})
	if err := <-ended; err != nil {
		t.Fatal(err)
	}
	poll := []unix.PollFd{{Fd: int32(fd), Events: unix.POLLIN}}
	if n, err := unix.Poll(poll, 0); n != 1 || err != nil || poll[0].Revents&unix.POLLIN == 0 {
		t.Fatalf("replacement did not exit: %v %v", poll, err)
	}
	if err := cmd.Wait(); err == nil {
		t.Fatal("root was not ended")
	}
}

func TestGroupLinuxTerminalInterrupt(t *testing.T) {
	g := testGroup(t, "terminal")
	terminal, slave, err := pty.Open()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := terminal.Close(); err != nil {
			t.Error(err)
		}
	})
	ready := filepath.Join(t.TempDir(), "ready")
	cmd := exec.Command("/bin/sh", "-c", `echo ready > "$1"; exec /bin/sleep 30`, "payload", ready)
	cmd.Stdin, cmd.Stdout, cmd.Stderr = slave, slave, slave
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true, Setctty: true, Ctty: 0}
	run, startErr := g.Start(cmd)
	if err := errors.Join(startErr, slave.Close()); err != nil {
		t.Fatal(err)
	}
	if err := run(); err != nil {
		t.Fatal(err)
	}
	waitGroupFile(t, ready)
	if _, err := terminal.Write([]byte{3}); err != nil {
		t.Fatal(err)
	}
	fd, err := unix.PidfdOpen(cmd.Process.Pid, 0)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := unix.PidfdSendSignal(fd, unix.SIGKILL, nil, 0); err != nil && !errors.Is(err, unix.ESRCH) {
			t.Error(err)
		}
		if err := unix.Close(fd); err != nil {
			t.Error(err)
		}
	})
	poll := []unix.PollFd{{Fd: int32(fd), Events: unix.POLLIN}}
	if n, err := unix.Poll(poll, 3000); n != 1 || err != nil || poll[0].Revents&unix.POLLIN == 0 {
		t.Fatalf("terminal Ctrl+C did not end the payload: %v %v", poll, err)
	}
	var exit *exec.ExitError
	err = cmd.Wait()
	if !errors.As(err, &exit) || exit.Sys().(syscall.WaitStatus).Signal() != syscall.SIGINT {
		t.Fatalf("terminal Ctrl+C exit: %v", err)
	}
}

func TestGroupLinuxReclaimableMemory(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "memory.current"), []byte("300000000\n"), 0600); err != nil {
		t.Fatal(err)
	}
	stat := "active_file 150000000\ninactive_file 50000000\nslab_reclaimable 5000000\nfile_dirty 10000000\nfile_writeback 5000000\nshmem 20000000\n"
	if err := os.WriteFile(filepath.Join(dir, "memory.stat"), []byte(stat), 0600); err != nil {
		t.Fatal(err)
	}
	f, err := os.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	held, err := (&linuxCgroup{dir: f}).held()
	if err != nil || held[Local] != 110000000 {
		t.Fatalf("held=%v err=%v, want 110000000 bytes with dirty and shmem retained", held, err)
	}
}

func TestGroupLinuxSystemdAllowsSlowResponse(t *testing.T) {
	if _, err := groupSystemd("/bin/sleep", "1.2"); err != nil {
		t.Fatalf("systemd command cut off a 1.2-second response: %v", err)
	}
}

func TestGroupLinuxLiveMemory(t *testing.T) {
	for _, mode := range []string{"read-cache", "allocate"} {
		t.Run(mode, func(t *testing.T) {
			g := testGroup(t, mode)
			backend, ok := g.(*processGroup).backend.(*linuxCgroup)
			if !ok {
				t.Skip("needs Linux containment")
			}
			if _, err := backend.read("memory.current"); errors.Is(err, os.ErrNotExist) {
				t.Skip("needs delegated memory controller")
			} else if err != nil {
				t.Fatal(err)
			}
			var args []string
			dir := t.TempDir()
			ready := filepath.Join(dir, "ready")
			args = append(args, mode, ready)
			if mode == "read-cache" {
				path := filepath.Join(dir, "data")
				f, err := os.Create(path)
				if err != nil {
					t.Fatal(err)
				}
				defer f.Close()
				buf := make([]byte, MB)
				for range 200 {
					if _, err := f.Write(buf); err != nil {
						t.Fatal(err)
					}
				}
				if err := f.Sync(); err != nil {
					t.Fatal(err)
				}
				if err := unix.Fadvise(int(f.Fd()), 0, 0, unix.FADV_DONTNEED); err != nil {
					t.Fatal(err)
				}
				args = append(args, path)
			}
			cmd := groupTestCmd(t, args...)
			run, err := g.Start(cmd)
			if err != nil {
				t.Fatal(err)
			}
			defer func() {
				ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
				defer cancel()
				if err := g.End(ctx); err != nil {
					t.Error(err)
					cmd.Process.Kill()
				}
				cmd.Wait()
			}()
			if err := run(); err != nil {
				t.Fatal(err)
			}
			waitGroupFile(t, ready)
			raw, err := backend.read("memory.current")
			if err != nil {
				t.Fatal(err)
			}
			current, err := strconv.ParseUint(strings.TrimSpace(raw), 10, 64)
			if err != nil {
				t.Fatal(err)
			}
			if mode == "read-cache" && current < 180*MB {
				t.Fatalf("file cache was not charged to the test group: memory.current=%d", current)
			}
			held, err := g.Held()
			t.Logf("memory.current=%d held=%d", current, held[Local])
			if err != nil || (mode == "read-cache" && held[Local] > 15*MB) ||
				(mode == "allocate" && (held[Local] < 50*MB || held[Local] > 65*MB)) {
				t.Fatalf("%s held=%v err=%v", mode, held, err)
			}
		})
	}
}

func TestGroupLinuxNativeTimedOutScopeReleasesName(t *testing.T) {
	if _, err := groupSystemd("systemctl", "--user", "show", "--property=Version"); err != nil {
		if groupManagerAbsent(err) {
			t.Skip("needs user manager")
		}
		t.Fatal(err)
	}
	busctl, err := exec.LookPath("busctl")
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	t.Setenv("GROUP_TEST_REAL_BUSCTL", busctl)
	t.Setenv("GROUP_TEST_SCOPE_CREATED", filepath.Join(dir, "created"))
	t.Setenv("PATH", dir+string(os.PathListSeparator)+os.Getenv("PATH"))
	wrapper := `#!/bin/sh
"$GROUP_TEST_REAL_BUSCTL" "$@" || exit $?
printf created > "$GROUP_TEST_SCOPE_CREATED"
exec /bin/sleep 10
`
	if err := os.WriteFile(filepath.Join(dir, "busctl"), []byte(wrapper), 0700); err != nil {
		t.Fatal(err)
	}
	name := fmt.Sprintf("test-%d-real-timeout", os.Getpid())
	unit := "director-keeper-" + name + ".scope"
	t.Cleanup(func() {
		if _, _, err := groupScopeInfo(unit); err == nil {
			groupSystemd("systemctl", "--user", "stop", "--", unit)
		}
	})
	g, err := NewGroups().Make(name)
	if g != nil {
		g.Close()
	}
	if err != nil || g == nil || g.Identity().How == "scope" {
		t.Fatalf("timed-out start selected group %v, err %v", g, err)
	}
	waitGroupFile(t, filepath.Join(dir, "created"))
	if _, _, err := groupScopeInfo(unit); !errors.Is(err, ErrGone) {
		t.Fatalf("timed-out native scope retained %s: %v", unit, err)
	}
	t.Logf("native manager created %s before timeout and removed it afterward", unit)
}

func TestGroupLinuxAdoptUnmarked(t *testing.T) {
	if os.Getenv("KEEPER_TEST_SINGLE_GROUP") == "" {
		cmd := exec.Command(os.Args[0], "-test.run=^TestGroupLinuxAdoptUnmarked$")
		cmd.Env = append(os.Environ(), "KEEPER_TEST_SINGLE_GROUP=1")
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("single group fixture: %v\n%s", err, out)
		}
		return
	}
	g, err := makeLinuxMark("adopt-unmarked")
	if err != nil {
		t.Fatal(err)
	}
	defer g.Close()
	path := filepath.Join(t.TempDir(), "adopted")
	cmd := exec.Command("/bin/sh", "-c", `env -u DIRECTOR_KEEPER_GROUP /bin/sh -c 'echo $$ > "$1"; exec /bin/sleep 30' adopted "$1" &`, "root", path)
	release, err := g.Start(cmd)
	if err != nil {
		t.Fatal(err)
	}
	if err := release(); err != nil {
		t.Fatal(err)
	}
	if err := cmd.Wait(); err != nil {
		t.Fatal(err)
	}
	pid, err := strconv.Atoi(strings.TrimSpace(string(waitGroupFile(t, path))))
	if err != nil {
		t.Fatal(err)
	}
	fd, err := unix.PidfdOpen(pid, 0)
	if err != nil {
		t.Fatal(err)
	}
	defer unix.Close(fd)
	defer unix.PidfdSendSignal(fd, unix.SIGKILL, nil, 0)
	member, err := markedRead(pid, "")
	if err != nil || member.parent != os.Getpid() {
		t.Fatalf("fixture process not adopted by test keeper: %+v %v", member, err)
	}
	helper := exec.Command("/bin/sleep", "30")
	if err := groupStartKeeperChild(helper); err != nil {
		t.Fatal(err)
	}
	defer func() { helper.Process.Kill(); helper.Wait() }()
	helperFD, err := unix.PidfdOpen(helper.Process.Pid, 0)
	if err != nil {
		t.Fatal(err)
	}
	defer unix.Close(helperFD)
	empty, err := g.Empty()
	if err != nil || empty {
		t.Fatalf("keeper reported empty=%v err=%v while adopted process was alive", empty, err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	if err := g.End(ctx); err != nil {
		t.Fatal(err)
	}
	fds := []unix.PollFd{{Fd: int32(fd), Events: unix.POLLIN}}
	if n, err := unix.Poll(fds, 0); n != 1 || err != nil {
		t.Fatalf("adoptee still alive after End: %v %v", fds, err)
	}
	fds[0].Fd = int32(helperFD)
	if n, err := unix.Poll(fds, 0); n != 0 || err != nil {
		t.Fatalf("registered keeper child was hit: %v %v", fds, err)
	}
}

func TestGroupLinuxNondumpableWorker(t *testing.T) {
	if os.Getenv("GROUP_TEST_NONDUMPABLE") != "1" {
		return
	}
	if err := unix.Prctl(unix.PR_SET_DUMPABLE, 0, 0, 0, 0); err != nil {
		t.Fatal(err)
	}
	fmt.Println("ready")
	time.Sleep(30 * time.Second)
}

func TestGroupLinuxUnreadableOwnEnvironment(t *testing.T) {
	self, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command(self, "-test.run=^TestGroupLinuxNondumpableWorker$")
	cmd.Env = append(cmd.Environ(), "GROUP_TEST_NONDUMPABLE=1")
	out, err := cmd.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() { cmd.Process.Kill(); cmd.Wait() }()
	var ready string
	if _, err := fmt.Fscan(out, &ready); err != nil || ready != "ready" {
		t.Fatalf("fixture readiness %q: %v", ready, err)
	}
	if _, err := os.ReadFile(fmt.Sprintf("/proc/%d/environ", cmd.Process.Pid)); !errors.Is(err, os.ErrPermission) {
		t.Skipf("fixture environment is readable or unavailable: %v", err)
	}
	for _, id := range []Identity{
		{Name: "unknown-nondumpable"},
		{Name: "unknown-nondumpable", How: "mark", Number: strings.Repeat("0", 32)},
	} {
		if _, err := findMarkedGroup(id); !errors.Is(err, errGroupUncertain) {
			t.Errorf("unreadable own environment yielded %v, want errGroupUncertain", err)
		}
	}
}

func TestGroupLinuxNameLookupSkipsForeignDirectory(t *testing.T) {
	name := "foreign-test"
	current, err := groupCurrentCgroup()
	if err != nil {
		t.Fatal(err)
	}
	if current == "" || current == groupCgroupRoot {
		t.Skip("needs non-root delegated cgroup")
	}
	path := filepath.Join(current, "director-keeper-"+name)
	if err := os.Mkdir(path, 0700); err != nil {
		t.Skipf("needs a writable cgroup: %v", err)
	}
	defer os.Remove(path)
	if err := os.Chmod(path, 0000); err != nil {
		t.Fatal(err)
	}
	defer os.Chmod(path, 0700)
	if _, err := findLinuxGroupByName(name); err != ErrGone && !errors.Is(err, errGroupUncertain) {
		t.Fatalf("inaccessible directory should be skipped, got %v", err)
	}
}

func TestGroupLinuxTimeoutRefusesPopulatedScope(t *testing.T) {
	path, err := groupCurrentCgroup()
	if err != nil {
		t.Fatal(err)
	}
	if !validGroupCgroup(path) {
		t.Skip("needs a non-root cgroup")
	}
	g, err := openLinuxCgroup(path)
	if err != nil {
		t.Skipf("needs readable cgroup: %v", err)
	}
	empty, err := g.empty()
	g.close()
	if err != nil || empty {
		t.Skipf("needs populated cgroup: empty=%v err=%v", empty, err)
	}
	dir := t.TempDir()
	t.Setenv("PATH", dir+string(os.PathListSeparator)+os.Getenv("PATH"))
	t.Setenv("GROUP_TEST_POPULATED_CGROUP", strings.TrimPrefix(path, groupCgroupRoot))
	body := `#!/bin/sh
case "$*" in
    *" show "*) printf 'LoadState=loaded\nControlGroup=%s\nInvocationID=1234567890abcdef1234567890abcdef\n' "$GROUP_TEST_POPULATED_CGROUP" ;;
    *" stop "*) printf 'unexpected stop' >&2; exit 1 ;;
esac
`
	if err := os.WriteFile(filepath.Join(dir, "systemctl"), []byte(body), 0700); err != nil {
		t.Fatal(err)
	}
	err = groupScopeTimeout("director-keeper-populated-test.scope", context.DeadlineExceeded)
	if err == nil || errors.Is(err, errScopeUnavailable) || !strings.Contains(err.Error(), "still populated") {
		t.Fatalf("verified populated scope must prevent fallback, got %v", err)
	}
}

// A group may stand in another part of the tree than the keeper that looks for it, and one that
// could not be looked at is not gone.
func TestGroupLinuxNameLookupSeesTheWholeTree(t *testing.T) {
	root := t.TempDir()
	other := filepath.Join(root, "other.slice", "a.service")
	if err := os.MkdirAll(filepath.Join(other, "director-keeper-far"), 0755); err != nil {
		t.Fatal(err)
	}
	g, err := findNamedGroup(root, "director-keeper-far")
	if err != nil || g == nil {
		t.Fatalf("group of another subtree: %v %v", g, err)
	}
	g.close()
	if g, err := findNamedGroup(root, "director-keeper-none"); g != nil || err != nil {
		t.Fatalf("a whole look that finds nothing: %v %v", g, err)
	}
	if os.Geteuid() == 0 {
		t.Skip("root reads every directory")
	}
	if err := os.Chmod(other, 0); err != nil {
		t.Fatal(err)
	}
	defer os.Chmod(other, 0755)
	if _, err := findNamedGroup(root, "director-keeper-far"); !errors.Is(err, errGroupUncertain) {
		t.Fatalf("an unreadable part must stay uncertain, got %v", err)
	}
	if g, err := findNamedGroup(filepath.Join(root, "absent"), "director-keeper-far"); g != nil || err != nil {
		t.Fatalf("no cgroup v2 here: %v %v", g, err)
	}
}

// A group that knows its programs only by a mark takes over what comes back to the keeper. That is
// right for the one group of a keeper, and never when a group of another kind is open beside it.
func TestGroupLinuxMarkLeavesOtherGroupsAlone(t *testing.T) {
	if _, err := exec.LookPath("setsid"); err != nil {
		t.Skip(err)
	}
	other := testGroup(t, "other")
	if other.Identity().How == "mark" {
		t.Skip("needs a scope or a cgroup beside the mark")
	}
	mark, err := makeLinuxMark(fmt.Sprintf("test-%d-mark", os.Getpid()))
	if err != nil {
		t.Fatal(err)
	}
	defer mark.Close()
	file := filepath.Join(t.TempDir(), "leaf")
	cmd := exec.Command("/bin/sh", "-c", `setsid /bin/sh -c 'echo $$ > "$1"; exec /bin/sleep 30' leaf "$1" &`, "root", file)
	run, err := other.Start(cmd)
	if err != nil {
		t.Fatal(err)
	}
	if err := run(); err != nil {
		t.Fatal(err)
	}
	waitGroupFile(t, file)
	if err := cmd.Wait(); err != nil {
		t.Fatal(err)
	}
	if empty, err := mark.Empty(); err != nil || !empty {
		t.Fatalf("the marked group took a program of the other one: empty %v, %v", empty, err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := mark.End(ctx); err != nil {
		t.Fatal(err)
	}
	if empty, err := other.Empty(); err != nil || empty {
		t.Fatalf("ending the marked group ended the other one: empty %v, %v", empty, err)
	}
	if err := other.End(ctx); err != nil {
		t.Fatal(err)
	}
}

func TestGroupsNeverAdoptAfterOverlap(t *testing.T) {
	old, err := makeLinuxMark("old")
	if err != nil {
		t.Fatal(err)
	}
	defer old.Close()
	current, err := makeLinuxMark("current")
	if err != nil {
		t.Fatal(err)
	}
	defer current.Close()
	g := current.(*processGroup).backend.(*markedGroup)
	leaf := markedMember{pid: 1234, parent: os.Getpid(), birth: "old-leaf"}
	groupKeeperChildren.Lock()
	leaf.adoptable = groupMayAdopt()
	groupKeeperChildren.Unlock()
	if len(g.matches([]markedMember{leaf})) != 0 {
		t.Fatal("fixture already claimed")
	}
	// The old group's cleanup could not identify this unmarked adopted child.
	if err := old.Close(); err != nil {
		t.Fatal(err)
	}
	groupKeeperChildren.Lock()
	leaf.adoptable = groupMayAdopt()
	groupKeeperChildren.Unlock()
	if len(g.matches([]markedMember{leaf})) != 0 {
		t.Fatal("current group claimed the old group's unmarked child after old group closed")
	}
}
