package keeper

import (
	"errors"
	"os"
	"os/exec"
	"testing"
)

// Seen on a Mac on 1 January 2027: the library answers EIO for a process that has just ended.
func TestGroupDarwinEndedProcessIsGone(t *testing.T) {
	cmd := exec.Command("/usr/bin/true")
	if err := cmd.Run(); err != nil {
		t.Fatal(err)
	}
	if _, err := markedRead(cmd.Process.Pid, ""); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("an ended process: %v, want not found", err)
	}
}
