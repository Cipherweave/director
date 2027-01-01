//go:build linux || darwin

package keeper

import (
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"

	"github.com/creack/pty"
)

type PTY struct {
	commandLaunch
	master, slave *os.File
}

func OpenPTY(cmd *exec.Cmd, rows, cols uint16) (*PTY, error) {
	master, slave, err := pty.Open()
	if err != nil {
		return nil, err
	}
	terminal := &PTY{commandLaunch: commandLaunch{cmd}, master: master, slave: slave}
	if err := terminal.Resize(rows, cols); err != nil {
		return nil, errors.Join(err, terminal.Close())
	}
	return terminal, nil
}

func (p *PTY) Stage(group Group) (func() error, error) {
	cmd := p.cmd
	var attr syscall.SysProcAttr
	if cmd.SysProcAttr != nil {
		attr = *cmd.SysProcAttr
	}
	attr.Setsid, attr.Setctty, attr.Ctty = true, true, 0
	cmd.SysProcAttr = &attr
	cmd.Stdin, cmd.Stdout, cmd.Stderr = p.slave, p.slave, p.slave
	start, err := p.commandLaunch.Stage(group)
	p.slave.Close()
	return start, err
}
func (p *PTY) Read(b []byte) (int, error)  { return p.master.Read(b) }
func (p *PTY) Write(b []byte) (int, error) { return p.master.Write(b) }
func (p *PTY) Resize(rows, cols uint16) error {
	return pty.Setsize(p.master, &pty.Winsize{Rows: rows, Cols: cols})
}
func (p *PTY) Close() error {
	err := p.slave.Close()
	if errors.Is(err, os.ErrClosed) {
		err = nil
	}
	return errors.Join(err, p.master.Close())
}

func runInside(_ Groups, outer, inner Identity) (bool, error) {
	if outer.How != "cgroup" || inner.How != "cgroup" {
		return false, nil
	}
	rel, err := filepath.Rel(outer.Name, inner.Name)
	if err != nil {
		return false, err
	}
	return rel != "." && rel != ".." && !strings.HasPrefix(rel, "../"), nil
}
