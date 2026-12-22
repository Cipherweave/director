package main

import (
	"fmt"
	"os"
	"os/exec"
	"os/signal"
	"runtime"
	"sync/atomic"
	"syscall"
	"unsafe"

	w "golang.org/x/sys/windows"
)

// This program puts itself in a job, so everything it starts is in it too. Windows ends the job
// with the program, however that ends, and lets go of the lock of the step's file.

// tryLock takes a byte far behind the text: a lock on Windows also stops others from reading it.
func tryLock(f *os.File) bool {
	return w.LockFileEx(w.Handle(f.Fd()), w.LOCKFILE_EXCLUSIVE_LOCK|w.LOCKFILE_FAIL_IMMEDIATELY, 0, 1, 0, &w.Overlapped{OffsetHigh: 1}) == nil
}

func readRoom() room {
	var m struct {
		size, load  uint32
		total, free uint64
		rest        [5]uint64
	}
	m.size = uint32(unsafe.Sizeof(m))
	kernel.NewProc("GlobalMemoryStatusEx").Call(uintptr(unsafe.Pointer(&m)))
	return room{free: m.free, total: m.total, cores: runtime.NumCPU()}
}

func seconds(f w.Filetime) float64 {
	return float64(uint64(f.HighDateTime)<<32|uint64(f.LowDateTime)) / 1e7
}

// busySeconds is the processor time the whole computer has used, waiting left out.
func busySeconds() float64 {
	var idle, system, user w.Filetime
	ok, _, _ := kernel.NewProc("GetSystemTimes").Call(uintptr(unsafe.Pointer(&idle)), uintptr(unsafe.Pointer(&system)), uintptr(unsafe.Pointer(&user)))
	if ok == 0 {
		return 0
	}
	// The time of the system holds the idle time.
	return seconds(system) - seconds(idle) + seconds(user)
}

// What Windows says on the port of a job when its memory limit was reached.
const jobMemoryLimit = 10

// limited starts the command in a job of its own with the memory limit, inside the one of the step:
// this program is not in it and stays able to say what happened. over is called when Windows refuses
// memory because of the limit, heard returns when all that Windows said until then was read. No job
// (0): it runs, and only the measuring looks after it.
func limited(cmd *exec.Cmd, limit uint64, over func()) (job w.Handle, heard func(), err error) {
	heard = func() {}
	if limit == 0 {
		return 0, heard, cmd.Start()
	}
	// Held until it is in the job, so that nothing it starts can be outside.
	cmd.SysProcAttr = &syscall.SysProcAttr{CreationFlags: w.CREATE_SUSPENDED}
	if err = cmd.Start(); err != nil {
		return 0, heard, err
	}
	p, err := w.OpenProcess(w.PROCESS_SET_QUOTA|w.PROCESS_TERMINATE|w.PROCESS_SUSPEND_RESUME, false, uint32(cmd.Process.Pid))
	if err != nil {
		cmd.Process.Kill()
		cmd.Wait()
		return 0, heard, err
	}
	defer w.CloseHandle(p)
	defer w.NewLazySystemDLL("ntdll.dll").NewProc("NtResumeProcess").Call(uintptr(p))
	job, e := w.CreateJobObject(nil, nil)
	if e != nil {
		diagnostic("job of the limit", e)
		return 0, heard, nil
	}
	port, e := w.CreateIoCompletionPort(w.InvalidHandle, 0, 0, 1)
	if e == nil {
		to := struct {
			key  uintptr
			port w.Handle
		}{0, port}
		_, e = w.SetInformationJobObject(job, w.JobObjectAssociateCompletionPortInformation, uintptr(unsafe.Pointer(&to)), uint32(unsafe.Sizeof(to)))
	}
	if e == nil {
		var limits w.JOBOBJECT_EXTENDED_LIMIT_INFORMATION
		limits.BasicLimitInformation.LimitFlags = w.JOB_OBJECT_LIMIT_JOB_MEMORY
		limits.JobMemoryLimit = uintptr(limit)
		_, e = w.SetInformationJobObject(job, w.JobObjectExtendedLimitInformation, uintptr(unsafe.Pointer(&limits)), uint32(unsafe.Sizeof(limits)))
	}
	if e == nil {
		e = w.AssignProcessToJobObject(job, p)
	}
	if e != nil {
		diagnostic("job of the limit", e)
		w.CloseHandle(job)
		return 0, heard, nil
	}
	read := make(chan struct{})
	go func() {
		for {
			var what uint32
			var key uintptr
			var about *w.Overlapped
			if w.GetQueuedCompletionStatus(port, &what, &key, &about, w.INFINITE) != nil {
				return
			}
			if what == 0 {
				close(read)
				return
			}
			if what == jobMemoryLimit {
				over()
				w.TerminateJobObject(job, 137)
			}
		}
	}()
	return job, func() {
		if w.PostQueuedCompletionStatus(port, 0, 0, nil) == nil {
			<-read
		}
	}, nil
}

