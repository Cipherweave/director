package keeper

import (
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"os/signal"
	"strconv"
	"strings"
	"syscall"
	"unsafe"

	w "golang.org/x/sys/windows"
)

var groupKernel = w.NewLazySystemDLL("kernel32.dll")
var groupOpenJob = groupKernel.NewProc("OpenJobObjectW")
var groupProcessMemory = groupKernel.NewProc("K32GetProcessMemoryInfo")
var groupProcessInJob = groupKernel.NewProc("IsProcessInJob")
var groupConsoleHandler = groupKernel.NewProc("SetConsoleCtrlHandler")

type windowsJob struct {
	job    w.Handle
	root   uint32
	leader w.Handle
	polite bool
}

func windowsJobName(id, number string) (*uint16, error) {
	if !groupID.MatchString(id) {
		return nil, groupBadID(id)
	}
	if _, err := hex.DecodeString(number); len(number) != 32 || err != nil {
		return nil, groupBadID(number)
	}
	return w.UTF16PtrFromString(`Local\DirectorKeeper-` + id + "-" + number)
}

func (processGroups) Make(id string) (Group, error) {
	var seed [16]byte
	if _, err := rand.Read(seed[:]); err != nil {
		return nil, fmt.Errorf("name keeper job: %w", err)
	}
	number := hex.EncodeToString(seed[:])
	name, err := windowsJobName(id, number)
	if err != nil {
		return nil, err
	}
	job, err := w.CreateJobObject(nil, name)
	if err != nil {
		if job != 0 {
			err = errors.Join(err, w.CloseHandle(job))
		}
		return nil, fmt.Errorf("make keeper job: %w", err)
	}
	var limit w.JOBOBJECT_EXTENDED_LIMIT_INFORMATION
	limit.BasicLimitInformation.LimitFlags = w.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
	_, err = w.SetInformationJobObject(job, w.JobObjectExtendedLimitInformation, uintptr(unsafe.Pointer(&limit)), uint32(unsafe.Sizeof(limit)))
	if err != nil {
		return nil, errors.Join(fmt.Errorf("set keeper job limits: %w", err), w.CloseHandle(job))
	}
	return &processGroup{id: Identity{How: "job object", Name: id, Number: number, Certain: true}, backend: &windowsJob{job: job}}, nil
}

func windowsGroupGone(row Row) (bool, error) {
	if row.Keeper.PID <= 1 || row.Group == nil || row.Group.How != "job object" {
		return false, nil
	}
	alive, err := windowsBirthMatches(row.Keeper)
	if alive || err != nil {
		return false, err
	}
	group, err := (processGroups{}).Find(*row.Group)
	if errors.Is(err, ErrGone) {
		return true, nil
	}
	if err != nil {
		return false, err
	}
	return false, group.Close()
}

func (processGroups) Find(id Identity) (Group, error) {
	if id.How == "" {
		if !groupID.MatchString(id.Name) {
			return nil, groupBadID(id.Name)
		}
		return nil, ErrGone
	}
	if id.How != "job object" {
		return nil, fmt.Errorf("cannot find Windows group of type %q", id.How)
	}
	name, err := windowsJobName(id.Name, id.Number)
	if err != nil {
		return nil, err
	}
	const queryAndTerminate = 4 | 8
	handle, _, callErr := groupOpenJob.Call(queryAndTerminate, 0, uintptr(unsafe.Pointer(name)))
	if handle == 0 {
		if errors.Is(callErr, w.ERROR_FILE_NOT_FOUND) {
			return nil, ErrGone
		}
		return nil, fmt.Errorf("open keeper job: %w", callErr)
	}
	return &processGroup{id: id, backend: &windowsJob{job: w.Handle(handle)}, started: true}, nil
}

func (g *windowsJob) start(cmd *exec.Cmd) (func(bool) error, error) {
	return startWindowsGate(cmd, func(pid int) error {
		process, err := w.OpenProcess(w.PROCESS_SET_QUOTA|w.PROCESS_TERMINATE|w.SYNCHRONIZE, false, uint32(pid))
		if err != nil {
			return fmt.Errorf("open gated process: %w", err)
		}
		if err := w.AssignProcessToJobObject(g.job, process); err != nil {
			return errors.Join(fmt.Errorf("assign gated process to keeper job: %w", err), w.CloseHandle(process))
		}
		g.root, g.leader = uint32(pid), process
		return nil
	})
}

type groupJobAccounting struct {
	times                             [4]int64
	faults, total, active, terminated uint32
}

func (g *windowsJob) empty() (bool, error) {
	var data groupJobAccounting
	err := w.QueryInformationJobObject(g.job, w.JobObjectBasicAccountingInformation, uintptr(unsafe.Pointer(&data)), uint32(unsafe.Sizeof(data)), nil)
	if err != nil {
		return false, fmt.Errorf("read keeper job process count: %w", err)
	}
	return data.active == 0, nil
}

