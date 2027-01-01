package keeper

import (
	"errors"
	"os"
	"os/exec"
)

// Launch stages one leader. The returned function is the only way to run it.
type Launch interface {
	// Stage creates the leader in the group while it is still gated.

	Stage(Group) (run func() error, err error)
	// Wait reaps a successfully staged leader once, even if it was never released.
	Wait() (code int, err error)
	// Kill targets only the leader if group shutdown did not finish.
	Kill() error
}

type commandLaunch struct{ cmd *exec.Cmd }

// Command adapts a build or test command to the keeper.
func Command(cmd *exec.Cmd) Launch { return &commandLaunch{cmd} }

func (c *commandLaunch) Stage(group Group) (func() error, error) {
	if c.cmd == nil {
		return nil, errors.New("missing command")
	}
	if c.cmd.WaitDelay == 0 {
		c.cmd.WaitDelay = Politely
	}
	return group.Start(c.cmd)
}

func (c *commandLaunch) Wait() (int, error) {
	err := c.cmd.Wait()
	if err == nil {
		return 0, nil
	}
	var exit *exec.ExitError
	if errors.As(err, &exit) {
		return exit.ExitCode(), nil
	}
	if c.cmd.ProcessState != nil {
		return c.cmd.ProcessState.ExitCode(), err
	}
	return -1, err
}

func (c *commandLaunch) Kill() error {
	if c.cmd.Process == nil {
		return os.ErrProcessDone
	}
	return c.cmd.Process.Kill()
}

func (c *commandLaunch) SetKeeperParent(id string) { runParentEnv(c.cmd, id) }

func (c *commandLaunch) PID() int {
	if c.cmd.Process == nil {
		return 0
	}
	return c.cmd.Process.Pid
}
