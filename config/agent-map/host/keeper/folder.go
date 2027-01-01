package keeper

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"sync"
	"time"
)

const folderRecordLimit = 64 << 10

type nativeFolder struct {
	path       string
	info       fs.FileInfo
	wslMu      sync.Mutex
	wslAbsent  time.Time
	wslPresent func() (bool, error)
}

type nativeFile struct {
	mu         sync.Mutex
	shutdown   sync.Once
	folder     *nativeFolder
	file       *os.File
	row        Row
	recovering bool
	stopRepair chan struct{}
	repairDone chan struct{}
}

var folderBusy = ErrHeld

// OpenFolder opens the native folder for this boot beneath root. WSL callers use OpenReconnectFolder.
func OpenFolder(root string) (Folder, error) {
	return openNativeFolder(root)
}

func openNativeFolder(root string) (*nativeFolder, error) {
	if root == "" {
		return nil, errors.New("keeper folder root is empty")
	}
	boot, err := folderBoot()
	if err != nil {
		return nil, fmt.Errorf("read keeper boot identity: %w", err)
	}
	if err := folderID(boot); err != nil {
		return nil, err
	}
	root, err = filepath.Abs(root)
	if err != nil {
		return nil, fmt.Errorf("resolve keeper folder: %w", err)
	}
	path := filepath.Join(root, "keeper-boot-"+boot)
	if err := os.MkdirAll(path, 0700); err != nil {
		return nil, fmt.Errorf("create keeper folder: %w", err)
	}
	info, err := os.Lstat(path)
	if err != nil {
		return nil, fmt.Errorf("inspect keeper folder: %w", err)
	}
	if !info.IsDir() {
		return nil, errors.New("keeper folder is not a directory")
	}
	if runtime.GOOS == "windows" {
		if err := probeFolderLocks(path); err != nil {
			return nil, err
		}
	}
	d := &nativeFolder{path: path, info: info, wslPresent: folderWSLPresent}
	if err := os.MkdirAll(d.answerDir(), 0700); err != nil {
		return nil, fmt.Errorf("create keeper answers folder: %w", err)
	}
	if err := errors.Join(d.cleanAnswers(), d.cleanOld(root)); err != nil {
		fmt.Fprintln(os.Stderr, "tidy keeper files:", strings.ReplaceAll(err.Error(), "\n", "; "))
	}
	return d, nil
}

// Probe a private file before any request can leave a row on this drive.
func probeFolderLocks(path string) error {
	f, err := os.CreateTemp(path, ".lock-probe-")
	if err != nil {
		return err
	}
	lockErr := folderTryRow(f, true)
	cleanupErr := errors.Join(f.Close(), os.Remove(f.Name()))
	if lockErr != nil {
		return errors.Join(unsupportedFolderLock(lockErr), cleanupErr)
	}
	return cleanupErr
}

func folderID(id string) error {
	if id == "" || len(id) > 128 {
		return errors.New("invalid keeper ID length")
	}
	for _, c := range id {
		if !(c >= 'a' && c <= 'z' || c >= '0' && c <= '9' || c == '-' || c == '_') {
			return fmt.Errorf("invalid character in keeper ID %q", id)
		}
	}
	return nil
}

func (d *nativeFolder) check() error {
	info, err := os.Lstat(d.path)
	if err != nil {
		return fmt.Errorf("inspect keeper folder: %w", err)
	}
	if !os.SameFile(d.info, info) {
		return errors.New("keeper folder was replaced")
	}
	return nil
}

func (d *nativeFolder) rowPath(id string) string {
	return filepath.Join(d.path, "row-"+id+".json")
}

func folderEncode(v any) ([]byte, error) {
	body, err := json.Marshal(v)
	if err != nil {
		return nil, err
	}
	if len(body)+1 > folderRecordLimit {
		return nil, errors.New("keeper record exceeds size limit")
	}
	return append(body, '\n'), nil
}

