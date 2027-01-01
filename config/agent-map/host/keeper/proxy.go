package keeper

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"sync"
	"time"
)

// FolderProxyMode is the argument the host must dispatch before normal command parsing.
const FolderProxyMode = "--keeper-folder-proxy"

const proxyCallLimit = 650 * time.Millisecond

type proxyRequest struct {
	Guest  Reading `json:"guest,omitzero"`
	Op     string
	ID     string
	Row    Row
	Answer Answer
	Reopen bool
}

type proxyReply struct {
	Error   string
	Busy    bool
	Gone    bool
	NoLocks bool
	Rows    []Seen
	Answer  Answer
	Saved   bool
	Process Process
	Holder  Row
	Reading Reading
	Row     Row
}

type proxyCall struct {
	request   proxyRequest
	reply     chan proxyReply
	abandoned <-chan struct{}
}

// ProxyFolder holds the connection to the Windows half. Close releases its handles
// without deleting rows, so a replacement or the next cleaner can recover them.
type ProxyFolder struct {
	calls        chan proxyCall
	stop         chan struct{}
	done         chan struct{}
	once         sync.Once
	mu           sync.Mutex
	err          error
	unresponsive bool
	process      Process
	unconfirmed  Process // read only after done
	localRoot    string
}

// OpenProxyFolder receives the Linux-visible path to the Windows executable and
// a native Windows path for the root. It never tries a local folder on failure.
func OpenProxyFolder(executable, windowsRoot string, localRoot ...string) (*ProxyFolder, error) {
	p, err := openProxyFolder(context.Background(), executable, windowsRoot, localRoot...)
	if err != nil {
		return nil, err
	}
	return p, nil
}

func openProxyFolder(ctx context.Context, executable, windowsRoot string, localRoot ...string) (*ProxyFolder, error) {
	if err := ctx.Err(); err != nil {
		return nil, errors.Join(ErrNoWindows, err)
	}
	cmd := exec.Command(executable, FolderProxyMode, windowsRoot)
	cmd.Stderr = os.Stderr
	in, err := cmd.StdinPipe()
	if err != nil {
		return nil, errors.Join(ErrNoWindows, err)
	}
	out, err := cmd.StdoutPipe()
	if err != nil {
		return nil, errors.Join(ErrNoWindows, err, in.Close())
	}
	if err := groupStartKeeperChild(cmd); err != nil {
		return nil, errors.Join(ErrNoWindows, err, in.Close(), out.Close())
	}
	p := &ProxyFolder{calls: make(chan proxyCall), stop: make(chan struct{}), done: make(chan struct{})}
	go p.serve(cmd, in, out)
	// Startup negotiates process identity and opens the folder. It has
	// no memory sample to expire and can use the transport's own bound.
	reply, err := p.callWithin(ctx, proxyRequest{Op: "beat"}, HolderEnded)
	if err != nil {
		return p, errors.Join(err, p.Close())
	}
	if reply.Process.PID <= 1 || reply.Process.Birth == "" {
		return p, errors.Join(ErrNoWindows, errors.New("Windows half did not supply its process identity"), p.Close())
	}
	p.process = reply.Process
	ready, err := p.callWithin(ctx, proxyRequest{Op: "ready"}, HolderEnded)
	if err != nil && ready.Error != "unknown Windows keeper operation" {
		return p, errors.Join(ErrNoWindows, err, p.Close())
	}
	if len(localRoot) != 0 {
		p.localRoot = localRoot[0]
	}
	return p, nil
}

