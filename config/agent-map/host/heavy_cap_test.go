package main

import (
	"os"
	"sync"
	"testing"
	"time"
)

func TestTheLimitIsTheComputer(t *testing.T) {
	const mb = uint64(1) << 20
	for total, want := range map[uint64]uint64{
		6 * gib:  6*gib - 6*gib/10/2,
		8 * gib:  8*gib - 8*gib/10/2,
		16 * gib: 16*gib - gib/2,
		64 * gib: 64*gib - gib/2,
	} {
		// Whatever is free when it starts.
		for _, free := range []uint64{gib, total} {
			if got := stepLimit(room{free: free, total: total}); got != want {
				t.Errorf("%s of %s, not %s", gb(got), gb(total), gb(want))
			}
		}
	}
	for own, want := range map[string]uint64{"200": 200 * mb, "99999": 16*gib - gib/2, "0": 16*gib - gib/2, "all": 16*gib - gib/2} {
		t.Setenv("DIRECTOR_HEAVY_LIMIT_MB", own)
		ownLimit = limitSaid
		if got := stepLimit(room{free: 12 * gib, total: 16 * gib}); got != want {
			t.Errorf("own limit %s gives %s", own, gb(got))
		}
	}
	os.Unsetenv("DIRECTOR_HEAVY_LIMIT_MB")
	ownLimit = sync.OnceValue(limitSaid)
}

func TestWhenMemoryRunsOut(t *testing.T) {
	// Windows said so much so long ago, and Ubuntu used 3 GB more since.
	windows := func(free uint64, ago time.Duration) room {
		return room{free: 5 * gib, total: 11 * gib, windows: &said{free, 6 * gib, time.Now().Add(-ago)}, unused: 3 * gib, mine: 3 * gib}
	}
	files := windows(3*gib, 3*time.Second)
	files.mine = gib
	for _, c := range []struct {
		name   string
		r      room
		coming uint64
		out    bool
	}{
		{"half of the reserve is left", room{free: gib / 2, total: 16 * gib}, 0, false},
		{"less", room{free: gib/2 - 1, total: 16 * gib}, 0, true},
		{"a small computer keeps less", room{free: 4 * gib / 10, total: 6 * gib}, 0, false},
		{"Windows has enough", windows(gib, 0), 0, false},
		{"Windows runs out", windows(gib/4, 0), 0, true},
		{"nothing is left in Windows", windows(0, 0), 0, true},
		{"it will when this one goes on", windows(gib, 0), gib, true},
		{"Windows has enough also for a growing one", windows(3*gib, time.Second*9/10), gib / 4, false},
		{"a late number: Ubuntu may have held what it used", windows(3*gib, 3*time.Second), 0, false},
		{"a late number, and this one grows", windows(3*gib, 3*time.Second), gib / 4, true},
		{"a late number, and most of it went to files", files, gib / 4, false},
		{"Windows is silent", windows(gib/4, 10*time.Second), 0, false},
		{"Windows is silent, and this one grows", windows(3*gib, 10*time.Second), gib / 4, true},
		{"Windows had enough for that", windows(6*gib, 10*time.Second), gib / 4, false},
		{"a number nobody heard for five minutes", windows(gib/4, 5*time.Minute), gib / 4, false},
		{"a number of a time to come", windows(gib/4, -time.Hour), gib / 4, false},
		{"Windows never said anything", room{free: 4 * gib, total: 11 * gib, windows: &said{}}, gib / 4, false},
	} {
		if got := c.r.out(c.coming); got != c.out {
			t.Errorf("%s: %v", c.name, got)
		}
	}
}

func TestWhoGoesFirstWhenMemoryRunsOut(t *testing.T) {
	flat := step{Place: 1, Began: 1, Known: true, Need: 4 * gib, Memory: 4 * gib}
	little := step{Place: 2, Began: 1, Need: gib, Memory: gib + 5}
	grown := step{Place: 3, Began: 1, Need: gib, Memory: 3 * gib}
	twin := step{Place: 4, Began: 1, Need: gib, Memory: 3 * gib}
	waits := step{Place: 5, Need: gib}
	all := []step{flat, little, grown, twin, waits}
	if flat.outgrown() != 0 {
		t.Error("a large one inside its plan would go")
	}
	for want, s := range []step{twin, grown, little} {
		if got := len(s.goesAfter(all)); got != want {
			t.Errorf("step %d goes after %d others, not %d", s.Place, got, want)
		}
	}
}
