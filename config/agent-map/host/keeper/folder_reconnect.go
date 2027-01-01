package keeper

import (
	"context"
	"errors"
	"maps"
	"slices"
	"sync/atomic"
	"time"
)

// ReconnectFolder owns the Windows connection for an Ubuntu keeper. Call Close
// when the keeper exits. The folder and its reader may be used during startup.
type ReconnectFolder struct {
	noLocks   atomic.Bool
	active    atomic.Pointer[ProxyFolder]
	ctx       context.Context
	cancel    context.CancelFunc
	done      chan struct{}
	localRoot string

	// The gate serializes changes to the file handles and their replay. Readers
	// use active directly and see Windows as unavailable until replay completes.
	gate  chan struct{}
	files map[string]*reconnectFile
	err   error
}

type reconnectFile struct {
	folder *ReconnectFolder
	id     string
	handle File
	row    Row
	taken  bool
	wrote  bool
	note   bool
}

// OpenReconnectFolder starts connecting immediately. Operations can report
// ErrNoWindows until the Windows executable is ready.
func OpenReconnectFolder(executable, windowsRoot, localRoot string) *ReconnectFolder {
	ctx, cancel := context.WithCancel(context.Background())
	f := &ReconnectFolder{
		ctx: ctx, cancel: cancel, done: make(chan struct{}), localRoot: localRoot,
		gate: make(chan struct{}, 1), files: make(map[string]*reconnectFile),
	}
	go f.connect(executable, windowsRoot)
	return f
}

func (f *ReconnectFolder) connect(executable, windowsRoot string) {
	defer close(f.done)
	var unconfirmed Process
	for f.ctx.Err() == nil {
		if unconfirmed.PID != 0 {
			if err := confirmProxyExit(executable, unconfirmed); err != nil {
				f.err = err
				if !f.retry() {
					return
				}
				continue
			}
			unconfirmed = Process{}
			f.err = nil
		}
		p, err := openProxyFolder(f.ctx, executable, windowsRoot)
		if errors.Is(err, ErrFolderLocks) {
			f.noLocks.Store(true)
			return
		}
		if err == nil {
			f.gate <- struct{}{}
			err = f.restore(p)
			if err == nil && f.ctx.Err() == nil {
				f.active.Store(p)
			}
			<-f.gate
			if err == nil {
				select {
				case <-f.ctx.Done():
					f.active.Store(nil)
					f.err = p.Close()
					return
				case <-p.done:
					f.active.Store(nil)
					unconfirmed = p.unconfirmed
					if unconfirmed.PID != 0 {
						f.err = p.Err()
					}
					continue
				}
			}
			_ = p.Close()
		}
		if p != nil {
			unconfirmed = p.unconfirmed
			if unconfirmed.PID != 0 {
				f.err = p.Err()
			}
		}
		if !f.retry() {
			return
		}
	}
}

func (f *ReconnectFolder) retry() bool {
	select {
	case <-f.ctx.Done():
		return false
	case <-time.After(time.Second):
		return true
	}
}

func (f *ReconnectFolder) restore(p *ProxyFolder) error {
	for _, file := range f.files {
		if err := f.ctx.Err(); err != nil {
			return err
		}
		var handle File
		var err error
		if file.taken {
			handle, _, err = p.Take(file.id)
			if err == nil && file.wrote {
				err = handle.Write(file.row)
			}
		} else {
			handle, err = p.Reopen(file.row)
		}
		if errors.Is(err, ErrGone) || (file.taken && errors.Is(err, ErrHeld)) {
			delete(f.files, file.id)
			continue
		}
		if err != nil {
			return err
		}
		file.handle, file.note = handle, true
	}
	return nil
}

func (f *ReconnectFolder) connection() (*ProxyFolder, error) {
	if f.noLocks.Load() {
		return nil, ErrFolderLocks
	}
	p := f.active.Load()
	if p == nil || f.ctx.Err() != nil || p.Unresponsive() {
		return nil, ErrNoWindows
	}
	select {
	case <-p.done:
	case <-p.stop:
	default:
		return p, nil
	}
	return nil, ErrNoWindows
}

func (f *ReconnectFolder) enter() (*ProxyFolder, error) {
	if _, err := f.connection(); err != nil {
		return nil, err
	}
	timer := time.NewTimer(600 * time.Millisecond)
	defer timer.Stop()
	select {
	case f.gate <- struct{}{}:
		p, err := f.connection()
		if err != nil {
			f.leave()
		}
		return p, err
	case <-timer.C:
	case <-f.ctx.Done():
	}
	return nil, ErrNoWindows
}

func (f *ReconnectFolder) leave() { <-f.gate }

