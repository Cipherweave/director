package main

import (
	"context"
	"director/host/keeper"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"syscall"
	"time"
	"unsafe"

	w "golang.org/x/sys/windows"
)

func connect(socket string) (io.ReadWriteCloser, error) {
	// A burst of hooks can occupy every listening pipe instance.
	deadline := time.Now().Add(2 * time.Second)
	for {
		file, err := os.OpenFile(socket, os.O_RDWR, 0)
		if !errors.Is(err, w.ERROR_PIPE_BUSY) || time.Now().After(deadline) {
			return file, err
		}
		time.Sleep(25 * time.Millisecond)
	}
}

var kernel = w.NewLazySystemDLL("kernel32.dll")
var updateAttribute = kernel.NewProc("UpdateProcThreadAttribute")
var getMemory = kernel.NewProc("K32GetProcessMemoryInfo")

type membership struct {
	Assigned, Count uint32
	IDs             [4096]uintptr
}

func (m *membership) refresh(job w.Handle) bool {
	return w.QueryInformationJobObject(job, w.JobObjectBasicProcessIdList, uintptr(unsafe.Pointer(m)), uint32(unsafe.Sizeof(*m)), nil) == nil
}

// describe reads what a member is called and who started it; empty where Windows will not say.
func describe(pid uint32) process {
	row := process{pid: pid}
	p, err := w.OpenProcess(w.PROCESS_QUERY_LIMITED_INFORMATION, false, pid)
	if err != nil {
		return row
	}
	defer w.CloseHandle(p)
	var basic w.PROCESS_BASIC_INFORMATION
	var size uint32
	if w.NtQueryInformationProcess(p, w.ProcessBasicInformation, unsafe.Pointer(&basic), uint32(unsafe.Sizeof(basic)), &size) == nil {
		row.parent = uint32(basic.InheritedFromUniqueProcessId)
	}
	name := make([]uint16, 1024)
	length := uint32(len(name))
	if w.QueryFullProcessImageName(p, 0, &name[0], &length) == nil {
		row.image = filepath.Base(w.UTF16ToString(name[:length]))
	}
	buf := make([]uint64, 8192)
	if w.NtQueryInformationProcess(p, w.ProcessCommandLineInformation, unsafe.Pointer(&buf[0]), uint32(len(buf)*8), &size) == nil {
		row.line = (*w.NTUnicodeString)(unsafe.Pointer(&buf[0])).String()
	}
	return row
}

type point struct {
	PID    uint32  `json:"pid"`
	Memory uintptr `json:"memory"`
	CPU    float64 `json:"cpu"`
}
type sample struct {
	birth, ticks uint64
	at           time.Time
}

func measure(pid uint32, prev map[uint32]sample) (point, sample, bool) {
	p, err := w.OpenProcess(w.PROCESS_QUERY_LIMITED_INFORMATION, false, pid)
	if err != nil {
		return point{}, sample{}, false
	}
	defer w.CloseHandle(p)
	var birth, exit, kernel, user w.Filetime
	var counters struct {
		Size, Faults  uint32
		Peak, Working uintptr
		Remaining     [7]uintptr
	}
	counters.Size = uint32(unsafe.Sizeof(counters))
	ok, _, _ := getMemory.Call(uintptr(p), uintptr(unsafe.Pointer(&counters)), uintptr(counters.Size))
	if ok == 0 || w.GetProcessTimes(p, &birth, &exit, &kernel, &user) != nil {
		return point{}, sample{}, false
	}
	ticks := func(f w.Filetime) uint64 { return uint64(f.HighDateTime)<<32 | uint64(f.LowDateTime) }
	s := sample{ticks(birth), ticks(kernel) + ticks(user), time.Now()}
	row := point{PID: pid, Memory: counters.Working}
	if old, found := prev[pid]; found && old.birth == s.birth && s.ticks >= old.ticks {
		row.CPU = float64(s.ticks-old.ticks) / 1e5 / s.at.Sub(old.at).Seconds()
	}
	return row, s, true
}

// The lock on a chat's own byte, held until this process ends: Windows lets go of it by itself.
var chatHeld w.Handle
var chatAt int64

func lockByte(at int64) error {
	return w.LockFileEx(chatHeld, w.LOCKFILE_EXCLUSIVE_LOCK|w.LOCKFILE_FAIL_IMMEDIATELY, 0, 1, 0, &w.Overlapped{Offset: uint32(at), OffsetHigh: uint32(at >> 32)})
}

// moveLock follows the program into another conversation, so that one cannot be opened twice either.
func moveLock(at int64) {
	if chatHeld != 0 && at != chatAt && lockByte(at) == nil {
		w.UnlockFileEx(chatHeld, 0, 1, 0, &w.Overlapped{Offset: uint32(chatAt), OffsetHigh: uint32(chatAt >> 32)})
		chatAt = at
	}
}