func folderDecode(f io.Reader, v any) error {
	body, err := io.ReadAll(io.LimitReader(f, folderRecordLimit+1))
	if err != nil {
		return err
	}
	if len(body) > folderRecordLimit || !bytes.HasSuffix(body, []byte{'\n'}) {
		return errors.New("incomplete or oversized keeper record")
	}
	decoder := json.NewDecoder(bytes.NewReader(body))
	if err := decoder.Decode(v); err != nil {
		return err
	}
	if err := decoder.Decode(new(any)); err != io.EOF {
		return errors.New("trailing data in keeper record")
	}
	return nil
}

func folderCheckRow(row Row) error {
	if err := folderID(row.ID); err != nil {
		return err
	}
	if row.State == Recovering && row.Version >= 1 && !row.RecoveryAt.IsZero() &&
		row.Keeper == (Process{}) && row.Loose && (row.Side == Unix || row.Side == Windows) {
		return nil // a torn row whose side and keeper could not be recovered
	}
	if row.Version < 1 || row.Keeper.PID <= 0 || row.Keeper.Birth == "" {
		return errors.New("keeper row lacks a version or process identity")
	}
	switch row.Side {
	case Windows, Ubuntu, Unix:
	default:
		return errors.New("keeper row has an unknown side")
	}
	switch row.Kind {
	case Build, Agent:
	default:
		return errors.New("keeper row has an unknown kind")
	}
	switch row.State {
	case Waiting, Starting, Running, Stopping, Recovering:
	default:
		return errors.New("keeper row has an unknown state")
	}
	return nil
}

func (d *nativeFolder) Hold(row Row) (File, error) {
	asked, err := ReadingTime()
	if err != nil {
		return nil, err
	}
	row.Asked = asked
	return d.hold(row, false)
}

func (d *nativeFolder) hold(row Row, reopen bool) (File, error) {
	if err := folderCheckRow(row); err != nil {
		return nil, err
	}
	if err := d.check(); err != nil {
		return nil, err
	}
	path := d.rowPath(row.ID)
	f, err := folderClaimRow(path, !reopen)
	if errors.Is(err, fs.ErrExist) {
		return nil, ErrHeld
	}
	if reopen && errors.Is(err, fs.ErrNotExist) {
		return nil, ErrGone
	}
	if err != nil {
		return nil, fmt.Errorf("open keeper row %s: %w", row.ID, err)
	}
	h := &nativeFile{folder: d, file: f, row: row}
	if reopen {
		h.row.Asked = time.Time{}
		h.row.Lock, h.row.LockAt = "", time.Time{}
		var saved Row
		if err := folderDecode(f, &saved); err == nil && folderCheckRow(saved) == nil {
			if saved.ID != row.ID || saved.Side != Ubuntu || saved.Keeper != row.Keeper {
				return nil, errors.Join(errors.New("keeper row belongs to another keeper"), f.Close())
			}
			h.row.Asked = saved.Asked
		}
		if h.row.Asked.IsZero() {
			asked, err := ReadingTime()
			if err != nil {
				return nil, errors.Join(err, f.Close())
			}
			h.row.Asked = asked
		}
	}
	if row.Side == Ubuntu {
		if err := d.guardUbuntu(row); err != nil {
			if !reopen {
				return nil, errors.Join(err, folderRemoveHeld(path, f, f.Close))
			}
			return nil, errors.Join(err, f.Close())
		}
	}
	if err := h.Write(row); err != nil {
		return nil, errors.Join(err, f.Close())
	}
	h.stopRepair = make(chan struct{})
	h.repairDone = make(chan struct{})
	go h.repair()
	return h, nil
}

func (f *nativeFile) Write(row Row) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	wrote, err := ReadingTime()
	if err != nil {
		return err
	}
	row.Asked, row.Wrote = f.row.Asked, wrote
	row.Lock, row.LockAt = f.row.Lock, f.row.LockAt
	return f.write(row)
}