// ownJob puts this program in a new job that ends with it, at low priority.
func ownJob() (w.Handle, error) {
	job, err := w.CreateJobObject(nil, nil)
	if err != nil {
		return 0, err
	}
	var limits w.JOBOBJECT_EXTENDED_LIMIT_INFORMATION
	limits.BasicLimitInformation.LimitFlags = w.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
	if _, err = w.SetInformationJobObject(job, w.JobObjectExtendedLimitInformation, uintptr(unsafe.Pointer(&limits)), uint32(unsafe.Sizeof(limits))); err == nil {
		err = w.AssignProcessToJobObject(job, w.CurrentProcess())
	}
	if err != nil {
		w.CloseHandle(job)
		return 0, err
	}
	return job, nil
}

func runStep(path string, args []string, q *queue, limit uint64) int {
	job, err := ownJob()
	if err != nil {
		diagnostic("job of the step", err)
	}
	// What it starts inherits this class.
	w.SetPriorityClass(w.CurrentProcess(), w.BELOW_NORMAL_PRIORITY_CLASS)
	// Ctrl C reaches the command as well: it decides, and this program gives back its code.
	heard := make(chan os.Signal, 8)
	signal.Notify(heard, os.Interrupt)
	cmd := exec.Command(path)
	cmd.Args = args
	cmd.Stdin, cmd.Stdout, cmd.Stderr = os.Stdin, os.Stdout, os.Stderr
	var over atomic.Bool
	inner, heardAll, err := limited(cmd, limit, func() { over.Store(true) })
	if err != nil {
		diagnostic("start", err)
		return 126
	}
	ended, measured := make(chan struct{}), make(chan struct{})
	go func() {
		defer close(measured)
		if (q == nil && limit == 0) || job == 0 {
			return
		}
		last := map[uint32]sample{}
		members := new(membership)
		q.follow(ended, limit, func() (memory, swapped uint64, cores float64) {
			if !members.refresh(job) {
				return
			}
			next := map[uint32]sample{}
			for _, id := range members.IDs[:members.Count] {
				if int(id) == os.Getpid() {
					continue
				}
				if row, s, ok := measure(uint32(id), last); ok {
					memory += uint64(row.Memory)
					cores += row.CPU / 100
					next[row.PID] = s
				}
			}
			last = next
			return
		}, func() {
			over.Store(true)
			if inner != 0 {
				w.TerminateJobObject(inner, 137)
				return
			}
			// Only the job around both is left, and it ends this program too: say it first.
			q.stopped(limit)
			w.TerminateJobObject(job, 137)
		})
	}()
	cmd.Wait()
	heardAll()
	close(ended)
	<-measured
	if job != 0 {
		var sum struct {
			User, Kernel, PeriodUser, PeriodKernel int64
			Faults, Total, Active, Terminated      uint32
		}
		if q != nil && w.QueryInformationJobObject(job, w.JobObjectBasicAccountingInformation, uintptr(unsafe.Pointer(&sum)), uint32(unsafe.Sizeof(sum)), nil) == nil {
			q.used = float64(sum.User+sum.Kernel) / 1e7
		}
		// It ended by itself: what it left running on purpose goes on, as without this program.
		var none w.JOBOBJECT_EXTENDED_LIMIT_INFORMATION
		w.SetInformationJobObject(job, w.JobObjectExtendedLimitInformation, uintptr(unsafe.Pointer(&none)), uint32(unsafe.Sizeof(none)))
	}
	if inner != 0 && q != nil {
		// Windows limits what was asked for, so that is also what the next turn has to know.
		var most w.JOBOBJECT_EXTENDED_LIMIT_INFORMATION
		if w.QueryInformationJobObject(inner, w.JobObjectExtendedLimitInformation, uintptr(unsafe.Pointer(&most)), uint32(unsafe.Sizeof(most)), nil) == nil {
			q.me.High = max(q.me.High, uint64(most.PeakJobMemoryUsed))
		}
	}
	if over.Load() {
		return q.stopped(limit)
	}
	return cmd.ProcessState.ExitCode()
}

// keep belongs to Linux: here the job does that work.
func keep(uint64, string, []string) int {
	fmt.Fprintln(os.Stderr, heavyUse)
	return 2
}

// heavyParts are the processes that heavy steps of this user started. The app counts those by
// themselves: as part of an agent they would teach a wrong size.
func heavyParts(rows []map[string]any) map[uint32]bool {
	parts := map[uint32]bool{}
	if len(rows) == 0 {
		return parts
	}
	snapshot, err := w.CreateToolhelp32Snapshot(w.TH32CS_SNAPPROCESS, 0)
	if err != nil {
		return parts
	}
	defer w.CloseHandle(snapshot)
	under := map[uint32][]uint32{}
	entry := w.ProcessEntry32{}
	entry.Size = uint32(unsafe.Sizeof(entry))
	for err = w.Process32First(snapshot, &entry); err == nil; err = w.Process32Next(snapshot, &entry) {
		under[entry.ParentProcessID] = append(under[entry.ParentProcessID], entry.ProcessID)
	}
	todo := []uint32{}
	for _, r := range rows {
		todo = append(todo, uint32(r["pid"].(int)))
	}
	for len(todo) > 0 {
		id := todo[0]
		todo = todo[1:]
		if !parts[id] {
			parts[id] = true
			todo = append(todo, under[id]...)
		}
	}
	return parts
}