func (f *ReconnectFolder) Hold(row Row) (File, error) {
	p, err := f.enter()
	if err != nil {
		return nil, err
	}
	defer f.leave()
	handle, err := p.Hold(row)
	if err != nil {
		return nil, err
	}
	file := &reconnectFile{folder: f, id: row.ID, handle: handle, row: copyReconnectRow(row)}
	f.files[row.ID] = file
	return file, nil
}

func (f *ReconnectFolder) Take(id string) (File, Row, error) {
	p, err := f.enter()
	if err != nil {
		return nil, Row{}, err
	}
	defer f.leave()
	handle, row, err := p.Take(id)
	if err != nil {
		return nil, Row{}, err
	}
	file := &reconnectFile{folder: f, id: id, handle: handle, row: copyReconnectRow(row), taken: true}
	f.files[id] = file
	return file, row, nil
}

func (f *reconnectFile) Write(row Row) error {
	_, err := f.folder.enter()
	if err != nil {
		return err
	}
	defer f.folder.leave()
	if f.folder.files[f.id] != f {
		return errors.New("keeper file is closed")
	}
	if f.note {
		row.Note = "connecting again"
	}
	if err := f.handle.Write(row); err != nil {
		return err
	}
	f.row, f.wrote, f.note = copyReconnectRow(row), true, false
	return nil
}

func (f *reconnectFile) Close() error {
	// The caller already has proof that the row can go. Give the proxy
	// time to resume before releasing that proof with the owner.
	ctx, cancel := context.WithTimeout(f.folder.ctx, HolderEnded)
	defer cancel()
	for {
		err := f.finish(false)
		if !errors.Is(err, ErrNoWindows) {
			return err
		}
		select {
		case <-ctx.Done():
			return err
		case <-time.After(AskAgain):
		}
	}
}

func (f *reconnectFile) Release() error { return f.finish(true) }

func (f *reconnectFile) finish(release bool) error {
	_, err := f.folder.enter()
	if err != nil {
		return err
	}
	defer f.folder.leave()
	if f.folder.files[f.id] != f {
		return nil
	}
	if release {
		err = f.handle.Release()
	} else {
		err = f.handle.Close()
	}
	if err == nil {
		delete(f.folder.files, f.id)
	}
	return err
}

func (f *ReconnectFolder) Lock(ctx context.Context, mine File, named func(Row)) (func() error, error) {
	p, err := f.enter()
	if err != nil {
		return nil, err
	}
	var handle File
	if mine != nil {
		file, ok := mine.(*reconnectFile)
		if !ok || f.files[file.id] != file {
			f.leave()
			return nil, errors.New("admission lock row belongs to another keeper folder")
		}
		handle = file.handle
	}
	f.leave()
	return p.Lock(ctx, handle, named)
}

func (f *ReconnectFolder) Close() error {
	f.cancel()
	<-f.done
	return f.err
}

func (f *ReconnectFolder) Alone(ctx context.Context) (func(), error) {
	return LockAlone(ctx, f.localRoot)
}

func (f *ReconnectFolder) Rows() ([]Seen, error) {
	p, err := f.connection()
	if err != nil {
		return nil, err
	}
	return p.Rows()
}

func (f *ReconnectFolder) Remember(id string, a Answer) error {
	p, err := f.connection()
	if err != nil {
		return err
	}
	return p.Remember(id, a)
}

func (f *ReconnectFolder) Remembered(id string) (Answer, bool, error) {
	p, err := f.connection()
	if err != nil {
		return Answer{}, false, err
	}
	return p.Remembered(id)
}

// Reader supplies the Windows callbacks for Ubuntu's NewReader.
func (f *ReconnectFolder) Reader() Reader { return f }

func (f *ReconnectFolder) readHost(local Reading, quick bool) (Reading, error) {
	p, err := f.connection()
	if err != nil {
		return Reading{}, err
	}
	op := "read"
	if quick {
		op = "quick"
	}
	reply, err := p.call(context.Background(), proxyRequest{Op: op, Guest: local})
	return reply.Reading, err
}

func (f *ReconnectFolder) Read() (Reading, error) {
	p, err := f.connection()
	if err != nil {
		return Reading{}, err
	}
	return p.Read()
}

func (f *ReconnectFolder) Quick() (Reading, error) {
	p, err := f.connection()
	if err != nil {
		return Reading{}, err
	}
	return p.Quick()
}

func copyReconnectRow(row Row) Row {
	row.Expected = maps.Clone(row.Expected)
	row.Held = maps.Clone(row.Held)
	row.Passes = slices.Clone(row.Passes)
	if row.Group != nil {
		group := *row.Group
		row.Group = &group
	}
	row.Partner = nil // set by the connection that writes the row
	return row
}
