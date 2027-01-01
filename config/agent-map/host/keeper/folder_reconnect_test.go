package keeper

import (
	"context"
	"testing"
)

type reconnectCloseFixture struct {
	File
	calls int
}

func (f *reconnectCloseFixture) Close() error {
	f.calls++
	if f.calls == 1 {
		return ErrNoWindows
	}
	return nil
}

func TestReconnectRetriesProvenEmptyRowRemoval(t *testing.T) {
	f := &ReconnectFolder{
		ctx:   context.Background(),
		gate:  make(chan struct{}, 1),
		files: make(map[string]*reconnectFile),
	}
	f.active.Store(&ProxyFolder{})
	handle := &reconnectCloseFixture{}
	file := &reconnectFile{folder: f, id: "done", handle: handle}
	f.files[file.id] = file

	if err := file.Close(); err != nil || handle.calls != 2 || len(f.files) != 0 {
		t.Fatalf("row removal: %v, close calls %d, retained %d", err, handle.calls, len(f.files))
	}
}
