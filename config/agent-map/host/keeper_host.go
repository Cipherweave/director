package main

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"sync"
	"time"

	"director/host/keeper"
)

type hostClock struct{}

func (hostClock) Now() time.Time { t, _ := keeper.ReadingTime(); return t }
func (hostClock) Wait(ctx context.Context, d time.Duration) error {
	timer := time.NewTimer(d)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-timer.C:
		return nil
	}
}

type hostResources struct {
	folder keeper.Folder
	reader keeper.Reader
	side   keeper.Side
	root   string
	close  func()
}

var openHostResources = nativeHostResources

func nativeHostResources() (hostResources, error) {
	cache, err := os.UserCacheDir()
	if err != nil {
		return hostResources{}, err
	}
	root := filepath.Join(cache, "director-keepers")
	side := keeper.Unix
	if runtime.GOOS == "windows" {
		side = keeper.Windows
	}
	if keeperWSL() {
		exe := os.Getenv("DIRECTOR_WINDOWS")
		if exe == "" {
			self, _ := os.Executable()
			exe = filepath.Join(filepath.Dir(self), "..", "director.exe")
		}
		folder := keeper.OpenReconnectFolder(exe, "@cache", root)
		return hostResources{keeper.WithLegacy(folder, keeper.Ubuntu), keeper.NewReader(folder.Reader()), keeper.Ubuntu, root, func() { _ = folder.Close() }}, nil
	}
	folder, err := keeper.OpenFolder(root)
	if err != nil {
		return hostResources{}, err
	}
	return hostResources{keeper.WithLegacy(folder, side), keeper.NewReader(nil), side, root, func() {}}, nil
}

func (r hostResources) keeper(folder keeper.Folder) *keeper.Keeper {
	var history keeper.RunHistory
	if r.root != "" {
		history = keeper.NewExpectedStore(filepath.Join(r.root, "expected.json"), nil)
	}
	return keeper.New(keeper.Parts{Folder: folder, Reader: r.reader, Groups: keeper.NewGroups(), Rules: keeper.MemoryRules{}, Clock: hostClock{}, History: history, Recovered: lostEnding})
}

func newHostRequest(r hostResources, kind keeper.Kind, name string) (keeper.Request, error) {
	var id [16]byte
	if _, err := rand.Read(id[:]); err != nil {
		return keeper.Request{}, err
	}
	who, err := keeper.FolderProcess()
	return keeper.Request{ID: hex.EncodeToString(id[:]), Side: r.side, Kind: kind, Name: name, Owner: owner(), Keeper: who}, err
}

type notifyLaunch struct {
	keeper.Launch
	starting func()
	started  func(int, keeper.Group)
	waited   func(int)
}

func (l notifyLaunch) Wait() (int, error) {
	code, err := l.Launch.Wait()
	if l.waited != nil {
		l.waited(code)
	}
	return code, err
}

func (l notifyLaunch) SetKeeperParent(id string) {
	if child, ok := l.Launch.(interface{ SetKeeperParent(string) }); ok {
		child.SetKeeperParent(id)
	}
}
func (l notifyLaunch) Stage(g keeper.Group) (func() error, error) {
	release, err := l.Launch.Stage(g)
	if err != nil {
		return nil, err
	}
	return func() error {
		if l.starting != nil {
			l.starting()
		}
		if err := release(); err != nil {
			return err
		}
		if info, ok := l.Launch.(interface{ PID() int }); ok {
			l.started(info.PID(), g)
		}
		return nil
	}, nil
}

func keeperList(ctx context.Context, out io.Writer) error {
	ctx, cancel := context.WithCancel(ctx)
	r, err := openHostResources()
	if err != nil {
		cancel()
		return err
	}
	defer func() { cancel(); r.close() }()
	enc := json.NewEncoder(out)
	k := r.keeper(r.folder)
	clean := make(chan struct{}, 1)
	for ctx.Err() == nil {
		select {
		case clean <- struct{}{}:
			go func() { defer func() { <-clean }(); _ = k.Clean(ctx) }()
		default:
		}
		rows, _ := r.folder.Rows()
		reading, _ := r.reader.Read()
		sides := []keeper.Side{r.side}
		if r.side == keeper.Windows && keeper.AddGuestReading(r.root, &reading) {
			sides = append(sides, keeper.Ubuntu)
		}
		list := keeper.ListOf(time.Now(), rows, reading, sides...)
		list.Endings = heavyEnded()
		if err := enc.Encode(list); err != nil {
			return err
		}
		if err := (hostClock{}).Wait(ctx, time.Second); err != nil {
			return nil
		}
	}
	return nil
}

