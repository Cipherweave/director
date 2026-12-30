package main

import (
	"fmt"
	"io/fs"
	"os"
	"strings"
	"testing"
)

// Codex keeps the commands of its chats away from every socket unless its owner allowed the network.
func TestASandboxIsNotCalledAClosedDirector(t *testing.T) {
	blocked := unreachable(fmt.Errorf("dial unix: %w", &os.SyscallError{Syscall: "connect", Err: fs.ErrPermission}))
	if strings.Contains(blocked, "not running") || !strings.Contains(blocked, "director_session") {
		t.Fatal(blocked)
	}
	for _, gone := range []error{fs.ErrNotExist, nil} {
		if said := unreachable(gone); !strings.HasPrefix(said, "Director is not running") {
			t.Fatal(said)
		}
	}
}
