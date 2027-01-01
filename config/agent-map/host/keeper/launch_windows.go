package keeper

import (
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"sync"
	"sync/atomic"
	"time"
	"unsafe"

	w "golang.org/x/sys/windows"
)

type PTY struct {
	cmd             *exec.Cmd
	input, output   *os.File
	console         w.Handle
	mu              sync.Mutex
	process, thread w.Handle
	pid             int
	reading         atomic.Bool
	over            sync.Once
	whole           chan struct{}
}

func OpenPTY(cmd *exec.Cmd, rows, cols uint16) (*PTY, error) {
	in, input, err := os.Pipe()
	if err != nil {
		return nil, err
	}
	defer in.Close()
	output, out, err := os.Pipe()
	if err != nil {
		return nil, errors.Join(err, input.Close())
	}
	defer out.Close()
	p := &PTY{cmd: cmd, input: input, output: output, whole: make(chan struct{})}
	err = w.CreatePseudoConsole(w.Coord{X: int16(cols), Y: int16(rows)}, w.Handle(in.Fd()), w.Handle(out.Fd()), 0, &p.console)
	if err != nil {
		return nil, errors.Join(err, input.Close(), output.Close())
	}
	return p, nil
}

func (g *processGroup) Job() w.Handle {
	g.mu.Lock()
	defer g.mu.Unlock()
	if native, ok := g.backend.(*windowsJob); ok && !g.closed {
		return native.job
	}
	return 0
}

func (p *PTY) Stage(group Group) (func() error, error) {
	jobGroup, ok := group.(interface{ Job() w.Handle })
	if !ok {
		return nil, errors.New("terminal requires a Windows job")
	}
	job := jobGroup.Job()
	if job == 0 {
		return nil, ErrGone
	}
	if p.cmd.Err != nil {
		return nil, p.cmd.Err
	}
	attr, err := w.NewProcThreadAttributeList(2)
	if err != nil {
		return nil, err
	}
	defer attr.Delete()
	if err := attr.Update(0x2000D, unsafe.Pointer(&job), unsafe.Sizeof(job)); err != nil {
		return nil, err
	}
	var handles [3]w.Handle
	var inherit bool
	if p.console != 0 {
		update := groupKernel.NewProc("UpdateProcThreadAttribute")
		okValue, _, cause := update.Call(uintptr(unsafe.Pointer(attr.List())), 0, 0x20016, uintptr(p.console), unsafe.Sizeof(p.console), 0, 0)
		if okValue == 0 {
			return nil, fmt.Errorf("attach pseudo console: %w", cause)
		}
	} else {
		nul, err := os.OpenFile(os.DevNull, os.O_RDWR, 0)
		if err != nil {
			return nil, err
		}
		defer nul.Close()
		for i, stream := range []any{p.cmd.Stdin, p.cmd.Stdout, p.cmd.Stderr} {
			file := nul
			if stream != nil {
				var ok bool
				file, ok = stream.(*os.File)
				if !ok {
					return nil, errors.New("Windows session streams must be files")
				}
			}
			if err := w.DuplicateHandle(w.CurrentProcess(), w.Handle(file.Fd()), w.CurrentProcess(), &handles[i], 0, true, w.DUPLICATE_SAME_ACCESS); err != nil {
				return nil, err
			}
			defer w.CloseHandle(handles[i])
		}
		if err := attr.Update(w.PROC_THREAD_ATTRIBUTE_HANDLE_LIST, unsafe.Pointer(&handles[0]), unsafe.Sizeof(handles)); err != nil {
			return nil, err
		}
		inherit = true
	}
	path, err := w.UTF16PtrFromString(p.cmd.Path)
	if err != nil {
		return nil, err
	}
	line, err := w.UTF16PtrFromString(w.ComposeCommandLine(p.cmd.Args))
	if err != nil {
		return nil, err
	}
	var dir *uint16
	if p.cmd.Dir != "" {
		dir, err = w.UTF16PtrFromString(p.cmd.Dir)
		if err != nil {
			return nil, err
		}
	}
	var env []uint16
	for _, entry := range p.cmd.Environ() {
		value, err := w.UTF16FromString(entry)
		if err != nil {
			return nil, err
		}
		env = append(env, value...)
	}
	if len(env) == 0 {
		env = append(env, 0)
	}
	env = append(env, 0)
	var si w.StartupInfoEx
	si.Cb = uint32(unsafe.Sizeof(si))
	si.Flags = w.STARTF_USESTDHANDLES
	si.StdInput, si.StdOutput, si.StdErr = handles[0], handles[1], handles[2]
	si.ProcThreadAttributeList = attr.List()
	var pi w.ProcessInformation
	flags := uint32(w.EXTENDED_STARTUPINFO_PRESENT | w.CREATE_SUSPENDED | w.CREATE_UNICODE_ENVIRONMENT)
	if inherit {
		flags |= w.CREATE_NO_WINDOW
	}
	if err := w.CreateProcess(path, line, nil, nil, inherit, flags, &env[0], dir, &si.StartupInfo, &pi); err != nil {
		return nil, err
	}
	p.process, p.thread = pi.Process, pi.Thread
	p.pid = int(pi.ProcessId)
	return func() error {
		p.mu.Lock()
		defer p.mu.Unlock()
		if p.thread == 0 {
			return errors.New("terminal thread is already closed")
		}
		_, err := w.ResumeThread(p.thread)
		closeErr := w.CloseHandle(p.thread)
		p.thread = 0
		return errors.Join(err, closeErr)
	}, nil
}