func (p *ProxyFolder) serve(cmd *exec.Cmd, in io.WriteCloser, out io.ReadCloser) {
	defer close(p.done)
	// Each answer shows that the other half lives: it is asked only after a silence.
	beats := time.NewTicker(BrakeApart)
	defer beats.Stop()
	encoder, decoder := json.NewEncoder(in), json.NewDecoder(out)
	var failure error
	var peer Process
	defer func() {
		endPeer := func() {
			if peer.PID > 1 && peer.Birth != "" {
				if err := confirmProxyExit(cmd.Path, peer); err != nil {
					p.unconfirmed = peer
					failure = errors.Join(failure, err)
				}
			}
			if err := cmd.Process.Kill(); !errors.Is(err, os.ErrProcessDone) {
				failure = errors.Join(failure, err)
			}
		}
		if failure != nil {
			endPeer()
		}
		if err := in.Close(); err != nil && !errors.Is(err, os.ErrClosed) {
			failure = errors.Join(failure, err)
		}
		waited := make(chan error, 1)
		go func() { waited <- cmd.Wait() }()
		var waitErr error
		select {
		case waitErr = <-waited:
		case <-time.After(StaleAfter):
			endPeer()
			waitErr = <-waited
		}
		p.mu.Lock()
		p.err = errors.Join(failure, waitErr)
		p.mu.Unlock()
	}()
	var repair proxyRequest
	for {
		var call proxyCall
		if repair.Op != "" {
			call.request, repair = repair, proxyRequest{}
		} else {
			select {
			case <-p.stop:
				return
			case <-beats.C:
				call.request.Op = "beat"
			case call = <-p.calls:
			}
		}
		type transfer struct {
			reply proxyReply
			err   error
		}
		result := make(chan transfer, 1)
		ioDone := make(chan struct{})
		go func() {
			defer close(ioDone)
			var reply proxyReply
			err := encoder.Encode(call.request)
			if err == nil {
				err = decoder.Decode(&reply)
			}
			result <- transfer{reply, err}
		}()
		timer := time.NewTimer(750 * time.Millisecond)
		var response transfer
		select {
		case response = <-result:
			timer.Stop()
		case <-timer.C:
			p.mu.Lock()
			p.unresponsive = true
			p.mu.Unlock()
			remaining := time.NewTimer(HolderEnded - 750*time.Millisecond)
			select {
			case response = <-result:
				remaining.Stop()
				p.mu.Lock()
				p.unresponsive = false
				p.mu.Unlock()
			case <-remaining.C:
				failure = errors.Join(errors.New("Windows half unresponsive"), in.Close(), out.Close())
				<-ioDone
				return
			}
		}
		<-ioDone
		if response.err != nil {
			failure = fmt.Errorf("Windows keeper pipe: %w", response.err)
			return
		}
		beats.Reset(BrakeApart)
		if response.reply.Process.PID != 0 {
			peer = response.reply.Process
		}
		if call.reply != nil {
			select {
			case call.reply <- response.reply:
			case <-call.abandoned:
				if !response.reply.Busy && !response.reply.Gone && response.reply.Error == "" {
					switch call.request.Op {
					case "lock":
						repair.Op = "unlock"
					case "hold":
						repair = proxyRequest{Op: "close", ID: call.request.Row.ID}
						if call.request.Reopen {
							repair.Op = "release"
						}
					case "take":
						repair = proxyRequest{Op: "release", ID: call.request.ID}
					}
				}
			}
		}
	}
}

func confirmProxyExit(executable string, peer Process) error {
	ctx, cancel := context.WithTimeout(context.Background(), StaleAfter+time.Second)
	defer cancel()
	end := exec.CommandContext(ctx, executable, FolderProxyMode, "end", strconv.Itoa(peer.PID), peer.Birth)
	end.Stderr = os.Stderr
	if err := groupRunKeeperChild(end); err != nil {
		return fmt.Errorf("confirm Windows half exit: %w", err)
	}
	return nil
}

func (p *ProxyFolder) call(ctx context.Context, req proxyRequest) (proxyReply, error) {
	return p.callWithin(ctx, req, proxyCallLimit)
}