func (f *nativeFile) write(row Row) error {
	if err := folderCheckRow(row); err != nil {
		return err
	}
	if f.file == nil || row.ID != f.row.ID || row.Keeper != f.row.Keeper {
		return errors.New("cannot write another keeper's row")
	}
	if err := f.folder.check(); err != nil {
		return err
	}
	if err := folderSameRow(f.file, f.folder.rowPath(row.ID)); err != nil {
		return err
	}
	body, err := folderEncode(row)
	if err != nil {
		return fmt.Errorf("encode keeper row %s: %w", row.ID, err)
	}
	// Remove the old terminator before writing. Readers reject interrupted records.
	if err := f.file.Truncate(0); err != nil {
		return fmt.Errorf("truncate keeper row %s: %w", row.ID, err)
	}
	if _, err := f.file.WriteAt(body, 0); err != nil {
		return fmt.Errorf("write keeper row %s: %w", row.ID, err)
	}
	f.row = row
	return nil
}

func folderSameRow(f *os.File, path string) error {
	open, err := f.Stat()
	if err != nil {
		return fmt.Errorf("inspect open keeper row: %w", err)
	}
	current, err := os.Lstat(path)
	if err != nil {
		return fmt.Errorf("inspect keeper row path: %w", err)
	}
	if !os.SameFile(open, current) {
		return errors.New("keeper row was replaced")
	}
	return nil
}

func (f *nativeFile) stop() {
	if f.stopRepair == nil {
		return
	}
	f.shutdown.Do(func() {
		close(f.stopRepair)
		<-f.repairDone
	})
}

func (f *nativeFile) repair() {
	defer close(f.repairDone)
	ticker := time.NewTicker(WriteEvery)
	defer ticker.Stop()
	var reported bool
	for {
		select {
		case <-f.stopRepair:
			return
		case <-ticker.C:
		}
		f.mu.Lock()
		var current Row
		reader := io.NewSectionReader(f.file, 0, folderRecordLimit+1)
		err := folderDecode(reader, &current)
		if err == nil {
			actual, actualErr := folderEncode(current)
			expected, expectedErr := folderEncode(f.row)
			err = errors.Join(actualErr, expectedErr)
			if err == nil && !bytes.Equal(actual, expected) {
				err = errors.New("keeper record changed")
			}
		}
		if err != nil {
			err = f.write(f.row)
			if err != nil && !reported {
				fmt.Fprintln(os.Stderr, "repair keeper row:", err)
			}
		}
		reported = err != nil
		f.mu.Unlock()
	}
}

func (f *nativeFile) Close() error {
	f.stop()
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.file == nil {
		return nil
	}
	path := f.folder.rowPath(f.row.ID)
	if err := folderSameRow(f.file, path); err != nil {
		return errors.Join(err, f.release())
	}
	if err := folderRemoveHeld(path, f.file, f.release); err != nil {
		return err
	}
	if f.row.Side == Ubuntu {
		if err := os.Remove(f.folder.ubuntuOwnerPath(f.row.ID)); !errors.Is(err, fs.ErrNotExist) {
			return err
		}
	}
	return nil
}

// release is also used by the proxy after a lost connection. The row must survive.
func (f *nativeFile) release() error {
	err := f.file.Close()
	f.file = nil
	return err
}

func (d *nativeFolder) Rows() ([]Seen, error) {
	rows, err := d.rowsWith(d.readRow)
	if runtime.GOOS == "windows" {
		for i := range rows {
			if rows[i].Row.Side == Ubuntu && !rows[i].Alive {
				// A Windows scan cannot verify the Ubuntu keeper's identity.
				// Take still checks for WSL absence before claiming the row.
				rows[i].Unsure = true
			}
		}
	}
	return rows, err
}

func (d *nativeFolder) rowsWith(read func(string) (Seen, error)) ([]Seen, error) {
	if err := d.check(); err != nil {
		return nil, err
	}
	entries, err := os.ReadDir(d.path)
	if err != nil {
		return nil, fmt.Errorf("list keeper rows: %w", err)
	}
	rows := make([]Seen, 0, len(entries))
	for _, entry := range entries {
		id, ok := strings.CutPrefix(entry.Name(), "row-")
		if !ok || !strings.HasSuffix(id, ".json") {
			continue
		}
		id = strings.TrimSuffix(id, ".json")
		seen := Seen{Row: Row{ID: id}, Unsure: true}
		if folderID(id) == nil && entry.Type().IsRegular() {
			row, err := read(id)
			if errors.Is(err, ErrGone) {
				continue
			}
			if err == nil {
				seen = row
			}
		}
		rows = append(rows, seen)
	}
	return rows, d.check()
}

