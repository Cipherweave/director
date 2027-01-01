//go:build linux || darwin

package keeper

import (
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"strconv"
	"syscall"

	"golang.org/x/sys/unix"
)

const groupGateArg = "--director-internal-keeper-gate"

func init() {
	if len(os.Args) < 5 || os.Args[1] != groupGateArg {
		return
	}
	fd, err := strconv.Atoi(os.Args[2])
	if err != nil || fd < 3 {
		os.Exit(126)
	}
	gate := os.NewFile(uintptr(fd), "keeper gate")
	ack := os.NewFile(uintptr(fd+1), "keeper exec status")
	unix.CloseOnExec(fd + 1)
	var permit [1]byte
	_, err = io.ReadFull(gate, permit[:])
	if openErr := gate.Close(); err != nil || openErr != nil || permit[0] != 1 {
		os.Exit(125)
	}
	err = syscall.Exec(os.Args[3], os.Args[4:], os.Environ())
	if _, writeErr := fmt.Fprint(ack, err); writeErr != nil {
		os.Exit(126)
	}
	os.Exit(126)
}

// The pipe closes on keeper death even when the kernel cannot supply a parent-death signal.
func startUnixGate(cmd *exec.Cmd, env []string, attach func(int) error) (func(bool) error, error) {
	self, err := os.Executable()
	if err != nil {
		return nil, fmt.Errorf("locate keeper: %w", err)
	}
	gate, permit, err := os.Pipe()
	if err != nil {
		return nil, fmt.Errorf("open command gate: %w", err)
	}
	status, ack, err := os.Pipe()
	if err != nil {
		return nil, errors.Join(fmt.Errorf("open exec status pipe: %w", err), gate.Close(), permit.Close())
	}
	path, args, originalEnv, files := cmd.Path, cmd.Args, cmd.Env, cmd.ExtraFiles
	childArgs := args
	if len(childArgs) == 0 {
		childArgs = []string{path}
	}
	cmd.Path = self
	cmd.Args = append([]string{self, groupGateArg, strconv.Itoa(3 + len(files)), path}, childArgs...)
	cmd.Env = env
	cmd.ExtraFiles = append(append([]*os.File(nil), files...), gate, ack)
	err = groupStartKeeperChild(cmd)
	cmd.Path, cmd.Args, cmd.Env, cmd.ExtraFiles = path, args, originalEnv, files
	pipeErr := errors.Join(gate.Close(), ack.Close())
	if err != nil {
		return nil, errors.Join(err, pipeErr, permit.Close(), status.Close())
	}
	if pipeErr == nil {
		pipeErr = attach(cmd.Process.Pid)
	}
	if pipeErr != nil {
		closeErr := errors.Join(permit.Close(), status.Close())
		// Wait reaps the gate, whose zero-work cancellation exit is expected.
		waitErr := groupWaitGate(cmd)
		return nil, errors.Join(pipeErr, closeErr, waitErr)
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
			readErr = errors.Join(readErr, fmt.Errorf("fork/exec %s: %s", path, message))
		}
		return errors.Join(writeErr, closeErr, readErr, statusErr)
	}, nil
}

func groupWaitGate(cmd *exec.Cmd) error {
	err := cmd.Wait()
	var exited *exec.ExitError
	if errors.As(err, &exited) && exited.ExitCode() == 125 {
		return nil
	}
	return err
}