func (p *ProxyFolder) callWithin(ctx context.Context, req proxyRequest, limit time.Duration) (proxyReply, error) {
	if err := ctx.Err(); err != nil {
		return proxyReply{}, err
	}
	timer := time.NewTimer(limit)
	defer timer.Stop()
	abandoned := make(chan struct{})
	defer close(abandoned)
	call := proxyCall{request: req, reply: make(chan proxyReply), abandoned: abandoned}
	select {
	case p.calls <- call:
	case <-p.stop:
		return proxyReply{}, ErrNoWindows
	case <-timer.C:
		return proxyReply{}, ErrNoWindows
	case <-p.done:
		return proxyReply{}, errors.Join(ErrNoWindows, p.Err())
	case <-ctx.Done():
		return proxyReply{}, ctx.Err()
	}
	select {
	case reply := <-call.reply:
		if reply.Busy {
			return reply, ErrHeld
		}
		if reply.Gone {
			return reply, ErrGone
		}
		if reply.NoLocks {
			return reply, ErrFolderLocks
		}
		if reply.Error != "" {
			return reply, errors.New(reply.Error)
		}
		return reply, nil
	case <-p.stop:
		return proxyReply{}, ErrNoWindows
	case <-timer.C:
		return proxyReply{}, ErrNoWindows
	case <-ctx.Done():
		return proxyReply{}, ctx.Err()
	case <-p.done:
		return proxyReply{}, errors.Join(ErrNoWindows, p.Err())
	}
}

// Unresponsive reports that the Windows half missed its heartbeat deadline.
func (p *ProxyFolder) Unresponsive() bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.unresponsive
}

// Err returns the terminal connection error.
func (p *ProxyFolder) Err() error {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.err
}

func (p *ProxyFolder) Close() error {
	p.once.Do(func() { close(p.stop) })
	<-p.done
	return p.Err()
}

type proxyFile struct {
	folder *ProxyFolder
	id     string
}

func (p *ProxyFolder) Hold(row Row) (File, error) { return p.hold(row, false) }

// Reopen takes over the same row after the previous proxy has exited.
func (p *ProxyFolder) Reopen(row Row) (File, error) { return p.hold(row, true) }

func (p *ProxyFolder) hold(row Row, reopen bool) (File, error) {
	row.Partner = &p.process
	_, err := p.call(context.Background(), proxyRequest{Op: "hold", Row: row, Reopen: reopen})
	if err != nil {
		return nil, err
	}
	return &proxyFile{folder: p, id: row.ID}, nil
}

func (f *proxyFile) Write(row Row) error {
	row.Partner = &f.folder.process
	_, err := f.folder.call(context.Background(), proxyRequest{Op: "write", ID: f.id, Row: row})
	return err
}

func (f *proxyFile) Close() error {
	_, err := f.folder.call(context.Background(), proxyRequest{Op: "close", ID: f.id})
	return err
}

func (p *ProxyFolder) Rows() ([]Seen, error) {
	reply, err := p.call(context.Background(), proxyRequest{Op: "rows"})
	if err != nil {
		return nil, err
	}
	for i := range reply.Rows {
		row := &reply.Rows[i]
		if row.Row.Side == Ubuntu && !row.Alive && !row.Unsure {
			alive, err := proxyKeeperAlive(row.Row.Keeper)
			if err != nil {
				row.Unsure = true
				continue
			}
			row.Alive = alive
		}
	}
	return reply.Rows, nil
}

func (p *ProxyFolder) Take(id string) (File, Row, error) {
	reply, err := p.call(context.Background(), proxyRequest{Op: "take", ID: id})
	if err != nil {
		return nil, Row{}, err
	}
	file := &proxyFile{folder: p, id: id}
	if reply.Row.Side == Ubuntu {
		alive, err := proxyKeeperAlive(reply.Row.Keeper)
		if alive || err != nil {
			return nil, Row{}, errors.Join(ErrHeld, err, file.Release())
		}
	}
	return file, reply.Row, nil
}

func (f *proxyFile) Release() error {
	_, err := f.folder.call(context.Background(), proxyRequest{Op: "release", ID: f.id})
	return err
}

func (p *ProxyFolder) Alone(ctx context.Context) (func(), error) {
	return LockAlone(ctx, p.localRoot)
}

func (p *ProxyFolder) Remember(id string, a Answer) error {
	_, err := p.call(context.Background(), proxyRequest{Op: "remember", ID: id, Answer: a})
	return err
}

func (p *ProxyFolder) Remembered(id string) (Answer, bool, error) {
	reply, err := p.call(context.Background(), proxyRequest{Op: "remembered", ID: id})
	return reply.Answer, reply.Saved, err
}