// claim takes it, and waits a little for a program that is still stopping. Only a lock somebody
// holds refuses the start; any other trouble with the file must not stop a chat.
func claim(path string, at int64) bool {
	name, err := w.UTF16PtrFromString(path)
	if err == nil {
		chatHeld, err = w.CreateFile(name, w.GENERIC_READ|w.GENERIC_WRITE, w.FILE_SHARE_READ|w.FILE_SHARE_WRITE|w.FILE_SHARE_DELETE, nil, w.OPEN_ALWAYS, w.FILE_ATTRIBUTE_NORMAL, 0)
	}
	if err != nil {
		diagnostic("chat lock", err)
		return true
	}
	for end := time.Now().Add(refuseAfter); ; time.Sleep(100 * time.Millisecond) {
		err = lockByte(at)
		if err == nil {
			chatAt = at
			return true
		}
		if err != w.ERROR_LOCK_VIOLATION && err != w.ERROR_IO_PENDING {
			diagnostic("chat lock", err)
			return true
		}
		if time.Now().After(end) {
			return false
		}
	}
}

func run(mode string, args []string) bool {
	if mode == "updates" {
		updateCache(args)
		return true
	}
	if mode == "optimize" {
		optimizeRead(args[0])
		return true
	}
	if mode == "interactive" {
		args = alone(args)
	}
	if chatting(mode) {
		if path, at := chatLock(args); path != "" && !claim(path, at) {
			fmt.Fprintln(os.Stderr, refused)
			os.Exit(refusedExit)
		}
		signals := make(chan os.Signal, 1)
		signal.Notify(signals, os.Interrupt)
		defer signal.Stop(signals)
		nativeCheck(mode, args)
		return keepChat(mode, args, keeperCommand(args), func(int) {}, signals)
	}

	job, err := w.CreateJobObject(nil, nil)
	if err != nil {
		return diagnostic("create job", err)
	}
	defer w.CloseHandle(job)
	var limits w.JOBOBJECT_EXTENDED_LIMIT_INFORMATION
	limits.BasicLimitInformation.LimitFlags = w.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
	if _, e := w.SetInformationJobObject(job, w.JobObjectExtendedLimitInformation, uintptr(unsafe.Pointer(&limits)), uint32(unsafe.Sizeof(limits))); e != nil {
		return diagnostic("job limits", e)
	}
	r, input, e := os.Pipe()
	if e != nil {
		return diagnostic("input pipe", e)
	}
	output, out, e := os.Pipe()
	if e != nil {
		return diagnostic("output pipe", e)
	}
	nul, e := os.OpenFile(os.DevNull, os.O_WRONLY, 0)
	if e != nil {
		return diagnostic("null handle", e)
	}
	attr, e := w.NewProcThreadAttributeList(2)
	if e != nil {
		return diagnostic("attributes", e)
	}
	defer attr.Delete()
	// Assign at creation, before any provider or child can run.
	const jobList = 0x2000D
	if e := attr.Update(jobList, unsafe.Pointer(&job), unsafe.Sizeof(job)); e != nil {
		return diagnostic("job list", e)
	}
	var si w.StartupInfoEx
	si.Cb = uint32(unsafe.Sizeof(si))
	si.ProcThreadAttributeList = attr.List()
	flags := uint32(w.EXTENDED_STARTUPINFO_PRESENT)
	handles := []w.Handle{w.Handle(r.Fd()), w.Handle(out.Fd()), w.Handle(nul.Fd())}
	var pc w.Handle
	console := mode == "pty" || (mode == "shell" || mode == "interactive")
	drained := make(chan struct{})
	go func() {
		defer close(drained)
		io.Copy(os.Stdout, output)
	}()
	if console {
		cols, rows := initialSize(mode)
		if e := kernel.NewProc("CreatePseudoConsole").Find(); e != nil {
			return diagnostic("find console", e)
		}
		if e := w.CreatePseudoConsole(w.Coord{X: int16(cols), Y: int16(rows)}, handles[0], handles[1], 0, &pc); e != nil {
			return diagnostic("create console", e)
		}
		defer func() {
			w.ClosePseudoConsole(pc)
			select {
			case <-drained:
			case <-time.After(time.Second):
			}
		}()
		// This attribute takes the value of HPCON, unlike the job and handle lists.
		ok, _, cause := updateAttribute.Call(uintptr(unsafe.Pointer(attr.List())), 0, 0x20016, uintptr(pc), unsafe.Sizeof(pc), 0, 0)
		if ok == 0 {
			return diagnostic("attach console", cause)
		}
		// Without this flag Windows copies this helper's own pipes into the program. It then sees no
		// terminal and waits on a pipe the helper is already reading: a blank screen for ever. With
		// the flag and empty handles it gets the console's.
		si.Flags = w.STARTF_USESTDHANDLES
	} else {
		flags |= w.CREATE_NO_WINDOW
		for _, h := range handles {
			if e := w.SetHandleInformation(h, w.HANDLE_FLAG_INHERIT, w.HANDLE_FLAG_INHERIT); e != nil {
				return diagnostic("inherit handles", e)
			}
		}
		if e := attr.Update(w.PROC_THREAD_ATTRIBUTE_HANDLE_LIST, unsafe.Pointer(&handles[0]), 3*unsafe.Sizeof(job)); e != nil {
			return diagnostic("handle list", e)
		}
		si.Flags = w.STARTF_USESTDHANDLES
		si.StdInput, si.StdOutput, si.StdErr = handles[0], handles[1], handles[2]
		if mode == "auth" {
			si.StdErr = handles[1]
		}
	}
	var pi w.ProcessInformation
	path, e := w.UTF16PtrFromString(args[0])
	if e != nil {
		return diagnostic("program path", e)
	}
	line, e := w.UTF16PtrFromString(w.ComposeCommandLine(args))
	if e != nil {
		return diagnostic("command line", e)
	}
	if e = w.CreateProcess(path, line, nil, nil, !console, flags, nil, nil, &si.StartupInfo, &pi); e != nil {
		return diagnostic("create process", e)
	}
	r.Close()
	out.Close()
	nul.Close()
	w.CloseHandle(pi.Thread)
	defer w.CloseHandle(pi.Process)
	stopped := forward(input, mode, func(rows, cols uint16) error {
		return w.ResizePseudoConsole(pc, w.Coord{X: int16(cols), Y: int16(rows)})
	})
	var members membership
	for {
		result, err := w.WaitForSingleObject(pi.Process, 400)
		select {
		case <-stopped:
			if w.TerminateJobObject(job, 1) != nil {
				return false
			}
			for i := 0; i < 100; i++ {
				if members.refresh(job) && members.Assigned == 0 {
					return true
				}
				time.Sleep(25 * time.Millisecond)
			}
			return false
		default:
		}
		if err != nil {
			return diagnostic("wait", err)
		}
		if result == w.WAIT_OBJECT_0 {
			var code uint32
			if w.GetExitCodeProcess(pi.Process, &code) == nil && tellsExit(mode, code) {
				diagnostic("program exit", syscall.Errno(code))
			}
			w.TerminateJobObject(job, 1)
			return false
		}
	}
}