func (d *nativeFolder) readRow(id string) (seen Seen, err error) {
	seen = Seen{Row: Row{ID: id}, Unsure: true}
	f, openErr := folderOpenRow(d.rowPath(id), false, false)
	if errors.Is(openErr, fs.ErrNotExist) {
		return seen, ErrGone
	}
	if openErr != nil {
		return seen, nil
	}
	defer func() { err = errors.Join(err, f.Close()) }()
	var record Row
	decodeErr := folderDecode(f, &record)
	switch lockErr := folderTryRow(f, false); {
	case lockErr == nil:
		if err := folderUnlockRow(f); err != nil {
			return seen, err
		}
	case errors.Is(lockErr, folderBusy):
		seen.Alive = true
	default:
		return seen, nil
	}
	sameErr := folderSameRow(f, d.rowPath(id))
	if errors.Is(sameErr, fs.ErrNotExist) {
		return seen, ErrGone
	}
	if decodeErr == nil && record.ID == id && sameErr == nil {
		if !record.Wrote.IsZero() {
			now, err := ReadingTime()
			if err != nil {
				return seen, err
			}
			seen.Quiet = max(0, now.Sub(record.Wrote))
		}
		if folderCheckRow(record) == nil {
			seen.Row, seen.Unsure = record, false
		} else if record.State == Recovering {
			seen.Row.State = Recovering
		}
	}
	return seen, nil
}

func (d *nativeFolder) Take(id string) (File, Row, error) {
	return d.take(id, false)
}

func (d *nativeFolder) take(id string, fromProxy bool) (File, Row, error) {
	if err := folderID(id); err != nil {
		return nil, Row{}, err
	}
	if err := d.check(); err != nil {
		return nil, Row{}, err
	}
	path := d.rowPath(id)
	f, err := folderClaimRow(path, false)
	if errors.Is(err, fs.ErrNotExist) {
		return nil, Row{}, ErrGone
	}
	if err != nil {
		return nil, Row{}, fmt.Errorf("open keeper row to take: %w", err)
	}
	if err := folderSameRow(f, path); err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return nil, Row{}, errors.Join(ErrGone, f.Close())
		}
		return nil, Row{}, errors.Join(err, f.Close())
	}
	var record Row
	if folderDecode(f, &record) != nil || record.ID != id || folderCheckRow(record) != nil {
		record = Row{ID: id, Side: Unix}
		if runtime.GOOS == "windows" {
			record.Side = Windows
		}
		owner, err := d.ubuntuOwner(id)
		switch {
		case err == nil:
			record.Side, record.Keeper = Ubuntu, owner
		case !errors.Is(err, fs.ErrNotExist):
			return nil, Row{}, errors.Join(ErrHeld, err, f.Close())
		}
	}
	if record.Side == Ubuntu && !fromProxy && !d.wslGone() {
		return nil, Row{}, errors.Join(ErrHeld, f.Close())
	}
	return &nativeFile{folder: d, file: f, row: record, recovering: true}, record, nil
}

func (f *nativeFile) Release() error {
	f.stop()
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.file == nil {
		return nil
	}
	return f.release()
}

func (d *nativeFolder) Alone(ctx context.Context) (func(), error) {
	return LockAlone(ctx, filepath.Dir(d.path))
}