func (p *ProxyFolder) Lock(ctx context.Context, mine File, named func(Row)) (func() error, error) {
	var id string
	if mine != nil {
		file, ok := mine.(*proxyFile)
		if !ok || file.folder != p {
			return nil, errors.New("admission lock row belongs to another Windows connection")
		}
		id = file.id
	}
	watch := holderWatch{namedAfter: HolderNamed, endAfter: HolderEnded}
	ticker := time.NewTicker(25 * time.Millisecond)
	defer ticker.Stop()
	for {
		_, err := p.call(ctx, proxyRequest{Op: "lock", ID: id})
		if err == nil {
			var once sync.Once
			var unlockErr error
			unlock := func() error {
				once.Do(func() {
					if _, err := p.call(context.Background(), proxyRequest{Op: "unlock"}); err != nil {
						unlockErr = fmt.Errorf("release Windows keeper admission lock: %w", err)
					}
				})
				return unlockErr
			}
			if err := ctx.Err(); err != nil {
				return nil, errors.Join(err, unlock())
			}
			return unlock, nil
		}
		if !errors.Is(err, folderBusy) {
			return nil, err
		}
		watch.poll(time.Now(), named, func() (Row, time.Time, error) {
			reply, err := p.call(ctx, proxyRequest{Op: "holder"})
			return reply.Holder, time.Now(), err
		}, func(row Row) error {
			_, err := p.call(ctx, proxyRequest{Op: "end-holder", Row: row})
			return err
		})
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-ticker.C:
		}
	}
}

// Reader supplies the host callbacks for NewReader on Ubuntu.
func (p *ProxyFolder) Reader() ReaderFuncs {
	return ReaderFuncs{All: p.Read, Fast: p.Quick}
}

// Read asks the Windows half for both host limits and WSL usage.
func (p *ProxyFolder) Read() (Reading, error) {
	reply, err := p.call(context.Background(), proxyRequest{Op: "read"})
	if err != nil {
		return Reading{}, errors.Join(ErrNoWindows, err)
	}
	return reply.Reading, nil
}

// Quick asks the Windows half for the two host limits without walking processes.
func (p *ProxyFolder) Quick() (Reading, error) {
	reply, err := p.call(context.Background(), proxyRequest{Op: "quick"})
	if err != nil {
		return Reading{}, errors.Join(ErrNoWindows, err)
	}
	return reply.Reading, nil
}

// RunFolderProxyMode dispatches the arguments following FolderProxyMode.
func RunFolderProxyMode(args []string, in io.Reader, out io.Writer) error {
	if len(args) == 1 {
		return RunFolderProxy(args[0], in, out)
	}
	if len(args) == 3 && args[0] == "end" {
		pid, err := strconv.Atoi(args[1])
		if err != nil || pid <= 1 || args[2] == "" {
			return errors.New("invalid Windows half identity")
		}
		return endProxyProcess(Process{PID: pid, Birth: args[2]})
	}
	return errors.New("invalid keeper proxy arguments")
}