// nativeCheck says once with which command a chat was started, when the app asked for it.
func nativeCheck(mode string, args []string) {
	if mode != "interactive" || os.Getenv("DIRECTOR_NATIVE_CHECK") != "1" {
		return
	}
	os.Unsetenv("DIRECTOR_NATIVE_CHECK")
	masked := append([]string(nil), args...)
	for i := 1; i < len(masked); i++ {
		if args[i-1] == "--session-id" || args[i-1] == "--resume" || args[i-1] == "resume" {
			masked[i] = "[redacted]"
		}
	}
	fmt.Fprintln(os.Stderr, "command: "+w.ComposeCommandLine(masked))
}

// tellsExit: this owner ends with 1 whatever the program said, so the app reads the end of a command
// (mode list) from this line, also a good one.
func tellsExit(mode string, code uint32) bool {
	return mode == "interactive" || mode == "list" || code != 0
}

// No console window may flash up for a question to the program.
func quiet(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: w.CREATE_NO_WINDOW}
}

func born(pid int) (uint64, string) { at, _ := birth(pid); return at, "" }
func chatTelemetry(ctx context.Context, pid int, group keeper.Group, folder keeper.Folder) {
	native, ok := group.(interface{ Job() w.Handle })
	if !ok {
		return
	}
	ticker := time.NewTicker(400 * time.Millisecond)
	defer ticker.Stop()
	var members membership
	last := map[uint32]sample{}
	var builds map[uint32]bool
	var sampled time.Time
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			handle := native.Job()
			if handle == 0 || !members.refresh(handle) {
				continue
			}
			if time.Since(sampled) >= 2*time.Second {
				builds = map[uint32]bool{}
				seen, _ := folder.Rows()
				for _, row := range seen {
					if row.Alive && !row.Unsure && row.Row.Kind == keeper.Build && row.Row.Side == keeper.Windows {
						birth, ok := birth(row.Row.Keeper.PID)
						if ok && fmt.Sprintf("%016x", birth) == row.Row.Keeper.Birth {
							builds[uint32(row.Row.Keeper.PID)] = true
						}
					}
				}
				sampled = time.Now()
			}
			rows := []point{}
			next := map[uint32]sample{}
			all := []process{}
			parents := map[uint32]uint32{}
			for _, id := range members.IDs[:min(int(members.Count), len(members.IDs))] {
				p := describe(uint32(id))
				all = append(all, p)
				parents[p.pid] = p.parent
			}
			for _, p := range all {
				at, apart := p.pid, false
				for i := 0; at != 0 && i < 64; i++ {
					if builds[at] {
						apart = true
						break
					}
					at = parents[at]
				}
				if apart {
					continue
				}
				if row, info, ok := measure(p.pid, last); ok {
					rows = append(rows, row)
					next[p.pid] = info
				}
			}
			last = next
			b, _ := json.Marshal(map[string]any{"tasks": max(0, int(members.Assigned)-1-toolProcesses(all, uint32(pid))), "processes": rows, "heavyEnded": heavyEnded()})
			errLine(b)
		}
	}
}

func hostExitSignal(*os.ProcessState) string { return "" }

func chatCommand(cmd *exec.Cmd) keeper.Launch { return keeper.WindowsSession(cmd) }