// LockAlone takes the side-local fallback lock beneath a caller-provided root.
func LockAlone(ctx context.Context, root string) (func(), error) {
	if root == "" {
		return nil, errors.New("unchecked starts require a local lock root")
	}
	path, err := filepath.Abs(filepath.Join(root, "keeper-unchecked"))
	if err != nil {
		return nil, err
	}
	if err := os.MkdirAll(path, 0700); err != nil {
		return nil, err
	}
	gate, err := folderOpenGate(path)
	if err != nil {
		return nil, err
	}
	tick := time.NewTicker(25 * time.Millisecond)
	defer tick.Stop()
	for {
		if err := ctx.Err(); err != nil {
			return nil, errors.Join(err, gate.close())
		}
		taken, err := gate.try()
		if err != nil {
			return nil, errors.Join(err, gate.close())
		}
		if taken {
			if err := gate.check(path); err != nil {
				return nil, errors.Join(err, gate.close())
			}
			var once sync.Once
			release := func() {
				once.Do(func() {
					if err := gate.close(); err != nil {
						fmt.Fprintln(os.Stderr, "release unchecked keeper lock:", err)
					}
				})
			}
			stop := context.AfterFunc(ctx, release)
			if err := ctx.Err(); err != nil {
				stop()
				release()
				return nil, err
			}
			return func() {
				stop()
				release()
			}, nil
		}
		select {
		case <-ctx.Done():
		case <-tick.C:
		}
	}
}

func (d *nativeFolder) Remember(id string, answer Answer) (err error) {
	if err := folderID(id); err != nil {
		return err
	}
	if err := d.check(); err != nil {
		return err
	}
	body, err := folderEncode(answer)
	if err != nil {
		return err
	}
	temp, err := os.CreateTemp(d.answerDir(), "pending-answer-")
	if err != nil {
		return fmt.Errorf("create pending keeper answer: %w", err)
	}
	defer func() {
		if removeErr := os.Remove(temp.Name()); !errors.Is(removeErr, fs.ErrNotExist) {
			err = errors.Join(err, removeErr)
		}
	}()
	_, writeErr := temp.Write(body)
	if err := errors.Join(writeErr, temp.Close()); err != nil {
		return fmt.Errorf("write pending keeper answer: %w", err)
	}
	// A hard link publishes a complete record without replacing an earlier answer.
	err = os.Link(temp.Name(), filepath.Join(d.answerDir(), "answer-"+id+".json"))
	if errors.Is(err, fs.ErrExist) {
		_, saved, readErr := d.Remembered(id)
		if readErr != nil {
			return readErr
		}
		if !saved {
			return errors.New("saved keeper answer disappeared")
		}
		return nil
	}
	if err != nil {
		return fmt.Errorf("publish keeper answer: %w", err)
	}
	return d.trimAnswers(false)
}

func (d *nativeFolder) Remembered(id string) (answer Answer, saved bool, err error) {
	if err := folderID(id); err != nil {
		return answer, false, err
	}
	if err := d.check(); err != nil {
		return answer, false, err
	}
	f, err := os.Open(filepath.Join(d.answerDir(), "answer-"+id+".json"))
	if errors.Is(err, fs.ErrNotExist) {
		return answer, false, nil
	}
	if err != nil {
		return answer, false, fmt.Errorf("open saved keeper answer: %w", err)
	}
	if err := errors.Join(folderDecode(f, &answer), f.Close()); err != nil {
		return answer, false, fmt.Errorf("read saved keeper answer: %w", err)
	}
	return answer, true, nil
}