func hostProblem(stage string, err error) {
	if err != nil && !errors.Is(err, context.Canceled) {
		if errors.Is(err, keeper.ErrNoWindows) || errors.Is(err, keeper.ErrFolderUnavailable) || errors.Is(err, keeper.ErrFolderLocks) || errors.Is(err, keeper.ErrAdmissionUnavailable) {
			fmt.Fprintln(os.Stderr, stage+": "+keeper.AdmissionProblem(err))
		} else {
			fmt.Fprintln(os.Stderr, stage)
		}
	}
}

func keeperCommand(args []string) *exec.Cmd { return exec.Command(args[0], args[1:]...) }

// A failed first open is the same as any other unavailable admission check.
func startHostResources() hostResources {
	r, err := openHostResources()
	if err == nil {
		return r
	}
	side := keeper.Unix
	if runtime.GOOS == "windows" {
		side = keeper.Windows
	} else if keeperWSL() {
		side = keeper.Ubuntu
	}
	f := &retryHostFolder{err: err, next: time.Now().Add(keeper.AskAgain)}
	return hostResources{folder: f, reader: keeper.ReaderFuncs{All: f.read, Fast: f.quick}, side: side, close: f.close}
}

type retryHostFolder struct {
	mu     sync.Mutex
	r      hostResources
	err    error
	next   time.Time
	closed bool
}

func (f *retryHostFolder) get() (keeper.Folder, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.closed {
		return nil, keeper.ErrFolderUnavailable
	}
	if f.r.folder == nil && !time.Now().Before(f.next) && !errors.Is(f.err, keeper.ErrFolderLocks) {
		f.r, f.err = openHostResources()
		f.next = time.Now().Add(keeper.AskAgain)
	}
	if f.err != nil {
		return nil, errors.Join(keeper.ErrFolderUnavailable, f.err)
	}
	return f.r.folder, nil
}

func (f *retryHostFolder) read() (keeper.Reading, error) {
	if _, err := f.get(); err != nil {
		return keeper.Reading{}, err
	}
	return f.r.reader.Read()
}

func (f *retryHostFolder) quick() (keeper.Reading, error) {
	if _, err := f.get(); err != nil {
		return keeper.Reading{}, err
	}
	return f.r.reader.Quick()
}

func (f *retryHostFolder) close() {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.closed = true
	if f.r.close != nil {
		f.r.close()
	}
}

func (f *retryHostFolder) Hold(row keeper.Row) (keeper.File, error) {
	d, err := f.get()
	if err != nil {
		return nil, err
	}
	return d.Hold(row)
}

func (f *retryHostFolder) Take(id string) (keeper.File, keeper.Row, error) {
	d, err := f.get()
	if err != nil {
		return nil, keeper.Row{}, err
	}
	return d.Take(id)
}

func (f *retryHostFolder) Rows() ([]keeper.Seen, error) {
	d, err := f.get()
	if err != nil {
		return nil, err
	}
	return d.Rows()
}

func (f *retryHostFolder) Lock(ctx context.Context, mine keeper.File, named func(keeper.Row)) (func() error, error) {
	d, err := f.get()
	if err != nil {
		return nil, err
	}
	return d.Lock(ctx, mine, named)
}

func (f *retryHostFolder) Remember(id string, answer keeper.Answer) error {
	d, err := f.get()
	if err != nil {
		return err
	}
	return d.Remember(id, answer)
}

func (f *retryHostFolder) Remembered(id string) (keeper.Answer, bool, error) {
	d, err := f.get()
	if err != nil {
		return keeper.Answer{}, false, err
	}
	return d.Remembered(id)
}

func (f *retryHostFolder) Alone(ctx context.Context) (func(), error) {
	cache, err := os.UserCacheDir()
	if err == nil {
		done, err := keeper.LockAlone(ctx, filepath.Join(cache, "director-keepers"))
		if err == nil || ctx.Err() != nil {
			return done, err
		}
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return nil, err
	}
	return keeper.LockAlone(ctx, filepath.Join(home, ".director"))
}
