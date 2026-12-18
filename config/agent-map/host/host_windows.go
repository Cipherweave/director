package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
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
	p, err := w.OpenProcess(w.PROCESS_QUERY_INFORMATION|w.PROCESS_VM_READ, false, pid)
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

func run(mode string, args []string) bool {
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
	if mode == "interactive" && os.Getenv("DIRECTOR_NATIVE_CHECK") == "1" {
		os.Unsetenv("DIRECTOR_NATIVE_CHECK")
		masked := append([]string(nil), args...)
		for i := 1; i < len(masked); i++ {
			if args[i-1] == "--session-id" || args[i-1] == "--resume" || args[i-1] == "resume" {
				masked[i] = "[redacted]"
			}
		}
		fmt.Fprintln(os.Stderr, "command: "+w.ComposeCommandLine(masked))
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
	last := map[uint32]sample{}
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
			if w.GetExitCodeProcess(pi.Process, &code) == nil && (mode == "interactive" || code != 0) {
				diagnostic("program exit", syscall.Errno(code))
			}
			w.TerminateJobObject(job, 1)
			return false
		}
		if (mode == "session" || mode == "interactive") && members.refresh(job) {
			rows := []point{}
			next := map[uint32]sample{}
			for _, id := range members.IDs[:members.Count] {
				if row, s, ok := measure(uint32(id), last); ok {
					rows = append(rows, row)
					next[row.PID] = s
				}
			}
			last = next
			json.NewEncoder(os.Stderr).Encode(map[string]any{"tasks": max(0, int(members.Assigned)-1), "processes": rows})
		}
	}
}
