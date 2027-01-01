package keeper

import (
	"testing"

	"golang.org/x/sys/unix"
)

// A Mac keeps its memory full of files on purpose: only a few hundred MB are free pages on a computer with
// plenty of room. Counting those, nothing would ever have started.
func TestReadDarwinIsNotTheFreePages(t *testing.T) {
	r, err := NewReader(nil).Read()
	if err != nil {
		t.Fatal(err)
	}
	pages, err := unix.SysctlUint32("vm.page_free_count")
	if err != nil {
		t.Fatal(err)
	}
	level, err := unix.SysctlUint32("kern.memorystatus_level")
	if err != nil {
		t.Fatal(err)
	}
	free, total := uint64(pages)*uint64(unix.Getpagesize()), r.Total[Local]
	t.Logf("free pages %d MB, available %d MB of %d MB", free/MB, r.Free[Local]/MB, total/MB)
	if want := total / 100 * uint64(level); r.Free[Local]+total/20 < want || r.Free[Local] > want+total/20 {
		t.Fatalf("available %d MB, the system says %d MB", r.Free[Local]/MB, want/MB)
	}
}