// RunFolderProxy serves the hidden host mode. On EOF it releases all handles
// while saving the rows for recovery.
func RunFolderProxy(root string, in io.Reader, out io.Writer) (err error) {
	liveHost := root == "@cache"
	if liveHost {
		cache, err := os.UserCacheDir()
		if err != nil {
			return err
		}
		root = filepath.Join(cache, "director-keepers")
	}

	var d *nativeFolder
	var reader Reader
	var readerErr error
	process, err := FolderProcess()
	if err != nil {
		return err
	}
	files := make(map[string]*nativeFile)
	var unlock func() error
	defer func() {
		if unlock != nil {
			err = errors.Join(err, unlock())
		}
		for _, file := range files {
			file.stop()
			err = errors.Join(err, file.release())
		}
	}()
	decoder, encoder := json.NewDecoder(in), json.NewEncoder(out)
	for {
		var req proxyRequest
		if err := decoder.Decode(&req); err != nil {
			if errors.Is(err, io.EOF) {
				return nil
			}
			return fmt.Errorf("read Windows keeper request: %w", err)
		}
		var reply proxyReply
		var opErr error
		if req.Op != "beat" && d == nil {
			d, opErr = openNativeFolder(root)
			if errors.Is(opErr, ErrFolderLocks) {
				return encoder.Encode(proxyReply{Error: ErrFolderLocks.Error(), NoLocks: true})
			}
			if opErr != nil {
				// The first heartbeat has already supplied our identity,
				// so the caller can still end a stalled initialization.
				return opErr
			}
			reader, readerErr = folderWindowsReader()
		}
		switch req.Op {
		case "ready":
		case "windows-group-gone":
			reply.Saved, opErr = windowsGroupGone(req.Row)
		case "beat":
			reply.Process = process
		case "read", "quick":
			if liveHost {
				d.saveGuestReading(req.Guest)
			}
			if readerErr != nil {
				opErr = readerErr
				break
			}
			if req.Op == "quick" {
				var limits Reading
				limits, opErr = reader.Quick()
				reply.Reading = Reading{Free: limits.Free, Total: limits.Total}
			} else {
				reply.Reading, opErr = reader.Read()
			}
		case "hold":
			var held File
			if req.Reopen {
				held, opErr = d.hold(req.Row, true)
			} else {
				held, opErr = d.Hold(req.Row)
			}
			if opErr == nil {
				files[req.Row.ID] = held.(*nativeFile)
			}
		case "write":
			if file := files[req.ID]; file != nil {
				opErr = file.Write(req.Row)
			} else {
				opErr = errors.New("Windows half does not hold that row")
			}
		case "close":
			if file := files[req.ID]; file != nil {
				opErr = file.Close()
				delete(files, req.ID)
			}
		case "release":
			if file := files[req.ID]; file != nil {
				opErr = file.Release()
				delete(files, req.ID)
			}
		case "take":
			var file File
			file, reply.Row, opErr = d.take(req.ID, true)
			if opErr == nil {
				files[req.ID] = file.(*nativeFile)
			}
		case "rows":
			reply.Rows, opErr = d.rowsWith(d.readRow)
			if opErr == nil && liveHost {
				f := WithLegacy(d, Windows).(legacyFolder)
				var old []Seen
				old, opErr = f.active()
				reply.Rows = append(reply.Rows, old...)
			}
		case "remember":
			opErr = d.Remember(req.ID, req.Answer)
		case "remembered":
			reply.Answer, reply.Saved, opErr = d.Remembered(req.ID)
		case "lock":
			if unlock != nil {
				opErr = folderBusy
				break
			}
			ctx, cancel := context.WithTimeout(context.Background(), 20*time.Millisecond)
			var mine File
			if req.ID != "" {
				file := files[req.ID]
				if file == nil {
					cancel()
					opErr = errors.New("Windows half does not hold the admission row")
					break
				}
				mine = file
			}
			var admission Folder = d
			if liveHost {
				admission = WithLegacy(d, Windows)
			}
			unlock, opErr = admission.Lock(ctx, mine, nil)
			cancel()
			if errors.Is(opErr, context.DeadlineExceeded) {
				opErr = folderBusy
			}
		case "holder", "end-holder":
			gate, err := folderOpenGate(d.path)
			if err != nil {
				opErr = err
				break
			}
			if req.Op == "holder" {
				reply.Holder, opErr = d.gateHolder(gate)
			} else {
				ctx, cancel := context.WithTimeout(context.Background(), StaleAfter)
				opErr = d.endGateHolder(ctx, gate, req.Row)
				cancel()
			}
			opErr = errors.Join(opErr, gate.close())
		case "unlock":
			if unlock != nil {
				opErr = unlock()
				unlock = nil
			}
		default:
			opErr = errors.New("unknown Windows keeper operation")
		}
		if opErr != nil {
			reply.Error = opErr.Error()
			reply.Busy = errors.Is(opErr, folderBusy)
			reply.Gone = errors.Is(opErr, ErrGone)
		}
		if err := encoder.Encode(reply); err != nil {
			return fmt.Errorf("write Windows keeper reply: %w", err)
		}
	}
}
