//go:build linux || darwin

package keeper

import (
	"context"
	"errors"
	"path/filepath"
	"testing"
	"time"
)

func TestGroupMarkedMemory(t *testing.T) {
	id := "marked-memory"
	g, err := makeMarkedGroup(id)
	if err != nil {
		t.Fatal(err)
	}
	defer g.Close()
	ready := filepath.Join(t.TempDir(), "ready")
	cmd := groupTestCmd(t, "allocate", ready)
	run, err := g.Start(cmd)
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if err := g.End(ctx); err != nil {
			t.Error(err)
			cmd.Process.Kill()
		}
		cmd.Wait()
	}()
	if err := run(); err != nil {
		t.Fatal(err)
	}
	waitGroupFile(t, ready)
	for _, identity := range []Identity{g.Identity(), {Name: id}} {
		if _, err := NewGroups().Find(identity); !errors.Is(err, errGroupUncertain) {
			t.Fatalf("live marked group %+v: got %v, want errGroupUncertain", identity, err)
		}
	}
	memory, err := g.Held()
	if err != nil || memory[Local] < 50*MB || memory[Local] > 80*MB {
		t.Fatalf("marked job held=%v err=%v, want 50 to 80 MiB", memory, err)
	}
	t.Logf("marked memory %d bytes", memory[Local])
}