func (g *windowsJob) held() (Memory, error) {
	empty, err := g.empty()
	if err != nil {
		return nil, err
	}
	if empty {
		return Memory{Physical: 0, Commit: 0}, nil
	}
	const jobMemoryUsageInformation = 28
	var data struct{ current, peak uint64 }
	commitErr := w.QueryInformationJobObject(g.job, jobMemoryUsageInformation, uintptr(unsafe.Pointer(&data)), uint32(unsafe.Sizeof(data)), nil)
	memory := Memory{}
	if commitErr == nil {
		memory[Commit] = data.current
	} else {
		commitErr = fmt.Errorf("read keeper job commit: %w", commitErr)
	}
	physical, residentErr := g.privateWorkingSet()
	if residentErr == nil {
		memory[Physical] = physical
	}
	return memory, errors.Join(commitErr, residentErr)
}

type groupProcessCounters struct {
	size, faults                   uint32
	peakWorkingSet, workingSet     uintptr
	peakPagedPool, pagedPool       uintptr
	peakNonPagedPool, nonPagedPool uintptr
	pagefile, peakPagefile         uintptr
	privateUsage                   uintptr
}

type groupProcessCounters2 struct {
	groupProcessCounters
	privateWorkingSet uintptr
	sharedCommit      uint64
}

func (g *windowsJob) privateWorkingSet() (uint64, error) {
	// The first eight bytes are two DWORD counts followed by a pointer-sized PID array.
	const headerSize = 8
	const pointerSize = int(unsafe.Sizeof(uintptr(0)))
	var pids []uintptr
	for slots := 16; ; slots *= 2 {
		list := make([]uintptr, headerSize/pointerSize+slots)
		ptr := unsafe.Pointer(&list[0])
		err := w.QueryInformationJobObject(g.job, w.JobObjectBasicProcessIdList,
			uintptr(ptr), uint32(len(list)*pointerSize), nil)
		if errors.Is(err, w.ERROR_MORE_DATA) {
			continue
		}
		if err != nil {
			return 0, fmt.Errorf("list keeper job processes: %w", err)
		}
		count := *(*uint32)(unsafe.Add(ptr, 4))
		if count > uint32(slots) {
			return 0, errors.New("invalid keeper job process count")
		}
		pids = list[headerSize/pointerSize : headerSize/pointerSize+int(count)]
		break
	}
	var total uint64
	for _, pid := range pids {
		private, err := g.processWorkingSet(uint32(pid))
		if err != nil {
			return 0, fmt.Errorf("read keeper job process %d memory: %w", pid, err)
		}
		total += private
	}
	return total, nil
}

func (g *windowsJob) processWorkingSet(pid uint32) (bytes uint64, err error) {
	process, err := w.OpenProcess(w.PROCESS_QUERY_LIMITED_INFORMATION|w.SYNCHRONIZE, false, pid)
	if errors.Is(err, w.ERROR_INVALID_PARAMETER) {
		return 0, nil
	}
	if err != nil {
		return 0, err
	}
	defer func() { err = errors.Join(err, w.CloseHandle(process)) }()
	// The PID could have been recycled after reading the list.
	var member int32
	ok, _, callErr := groupProcessInJob.Call(uintptr(process), uintptr(g.job), uintptr(unsafe.Pointer(&member)))
	if ok == 0 {
		return 0, groupProcessReadError(process, callErr)
	}
	if member == 0 {
		return 0, nil
	}
	data := groupProcessCounters2{privateWorkingSet: ^uintptr(0)}
	data.size = uint32(unsafe.Sizeof(data))
	ok, _, callErr = groupProcessMemory.Call(uintptr(process), uintptr(unsafe.Pointer(&data)), uintptr(data.size))
	if ok != 0 && data.privateWorkingSet != ^uintptr(0) {
		return uint64(data.privateWorkingSet), nil
	}
	if ok == 0 && !errors.Is(callErr, w.ERROR_INVALID_PARAMETER) && !errors.Is(callErr, w.ERROR_BAD_LENGTH) &&
		!errors.Is(callErr, w.ERROR_INSUFFICIENT_BUFFER) && !errors.Is(callErr, w.ERROR_NOT_SUPPORTED) {
		return 0, groupProcessReadError(process, callErr)
	}
	// Older Windows releases can only report the extended counters.
	data.size = uint32(unsafe.Sizeof(data.groupProcessCounters))
	ok, _, callErr = groupProcessMemory.Call(uintptr(process), uintptr(unsafe.Pointer(&data)), uintptr(data.size))
	if ok == 0 {
		return 0, groupProcessReadError(process, callErr)
	}
	return uint64(min(data.workingSet, data.privateUsage)), nil
}

