package keeper

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"strings"
	"time"
)

const KeeperParentEnv = "DIRECTOR_KEEPER_PARENT"

// outerWait is how long a job looks for the one it runs in: the link to Windows takes a moment to open,
// and the outer keeper may be writing its row. Without it the job would wait for memory its outer one holds.
const outerWait = 2 * time.Second

func (j *runJob) outerRow(ctx context.Context) Row {
	id := os.Getenv(KeeperParentEnv)
	if !groupID.MatchString(id) || id == j.request.ID {
		return Row{}
	}
	for until := j.k.clock.Now().Add(outerWait); ; {
		rows, err := j.k.folder.Rows()
		again := err != nil
		for _, seen := range rows {
			if seen.Row.ID != id {
				continue
			}
			if seen.Alive && !seen.Unsure && (seen.Row.State == Running || (seen.Row.State == Starting && seen.Row.Group != nil)) {
				return seen.Row
			}
			again = seen.Unsure || (seen.Alive && seen.Row.State == Starting)
		}
		if !again {
			return Row{}
		}
		if !j.k.clock.Now().Before(until) || j.k.clock.Wait(ctx, outerWait/40) != nil {
			if err != nil {
				j.observeFault("outer row", fmt.Errorf("find outer keeper row: %w", err))
			}
			return Row{}
		}
	}
}

func (j *runJob) requesterGone() bool {
	if j.requester.ID == "" {
		return false
	}
	rows, err := j.k.folder.Rows()
	if err != nil {
		return false
	}
	for _, seen := range rows {
		if seen.Row.ID == j.requester.ID && (seen.Unsure || (seen.Alive && seen.Row.Keeper == j.requester.Keeper && seen.Row.State == Running)) {
			return false
		}
		if seen.Row.ID == j.requester.ID && seen.Alive && seen.Row.Keeper == j.requester.Keeper {
			return true // it is ending
		}
	}
	// Its row can be away for a moment while its link to Windows opens again. Its keeper tells.
	alive, err := proxyKeeperAlive(j.requester.Keeper)
	return err != nil || !alive
}

func setLaunchParent(launch Launch, id string) {
	if launch, ok := launch.(interface{ SetKeeperParent(string) }); ok {
		launch.SetKeeperParent(id)
	}
}

func runParentEnv(cmd *exec.Cmd, id string) {
	if cmd == nil {
		return
	}
	env := cmd.Environ()
	cmd.Env = env[:0]
	for _, value := range env {
		key, _, _ := strings.Cut(value, "=")
		if !strings.EqualFold(key, KeeperParentEnv) {
			cmd.Env = append(cmd.Env, value)
		}
	}
	cmd.Env = append(cmd.Env, KeeperParentEnv+"="+id)
}

type inheritedGroup struct{ Group }

func (inheritedGroup) Start(cmd *exec.Cmd) (func() error, error) { return cmd.Start, nil }

func runNested(ctx context.Context, request Request, launch Launch) (RunResult, error) {
	result := RunResult{End: Failed, ExitCode: -1}
	if err := ctx.Err(); err != nil {
		return result, err
	}
	start, err := launch.Stage(inheritedGroup{})
	if err != nil {
		return result, err
	}
	if err := start(); err != nil {
		return result, err
	}
	result.End = Finished
	result.Answer.Yes = true
	done := runLaunchWait(launch, nil)
	var exit runExit
	select {
	case exit = <-done:
	case <-ctx.Done():
		result.End = Interrupted
		select {
		case <-request.Stop:
			result.End = StoppedByYou
		default:
		}
		if err := launch.Kill(); err != nil && !errors.Is(err, os.ErrProcessDone) {
			result.Beside = append(result.Beside, err)
		}
		exit = <-done
	}
	result.ExitCode = exit.code
	if exit.err != nil {
		if exit.code >= 0 {
			result.Beside = append(result.Beside, exit.err)
			return result, nil
		}
		if result.End == Finished {
			result.End = Failed
		}
	}
	return result, exit.err
}

func runExclusiveHeld(id string, held Memory, rows []Seen) Memory {
	if held == nil {
		return nil
	}
	result := make(Memory, len(held))
	for limit, bytes := range held {
		for _, seen := range rows {
			if seen.Alive && !seen.Unsure && seen.Row.Inside == id {
				bytes = ruleSubtract(bytes, seen.Row.Held[limit])
			}
		}
		result[limit] = bytes
	}
	return result
}
