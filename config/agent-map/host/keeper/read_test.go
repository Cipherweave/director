package keeper

import (
	"errors"
	"testing"
	"time"
)

func TestReadJoin(t *testing.T) {
	local := Reading{At: time.Unix(100, 0), Free: Memory{Local: 10}, Total: Memory{Local: 25}, GuestMost: 64}
	host := Reading{Free: Memory{Physical: 100, Commit: 120}, Total: Memory{Physical: 200, Commit: 400}, GuestHolds: Memory{Physical: 0, Commit: 25}}
	r, err := JoinWindows(local, host)
	if err != nil || r.Free[Local] != 10 || r.Free[Commit] != 120 || r.Total[Physical] != 200 || r.GuestMost != 64 || r.GuestHolds[Commit] != 25 || r.At != local.At {
		t.Fatalf("join = %+v, %v", r, err)
	}
	delete(host.GuestHolds, Physical)
	r, err = JoinWindows(local, host)
	if _, there := r.GuestHolds[Physical]; err != nil || there || r.GuestHolds[Commit] != 25 {
		t.Fatalf("without what WSL holds = %+v, %v", r, err)
	}
	delete(host.Free, Physical)
	if _, err := JoinWindows(local, host); !errors.Is(err, ErrNoWindows) {
		t.Fatalf("missing host counter = %v", err)
	}
}

func TestReadDarwinCounters(t *testing.T) {
	for _, test := range []struct {
		name                 string
		percent, total, want uint64
		bad                  bool
	}{
		{"a third", 33, 16 << 30, 16 << 30 / 100 * 33, false},
		{"nothing left", 0, 16 << 30, 0, false},
		{"all", 100, 1600 * MB, 1600 * MB, false},
		{"no total", 50, 0, 0, true},
		{"out of range", 101, 16 << 30, 0, true},
	} {
		t.Run(test.name, func(t *testing.T) {
			r, err := darwinMemory(test.percent, test.total)
			if (err != nil) != test.bad || r.Free[Local] != test.want {
				t.Fatalf("macOS = %+v, %v", r, err)
			}
		})
	}
}

func testReadSpeed(t *testing.T, read func() (Reading, error)) {
	t.Helper()
	if _, err := read(); err != nil {
		t.Fatal(err)
	}
	began := time.Now()
	var slowest time.Duration
	for i := 0; i < 100; i++ {
		start := time.Now()
		if _, err := read(); err != nil {
			t.Fatal(err)
		}
		slowest = max(slowest, time.Since(start))
	}
	t.Logf("100 warm readings in %s, slowest %s", time.Since(began), slowest)
	if slowest >= 20*time.Millisecond {
		t.Errorf("warm read exceeded 20 ms")
	}
}