func groupProcessReadError(process w.Handle, cause error) error {
	state, err := w.WaitForSingleObject(process, 0)
	if err == nil && state == w.WAIT_OBJECT_0 {
		return nil
	}
	return errors.Join(cause, err)
}

func (g *windowsJob) stop(force bool) error {
	// A chat's terminal has no console that this program could ask politely: waiting is for nothing.
	if force || g.root == 0 {
		if err := w.TerminateJobObject(g.job, 137); err != nil {
			return fmt.Errorf("terminate keeper job: %w", err)
		}
		return nil
	}
	if g.polite {
		return nil
	}
	// Keeping the leader's process handle prevents its PID from being recycled.
	state, err := w.WaitForSingleObject(g.leader, 0)
	if err != nil {
		return fmt.Errorf("check console group leader: %w", err)
	}
	g.polite = true
	if state == w.WAIT_OBJECT_0 {
		return nil
	}
	if state != uint32(w.WAIT_TIMEOUT) {
		return fmt.Errorf("unexpected console group leader state %#x", state)
	}
	err = w.GenerateConsoleCtrlEvent(w.CTRL_BREAK_EVENT, g.root)
	// GUI processes and detached console jobs have no target for a console event.
	if errors.Is(err, w.ERROR_INVALID_HANDLE) || errors.Is(err, w.ERROR_INVALID_PARAMETER) || errors.Is(err, w.ERROR_ACCESS_DENIED) {
		return nil
	}
	return err
}

func (g *windowsJob) close() error {
	return errors.Join(w.CloseHandle(g.job), closeWindowsGroupHandle(g.leader))
}

func init() {
	if len(os.Args) < 8 || os.Args[1] != WindowsGateMode {
		return
	}
	gateNumber, gateErr := strconv.ParseUint(os.Args[2], 10, 64)
	statusNumber, statusErr := strconv.ParseUint(os.Args[3], 10, 64)
	flags, flagsErr := strconv.ParseUint(os.Args[4], 10, 32)
	if gateErr != nil || statusErr != nil || flagsErr != nil {
		os.Exit(126)
	}
	gate := os.NewFile(uintptr(gateNumber), "keeper gate")
	status := os.NewFile(uintptr(statusNumber), "keeper exec status")
	var permit [1]byte
	_, err := io.ReadFull(gate, permit[:])
	if closeErr := gate.Close(); err != nil || closeErr != nil || permit[0] != 1 {
		os.Exit(125)
	}
	// The wrapper waits through Ctrl+C while the payload receives the console event.
	interrupt := make(chan os.Signal, 1)
	signal.Notify(interrupt, os.Interrupt)
	defer signal.Stop(interrupt)
	// A new console process group initially ignores Ctrl+C. Restore the normal default.
	groupConsoleHandler.Call(0, 0)
	child := &exec.Cmd{
		Path: os.Args[7], Args: os.Args[8:], Stdin: os.Stdin, Stdout: os.Stdout, Stderr: os.Stderr,
		SysProcAttr: &syscall.SysProcAttr{CreationFlags: uint32(flags), CmdLine: os.Args[5]},
	}
	for _, value := range strings.Fields(os.Args[6]) {
		handle, err := strconv.ParseUint(value, 10, 64)
		if err != nil {
			windowsGateFailure(status, err)
		}
		child.SysProcAttr.AdditionalInheritedHandles = append(child.SysProcAttr.AdditionalInheritedHandles, syscall.Handle(handle))
	}
	if err := child.Start(); err != nil {
		windowsGateFailure(status, err)
	}
	if err := status.Close(); err != nil {
		if killErr := child.Process.Kill(); killErr != nil {
			fmt.Fprintln(os.Stderr, errors.Join(err, killErr))
		}
	}
	err = child.Wait()
	var exit *exec.ExitError
	if errors.As(err, &exit) {
		os.Exit(exit.ExitCode())
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(126)
	}
	os.Exit(0)
}

func windowsGateFailure(status *os.File, err error) {
	if _, writeErr := fmt.Fprint(status, err); writeErr != nil {
		fmt.Fprintln(os.Stderr, errors.Join(err, writeErr))
	}
	os.Exit(126)
}

func inheritableGroupHandle(file *os.File) (w.Handle, error) {
	var handle w.Handle
	err := w.DuplicateHandle(w.CurrentProcess(), w.Handle(file.Fd()), w.CurrentProcess(), &handle, 0, true, w.DUPLICATE_SAME_ACCESS)
	return handle, err
}