func (d *nativeFolder) Lock(ctx context.Context, mine File, named func(Row)) (func() error, error) {
	if err := d.check(); err != nil {
		return nil, err
	}
	gate, err := folderOpenGate(d.path)
	if err != nil {
		return nil, fmt.Errorf("open keeper admission lock: %w", err)
	}
	var own *nativeFile
	if mine != nil {
		var ok bool
		own, ok = mine.(*nativeFile)
		if !ok || own.folder != d {
			return nil, errors.Join(errors.New("admission lock row belongs to another keeper folder"), gate.close())
		}
		if err := own.markLock("asks"); err != nil {
			return nil, errors.Join(err, gate.close())
		}
	}
	var proof bool
	discard := func() error {
		var err error
		if own != nil {
			if proof {
				err = own.unlockProof()
			}
			err = errors.Join(err, own.markLock(""))
		}
		return errors.Join(err, gate.close())
	}
	watch := holderWatch{namedAfter: HolderNamed, endAfter: HolderEnded}
	ticker := time.NewTicker(25 * time.Millisecond)
	defer ticker.Stop()
	for {
		if err := ctx.Err(); err != nil {
			return nil, errors.Join(err, discard())
		}
		taken, err := gate.try()
		if err != nil {
			return nil, errors.Join(err, discard())
		}
		if taken {
			if err := errors.Join(d.check(), gate.check(d.path)); err != nil {
				return nil, errors.Join(err, discard())
			}
			if own != nil {
				if err := own.markLock("has"); err != nil {
					return nil, errors.Join(err, discard())
				}
				if err := own.lockProof(); err != nil {
					return nil, errors.Join(err, discard())
				}
				proof = true
			}
			var once sync.Once
			var unlockErr error
			return func() error {
				once.Do(func() {
					if err := discard(); err != nil {
						unlockErr = fmt.Errorf("release keeper admission lock: %w", err)
					}
				})
				return unlockErr
			}, nil
		}
		watch.poll(time.Now(), named, func() (Row, time.Time, error) {
			row, err := d.gateHolder(gate)
			return row, time.Now(), err
		}, func(row Row) error {
			return d.endGateHolder(ctx, gate, row)
		})
		select {
		case <-ctx.Done():
		case <-ticker.C:
		}
	}
}

func (d *nativeFolder) cleanOld(root string) (failure error) {
	entries, err := os.ReadDir(root)
	if err != nil {
		return fmt.Errorf("list keeper boot folders: %w", err)
	}
	for _, entry := range entries {
		boot, ok := strings.CutPrefix(entry.Name(), "keeper-boot-")
		if !ok || !entry.IsDir() || folderID(boot) != nil {
			continue
		}
		path := filepath.Join(root, entry.Name())
		if path != d.path {
			if err := cleanOldFolder(path); err != nil {
				failure = errors.Join(failure, fmt.Errorf("clean older keeper boot folder: %w", err))
			}
		}
	}
	return failure
}

func cleanOldFolder(path string) (err error) {
	gate, err := folderOpenGate(path)
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	defer func() { err = errors.Join(err, gate.close()) }()
	taken, err := gate.try()
	if !taken || err != nil {
		return err
	}
	entries, err := os.ReadDir(path)
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	var rows []*os.File
	defer func() {
		for _, row := range rows {
			if row != nil {
				err = errors.Join(err, row.Close())
			}
		}
	}()
	for _, entry := range entries {
		if !strings.HasPrefix(entry.Name(), "row-") {
			continue
		}
		if !entry.Type().IsRegular() {
			return nil
		}
		row, err := folderOpenRow(filepath.Join(path, entry.Name()), true, false)
		if errors.Is(err, fs.ErrNotExist) || errors.Is(err, ErrHeld) {
			return nil
		}
		if err != nil {
			return err
		}
		rows = append(rows, row)
		if err := folderTryRow(row, true); errors.Is(err, folderBusy) {
			return nil
		} else if err != nil {
			return err
		}
	}
	// Claim every row before removing any. The old boot gate stays held while
	// removing the rows and their saved answers.
	for i, row := range rows {
		rows[i] = nil
		if err := folderRemoveHeld(row.Name(), row, row.Close); err != nil {
			return err
		}
	}
	return os.RemoveAll(path)
}

func (f *nativeFile) markLock(state string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	row := f.row
	row.Lock = state
	row.LockAt = time.Time{}
	if state != "" {
		row.LockAt = time.Now()
	}
	return f.write(row)
}

func folderClaimRow(path string, create bool) (*os.File, error) {
	var file *os.File
	var err error
	deadline := time.Now().Add(200 * time.Millisecond)
	for {
		if file == nil {
			file, err = folderOpenRow(path, true, create)
		}
		if file != nil {
			err = unsupportedFolderLock(folderTryRow(file, true))
		}
		if err == nil {
			return file, nil
		}
		if !errors.Is(err, ErrHeld) || !time.Now().Before(deadline) {
			if file != nil {
				if create && errors.Is(err, ErrFolderLocks) {
					err = errors.Join(err, folderRemoveHeld(path, file, file.Close))
				} else {
					err = errors.Join(err, file.Close())
				}
			}
			return nil, err
		}
		time.Sleep(2 * time.Millisecond)
	}
}

