package main

import "testing"

func TestTheLimitFollowsTheComputer(t *testing.T) {
	const mb = uint64(1) << 20
	tenth := func(n uint64) uint64 { return n * gib / 10 }
	running := step{Began: 1, Known: true, Need: 12 * gib / 5, Memory: 0}
	for _, c := range []struct {
		name              string
		total, free, need uint64
		beside            []step
		want              uint64
	}{
		{"8 GB, mostly free", 8 * gib, 6 * gib, guess, nil, 4 * gib},
		{"16 GB, mostly free", 16 * gib, 12 * gib, guess, nil, 8 * gib},
		{"32 GB, mostly free", 32 * gib, 24 * gib, guess, nil, 16 * gib},
		{"8 GB with the app and agents", 8 * gib, 4 * gib, guess, nil, 4*gib - least},
		{"16 GB with the app and agents", 16 * gib, 8 * gib, guess, nil, 8*gib - least},
		{"this step was larger before, there is just room", 16 * gib, 4 * gib, tenth(33), nil, tenth(33) / 8 * 9},
		{"never more than what is free", 16 * gib, 4 * gib, 7 * gib, nil, 4 * gib},
		{"a larger one does not get more than half", 16 * gib, 15 * gib, 20 * gib, nil, 8 * gib},
		{"another one may still take 3 GB", 16 * gib, 8 * gib, gib, []step{running}, 5*gib - least},
		{"one that waits takes nothing", 16 * gib, 8 * gib, gib, []step{{Limit: 4 * gib}}, 8*gib - least},
		{"a full computer", 8 * gib, 700 * mb, guess, nil, smallest},
	} {
		got := stepLimit(c.need, room{free: c.free, total: c.total}, c.beside)
		if diff := int64(got - c.want); diff > 8 || diff < -8 {
			t.Errorf("%s: %s, not %s", c.name, gb(got), gb(c.want))
		}
	}
	pc := room{free: 12 * gib, total: 16 * gib}
	for own, want := range map[string]uint64{"200": 200 * mb, "99999": 8 * gib, "0": 8 * gib, "all": 8 * gib} {
		t.Setenv("DIRECTOR_HEAVY_LIMIT_MB", own)
		if got := stepLimit(guess, pc, nil); got != want {
			t.Errorf("own limit %s gives %s", own, gb(got))
		}
	}
}