func (p *PTY) Wait() (int, error) {
	state, err := w.WaitForSingleObject(p.process, w.INFINITE)
	p.mu.Lock()
	defer p.mu.Unlock()
	defer func() {
		w.CloseHandle(p.process)
		p.process = 0
		if p.thread != 0 {
			w.CloseHandle(p.thread)
			p.thread = 0
		}
	}()
	if err != nil {
		return -1, err
	}
	if state != w.WAIT_OBJECT_0 {
		return -1, fmt.Errorf("unexpected terminal process wait state %d", state)
	}
	var code uint32
	if err := w.GetExitCodeProcess(p.process, &code); err != nil {
		return -1, err
	}
	return int(code), nil
}

func (p *PTY) Kill() error {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.process == 0 {
		return os.ErrProcessDone
	}
	return w.TerminateProcess(p.process, 137)
}

// Read also notes that somebody reads, and when that one has all of it.
func (p *PTY) Read(b []byte) (int, error) {
	p.reading.Store(true)
	n, err := p.output.Read(b)
	if err != nil && p.whole != nil {
		p.over.Do(func() { close(p.whole) })
	}
	return n, err
}
func (p *PTY) Write(b []byte) (int, error) { return p.input.Write(b) }
func (p *PTY) Resize(rows, cols uint16) error {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.console == 0 {
		return os.ErrClosed
	}
	return w.ResizePseudoConsole(p.console, w.Coord{X: int16(cols), Y: int16(rows)})
}
func (p *PTY) Close() error {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.console == 0 {
		return nil
	}
	// ConPTY can write a final frame while closing. Keep the read handle
	// open and drain it even when the caller has stopped consuming output.
	// Whoever reads already gets that frame first, for at most a second.
	drained, closed := make(chan struct{}), make(chan struct{})
	console := p.console
	p.console = 0
	go func() { defer close(closed); w.ClosePseudoConsole(console) }()
	if p.reading.Load() {
		select {
		case <-p.whole:
		case <-time.After(time.Second):
		}
	}
	go func() {
		defer close(drained)
		_, _ = io.Copy(io.Discard, p.output)
	}()
	<-closed
	outputErr := p.output.Close()
	<-drained
	return errors.Join(p.input.Close(), outputErr)
}

func (p *PTY) SetKeeperParent(id string) { runParentEnv(p.cmd, id) }

func runInside(groups Groups, outer, inner Identity) (bool, error) {
	if outer.How != "job object" || inner.How != "job object" {
		return false, nil
	}
	group, err := groups.Find(outer)
	if err != nil {
		return false, err
	}
	candidate, ok := group.(interface{ Job() w.Handle })
	if !ok {
		return false, group.Close()
	}
	var inside int32
	okValue, _, cause := groupProcessInJob.Call(uintptr(w.CurrentProcess()), uintptr(candidate.Job()), uintptr(unsafe.Pointer(&inside)))
	if okValue == 0 {
		err = cause
	}
	return inside != 0, errors.Join(err, group.Close())
}

func (p *PTY) PID() int { return p.pid }

// WindowsSession launches a structured-protocol chat with pipes, while giving
// the keeper the real leader identity and assigning it to the job at creation.
func WindowsSession(cmd *exec.Cmd) Launch { return &PTY{cmd: cmd} }