func (d *nativeFolder) answerDir() string { return filepath.Join(d.path, "answers") }

func (d *nativeFolder) cleanAnswers() (failure error) {
	return d.trimAnswers(true)
}

func (d *nativeFolder) trimAnswers(cleanPending bool) (failure error) {
	dir := d.answerDir()
	entries, err := os.ReadDir(dir)
	if err != nil {
		return fmt.Errorf("list keeper answers: %w", err)
	}
	const keep = 10000
	if !cleanPending && len(entries) <= keep {
		return nil
	}
	var answers []fs.FileInfo
	now := time.Now()
	for _, entry := range entries {
		final := strings.HasPrefix(entry.Name(), "answer-") && strings.HasSuffix(entry.Name(), ".json")
		if !final && !(cleanPending && strings.HasPrefix(entry.Name(), "pending-answer-")) {
			continue
		}
		info, err := entry.Info()
		if errors.Is(err, fs.ErrNotExist) {
			continue
		}
		if err != nil {
			failure = errors.Join(failure, fmt.Errorf("inspect keeper answer: %w", err))
			continue
		}
		if !info.Mode().IsRegular() {
			continue
		}
		if final {
			answers = append(answers, info)
		} else if now.Sub(info.ModTime()) > time.Hour {
			failure = errors.Join(failure, removeKeeperAnswer(dir, info.Name()))
		}
	}
	if len(answers) > keep {
		sort.Slice(answers, func(i, j int) bool {
			if answers[i].ModTime().Equal(answers[j].ModTime()) {
				return answers[i].Name() < answers[j].Name()
			}
			return answers[i].ModTime().Before(answers[j].ModTime())
		})
		for _, info := range answers[:len(answers)-keep] {
			failure = errors.Join(failure, removeKeeperAnswer(dir, info.Name()))
		}
	}
	return failure
}

func removeKeeperAnswer(dir, name string) error {
	err := os.Remove(filepath.Join(dir, name))
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	return err
}

type holderWatch struct {
	namedAfter, endAfter, interval time.Duration
	last, since                    time.Time
	row                            Row
	named                          bool
	lastError                      string
}

func sameFolderHolder(a, b Row) bool {
	return a.ID != "" && a.ID == b.ID && !a.LockAt.IsZero() && a.LockAt.Equal(b.LockAt)
}

func (w *holderWatch) poll(now time.Time, named func(Row), find func() (Row, time.Time, error), end func(Row) error) {
	interval := w.interval
	if interval == 0 {
		interval = BrakeApart
	}
	if now.Sub(w.last) < interval {
		return
	}
	w.last = now
	row, observed, err := find()
	switch {
	case err != nil || row.ID == "" || row.LockAt.IsZero():
		w.row, w.since, w.named = Row{}, time.Time{}, false
	case !sameFolderHolder(w.row, row):
		w.row, w.since, w.named = row, observed, false
	default:
		if !w.named && observed.Sub(w.since) >= w.namedAfter {
			w.named = true
			if named != nil {
				named(row)
			}
		}
		if observed.Sub(w.since) >= w.endAfter {
			err = end(row)
		}
	}
	if err == nil {
		w.lastError = ""
	} else if err.Error() != w.lastError {
		w.lastError = err.Error()
		fmt.Fprintln(os.Stderr, "observe keeper admission holder:", err)
	}
}

func (d *nativeFolder) wslGone() bool {
	if d.wslPresent == nil {
		return false
	}
	d.wslMu.Lock()
	defer d.wslMu.Unlock()
	present, err := d.wslPresent()
	if err != nil || present {
		d.wslAbsent = time.Time{}
		if err != nil {
			fmt.Fprintln(os.Stderr, "check whether WSL is running:", err)
		}
		return false
	}
	now := time.Now()
	if d.wslAbsent.IsZero() {
		d.wslAbsent = now
	}
	return now.Sub(d.wslAbsent) >= HolderEnded
}
