//go:build linux || darwin

package keeper

import (
	"errors"
	"os"

	"golang.org/x/sys/unix"
)

func folderOpenRow(path string, write, create bool) (*os.File, error) {
	flags := os.O_RDONLY
	if write {
		flags = os.O_RDWR
	}
	if create {
		flags |= os.O_CREATE | os.O_EXCL
	}
	return os.OpenFile(path, flags|unix.O_NOFOLLOW|unix.O_NONBLOCK, 0600)
}

func folderTryRow(f *os.File, exclusive bool) error {
	mode := unix.LOCK_SH
	if exclusive {
		mode = unix.LOCK_EX
	}
	err := unix.Flock(int(f.Fd()), mode|unix.LOCK_NB)
	if errors.Is(err, unix.EWOULDBLOCK) {
		return folderBusy
	}
	return err
}

func folderRemoveHeld(path string, _ *os.File, closeFile func() error) error {
	return errors.Join(os.Remove(path), closeFile())
}

type folderGate struct{ file *os.File }

func folderOpenGate(dir string) (*folderGate, error) {
	f, err := os.OpenFile(dir, os.O_RDONLY|unix.O_DIRECTORY|unix.O_NOFOLLOW, 0)
	if err != nil {
		return nil, err
	}
	return &folderGate{file: f}, nil
}

func (g *folderGate) try() (bool, error) {
	err := folderTryRow(g.file, true)
	if errors.Is(err, folderBusy) {
		return false, nil
	}
	return err == nil, err
}

func (g *folderGate) check(dir string) error {
	return folderSameRow(g.file, dir)
}

func (g *folderGate) close() error { return g.file.Close() }

func (f *nativeFile) lockProof() error   { return nil }
func (f *nativeFile) unlockProof() error { return nil }

func folderUnlockRow(f *os.File) error { return unix.Flock(int(f.Fd()), unix.LOCK_UN) }

func unsupportedFolderLock(err error) error { return err }