func startWindowsGate(cmd *exec.Cmd, attach func(int) error) (func(bool) error, error) {
	self, err := os.Executable()
	if err != nil {
		return nil, fmt.Errorf("locate keeper: %w", err)
	}
	var original syscall.SysProcAttr
	if cmd.SysProcAttr != nil {
		original = *cmd.SysProcAttr
	}
	if original.ParentProcess != 0 || original.Token != 0 || original.NoInheritHandles || original.CreationFlags&(w.CREATE_SUSPENDED|w.CREATE_BREAKAWAY_FROM_JOB) != 0 {
		return nil, errors.New("command process options conflict with keeper containment")
	}
	gate, permit, err := os.Pipe()
	if err != nil {
		return nil, fmt.Errorf("open command gate: %w", err)
	}
	status, ack, err := os.Pipe()
	if err != nil {
		return nil, errors.Join(err, gate.Close(), permit.Close())
	}
	gateHandle, gateErr := inheritableGroupHandle(gate)
	ackHandle, ackErr := inheritableGroupHandle(ack)
	if gateErr != nil || ackErr != nil {
		return nil, errors.Join(gateErr, ackErr, closeWindowsGroupHandle(gateHandle), closeWindowsGroupHandle(ackHandle),
			gate.Close(), permit.Close(), status.Close(), ack.Close())
	}
	path, args, attr := cmd.Path, cmd.Args, cmd.SysProcAttr
	childArgs := args
	if len(childArgs) == 0 {
		childArgs = []string{path}
	}
	var inherited []string
	for _, handle := range original.AdditionalInheritedHandles {
		inherited = append(inherited, strconv.FormatUint(uint64(handle), 10))
	}
	wrapper := original
	wrapper.CreationFlags = w.CREATE_NEW_PROCESS_GROUP
	wrapper.CmdLine = ""
	wrapper.AdditionalInheritedHandles = append(append([]syscall.Handle(nil), original.AdditionalInheritedHandles...), syscall.Handle(gateHandle), syscall.Handle(ackHandle))
	targetFlags := original.CreationFlags &^ w.CREATE_NEW_PROCESS_GROUP
	cmd.Path, cmd.SysProcAttr = self, &wrapper
	cmd.Args = append([]string{self, WindowsGateMode, strconv.FormatUint(uint64(gateHandle), 10), strconv.FormatUint(uint64(ackHandle), 10),
		strconv.FormatUint(uint64(targetFlags), 10), original.CmdLine, strings.Join(inherited, " "), path}, childArgs...)
	err = cmd.Start()
	cmd.Path, cmd.Args, cmd.SysProcAttr = path, args, attr
	closeErr := errors.Join(gate.Close(), ack.Close(), w.CloseHandle(gateHandle), w.CloseHandle(ackHandle))
	if err != nil {
		return nil, errors.Join(err, closeErr, permit.Close(), status.Close())
	}
	if closeErr == nil {
		closeErr = attach(cmd.Process.Pid)
	}
	if closeErr != nil {
		closeErr = errors.Join(closeErr, permit.Close(), status.Close())
		waitErr := cmd.Wait()
		var exit *exec.ExitError
		if errors.As(waitErr, &exit) && exit.ExitCode() == 125 {
			waitErr = nil
		}
		return nil, errors.Join(closeErr, waitErr)
	}
	return func(run bool) error {
		if !run {
			return errors.Join(permit.Close(), status.Close())
		}
		_, writeErr := permit.Write([]byte{1})
		closeErr := permit.Close()
		message, readErr := io.ReadAll(io.LimitReader(status, 4096))
		statusErr := status.Close()
		if len(message) != 0 {
			readErr = errors.Join(readErr, fmt.Errorf("create process %s: %s", path, message))
		}
		return errors.Join(writeErr, closeErr, readErr, statusErr)
	}, nil
}

func closeWindowsGroupHandle(handle w.Handle) error {
	if handle == 0 {
		return nil
	}
	return w.CloseHandle(handle)
}

func (g *processGroup) SetMemoryLimit(bytes uint64) error {
	g.mu.Lock()
	defer g.mu.Unlock()
	backend, ok := g.backend.(*windowsJob)
	if !ok {
		return nil
	}
	if uint64(uintptr(bytes)) != bytes {
		return errors.New("job memory limit does not fit this platform")
	}
	var limits w.JOBOBJECT_EXTENDED_LIMIT_INFORMATION
	if err := w.QueryInformationJobObject(backend.job, w.JobObjectExtendedLimitInformation, uintptr(unsafe.Pointer(&limits)), uint32(unsafe.Sizeof(limits)), nil); err != nil {
		return err
	}
	limits.BasicLimitInformation.LimitFlags |= w.JOB_OBJECT_LIMIT_JOB_MEMORY
	limits.JobMemoryLimit = uintptr(bytes)
	_, err := w.SetInformationJobObject(backend.job, w.JobObjectExtendedLimitInformation, uintptr(unsafe.Pointer(&limits)), uint32(unsafe.Sizeof(limits)))
	return err
}
