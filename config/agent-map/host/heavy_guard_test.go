package main

import (
	"fmt"
	"math"
	"os"
	"path/filepath"
	"slices"
	"sync"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"
)

// The guard of a running step on a clock of its own: seconds pass there, but not here. The queue and its files are real.

// followed puts a running step in the queue of dir and follows it. It gives back when it was ended;
// left is called as soon as it is out of the queue.
func followed(t *testing.T, dir string, place int64, memory func() uint64, left func()) *time.Time {
	q := &queue{dir: dir, me: step{Place: place, PID: os.Getpid(), Began: time.Now().Unix(), Known: true, Need: gib}}
	var err error
	if q.file, err = os.OpenFile(q.path(), os.O_RDWR|os.O_CREATE, 0o600); err != nil || !tryLock(q.file) {
		t.Fatal("no row", err)
	}
	q.me.Memory = memory()
	q.write()
	stop, done, ended := make(chan struct{}), make(chan struct{}), &time.Time{}
	end := sync.OnceFunc(func() { close(stop) })
	t.Cleanup(func() { end(); <-done })
	go func() {
		defer close(done)
		q.follow(stop, 100*gib, func() (uint64, uint64) {
			if !ended.IsZero() {
				return 0, 0
			}
			return memory(), 0
		}, func() {
			*ended = time.Now()
			// Its programs are gone at once, its row stays until all is tidied up.
			time.AfterFunc(1500*time.Millisecond, func() {
				end()
				q.leave()
				left()
			})
		})
	}()
	return ended
}

// withRoom: Windows says windows without any delay.
func withRoom(t *testing.T, windows func() uint64) {
	withLine(t, room{free: 5 * gib, total: 11 * gib}, func() *said { return &said{free: windows(), at: time.Now()} }, nil)
}

func withLine(t *testing.T, r room, windows func() *said, unused func() uint64) {
	was := readRoom
	t.Cleanup(func() { readRoom, ranOut = was, false })
	readRoom = func() room {
		r := r
		if r.windows = windows(); unused != nil {
			r.unused = unused()
		}
		return r
	}
}

// aLine is a made-up line to Windows: the next number comes after gap, none when that is 0.
func aLine(t *testing.T, free, unused func() uint64, gap func() time.Duration) func() *said {
	var last atomic.Pointer[said]
	last.Store(&said{})
	stop := make(chan struct{})
	t.Cleanup(func() { close(stop) })
	go func() {
		for wait := gap(); wait > 0; wait = gap() {
			last.Store(&said{free(), unused(), time.Now()})
			select {
			case <-stop:
				return
			case <-time.After(wait):
			}
		}
	}()
	return last.Load
}

func TestShortageInWindowsIsSeenAtOnce(t *testing.T) {
	for _, gap := range []time.Duration{tells, 1100 * time.Millisecond, 2500 * time.Millisecond} {
		var worst time.Duration
		// Memory runs out at every moment between two numbers.
		for shift := range 40 {
			synctest.Test(t, func(t *testing.T) {
				short := time.Now().Add(20*time.Second + time.Duration(shift)*77*time.Millisecond)
				none := func() uint64 { return 0 }
				withLine(t, room{free: 5 * gib, total: 11 * gib}, aLine(t, func() uint64 {
					if time.Now().Before(short) {
						return 3 * gib
					}
					return gib / 4
				}, none, func() time.Duration { return gap }), none)
				ended := followed(t, t.TempDir(), 1, func() uint64 { return 2 * gib }, func() {})
				time.Sleep(time.Minute)
				synctest.Wait()
				if ended.IsZero() || ended.Before(short) {
					t.Fatal("ended", ended, "and not after", short)
				}
				worst = max(worst, ended.Sub(short))
			})
		}
		t.Log("a number each", gap, "ended after", worst, "at the latest")
		if worst > gap+2*looks+50*time.Millisecond {
			t.Error("too late")
		}
	}
}

// Ubuntu fills 3.2 GB of its own share here, and the 3 GB that are free in Windows never change. A calm step
// slightly over its plan stays, also when it was inside its plan meanwhile and nobody looked at Windows.
func TestACalmStepStaysWhileWindowsHasMemory(t *testing.T) {
	for _, gap := range []time.Duration{tells, 1100 * time.Millisecond, 2500 * time.Millisecond, 20 * time.Second} {
		for _, over := range []float64{0.4, 3, 10, 40} {
			synctest.Test(t, func(t *testing.T) {
				begun := time.Now()
				now := func() float64 { return time.Since(begun).Seconds() }
				unused := func() uint64 { return in(6 - 3.2*min(1, max(0, now()-20)/over)) }
				withLine(t, room{free: 5 * gib, total: 11 * gib}, aLine(t, func() uint64 { return 3 * gib }, unused,
					func() time.Duration { return gap }), unused)
				ended := followed(t, t.TempDir(), 1, func() uint64 {
					if n := now(); over > 3 && n > 21 && n < 20+over {
						return gib * 9 / 10
					}
					return in(1.2)
				}, func() {})
				time.Sleep(2 * time.Minute)
				synctest.Wait()
				if !ended.IsZero() {
					t.Errorf("a number each %s, 3.2 GB in %.1f s: ended after %s", gap, over, ended.Sub(begun))
				}
			})
		}
	}
}

// Three past their plan while Windows is short, and what the first gave back is seen after some seconds.
func TestTheNextOneGivesTheMemoryTimeToComeBack(t *testing.T) {
	for _, c := range []struct {
		name string
		back time.Duration
		ends int
	}{{"it comes back", 4 * time.Second, 1}, {"it never does", time.Hour, 3}} {
		t.Run(c.name, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				var first time.Time
				withRoom(t, func() uint64 {
					if !first.IsZero() && time.Since(first) > c.back {
						return 6 * gib
					}
					return gib / 4
				})
				dir, ends := t.TempDir(), []*time.Time{}
				for i := range 3 {
					ends = append(ends, followed(t, dir, int64(i+1), func() uint64 { return uint64(i+2) * gib }, func() {
						if first.IsZero() {
							first = time.Now()
						}
					}))
				}
				time.Sleep(time.Minute)
				synctest.Wait()
				at := []time.Duration{}
				for _, e := range ends {
					if !e.IsZero() {
						at = append(at, e.Sub(first))
					}
				}
				slices.Sort(at)
				t.Log("ended at", at)
				if len(at) != c.ends {
					t.Errorf("%d ended, not %d", len(at), c.ends)
				}
				for i := 1; i < len(at); i++ {
					if at[i]-at[i-1] < nextToGo {
						t.Error("the next one went after", at[i]-at[i-1])
					}
				}
			})
		})
	}
}

// One that outgrows the others while memory runs out does not wait for anybody: nobody gave any back.
func TestARunawayThatOvertakesGoesAtOnce(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		withRoom(t, func() uint64 { return gib / 4 })
		dir, begun := t.TempDir(), time.Now()
		calm := followed(t, dir, 1, func() uint64 { return 3 * gib }, func() {})
		fast := followed(t, dir, 2, func() uint64 { return 2*gib + uint64(time.Since(begun).Seconds()*4*float64(gib)) }, func() {})
		time.Sleep(4 * time.Second)
		synctest.Wait()
		t.Log("the runaway after", fast.Sub(begun), "the calm one", calm)
		if fast.IsZero() || fast.Sub(begun) > 2*time.Second {
			t.Error("the runaway goes on")
		}
	})
}

// endsAt follows one step that is planned at 1 GB on a computer of 16 GB, where free GB are left for it at
// the start. It gives back when that was ended and what was free then.
func endsAt(t *testing.T, free float64, memory func(second float64) float64) (after time.Duration, left float64) {
	begun := time.Now()
	takes := func() float64 { return memory(time.Since(begun).Seconds()) }
	was := readRoom
	defer func() { readRoom, ranOut = was, false }()
	readRoom = func() room { return room{free: in(max(0, free-takes())), total: 16 * gib} }
	ended := followed(t, t.TempDir(), 1, func() uint64 { return in(takes()) }, func() {})
	time.Sleep(2 * time.Minute)
	synctest.Wait()
	if ended.IsZero() {
		return 0, 0
	}
	after = ended.Sub(begun)
	return after, free - memory(after.Seconds())
}

// What a step takes until the guard can act is counted: a fast one is seen coming, a slow one keeps
// all it had before, and one that comes back to its highest is not growing.
func TestAFastOneIsSeenComing(t *testing.T) {
	grows := func(rate float64) func(float64) float64 {
		return func(s float64) float64 { return 1.5 + rate*max(0, s-20) }
	}
	for _, c := range []struct {
		name        string
		free        float64
		memory      func(float64) float64
		ends        bool
		least, most float64
	}{
		{"1 GB a second", 12, grows(1), true, 1, 1.5},
		{"4 GB a second", 12, grows(4), true, 2.5, 4.5},
		{"0.05 GB a second", 6, grows(0.05), true, 0.45, 0.55},
		{"it stays, 0.6 GB are free", 2.1, grows(0), false, 0, 0},
		{"a build comes back to its highest", 3.1, func(s float64) float64 {
			if s < 60 {
				return min(2.5, 0.05*s)
			} else if s < 80 {
				return 1.5
			}
			return 2.5
		}, false, 0, 0},
	} {
		t.Run(c.name, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				after, left := endsAt(t, c.free, c.memory)
				t.Logf("ended after %s with %.2f GB free", after, left)
				if (after > 0) != c.ends || left < c.least || left > c.most {
					t.Errorf("not as expected: ends %v with %.2f to %.2f GB free", c.ends, c.least, c.most)
				}
			})
		})
	}
}

// A step that finds memory short just after another one was ended waits for what that one held. One
// that would use up the rest meanwhile does not.
func TestMemoryOfOneThatJustEndedIsWaitedFor(t *testing.T) {
	now := time.Unix(1000, 0)
	r, me := room{total: 16 * gib}, step{Place: 1, Began: 1, Need: gib, Memory: 2 * gib}
	for _, c := range []struct {
		name   string
		left   time.Time
		coming uint64
		after  time.Duration
	}{
		{"nobody ended", time.Time{}, 0, 200 * time.Millisecond},
		{"one ended a second ago", now.Add(-time.Second), 0, 4 * time.Second},
		{"it ended long ago", now.Add(-time.Minute), 0, 200 * time.Millisecond},
		{"a clock that went back", now.Add(time.Hour), 0, 200 * time.Millisecond},
		{"this one runs away", now.Add(-time.Second), gib, 200 * time.Millisecond},
	} {
		var g guard
		at := now
		for !g.goes(me, []step{me}, c.left, r.tooFast(c.coming), at) {
			at = at.Add(200 * time.Millisecond)
		}
		if at.Sub(now) != c.after {
			t.Errorf("%s: it goes after %s, not %s", c.name, at.Sub(now), c.after)
		}
	}
}

// Free memory on the computer means that a step goes on: one slightly over its plan, however fast it
// got there, and one that jumps and then stops.
func TestAStepThatStopsIsNotEndedWhileMemoryIsFree(t *testing.T) {
	for _, c := range []struct {
		name             string
		base, more, over float64
		left             []float64
	}{
		{"1.02 GB of 1 GB planned, 0.45 GB a second", 0.2, 0.82, 1.82, []float64{0.7, 0.9, 1.2}},
		{"1.02 GB of 1 GB planned, 0.6 GB a second", 0.2, 0.82, 1.37, []float64{0.7, 0.9, 1.2}},
		{"1.05 GB of 1 GB planned, 0.8 GB a second", 0.2, 0.85, 1.06, []float64{0.7, 0.9, 1.2}},
		{"a jump of 1 GB within two looks", 1.2, 1, 0.2, []float64{1, 1.2, 1.4}},
		{"a jump of 1 GB in half a second", 1.2, 1, 0.5, []float64{1, 1.2, 1.4}},
		{"a jump of 1 GB in a second", 1.2, 1, 1, []float64{1, 1.2, 1.4}},
		{"a jump of 2 GB in a second", 1.2, 2, 1, []float64{1, 1.4, 2}},
	} {
		t.Run(c.name, func(t *testing.T) {
			for _, left := range c.left {
				// It begins at every moment between two looks.
				for shift := range 10 {
					synctest.Test(t, func(t *testing.T) {
						begins := 20 + float64(shift)*0.021
						after, _ := endsAt(t, c.base+c.more+left, func(s float64) float64 {
							return c.base + c.more*min(1, max(0, s-begins)/c.over)
						})
						if after > 0 {
							t.Errorf("ended after %s although %.1f GB stay free", after, left)
						}
					})
				}
			}
		})
	}
}

// Windows goes silent while a step takes 1 GB a second: its last number goes on, less what Ubuntu used
// since. A Windows that never said anything ends nobody.
func TestASilentWindowsKeepsItsLastNumber(t *testing.T) {
	for _, c := range []struct {
		silent float64
		ends   bool
	}{{0, true}, {1.5, true}, {2.5, true}, {3.5, true}, {5, true}, {99, false}} {
		synctest.Test(t, func(t *testing.T) {
			begun := time.Now()
			grown := func() float64 { return min(8, max(0, time.Since(begun).Seconds()-20)) }
			unused := func() uint64 { return 20*gib - in(grown()) }
			withLine(t, room{free: 20 * gib, total: 32 * gib}, aLine(t, func() uint64 { return in(max(0, 6-grown())) }, unused,
				func() time.Duration {
					if 6-grown() > c.silent {
						return tells
					}
					return 0
				}), unused)
			ended := followed(t, t.TempDir(), 1, func() uint64 { return in(1.5 + grown()) }, func() {})
			time.Sleep(2 * time.Minute)
			synctest.Wait()
			if ended.IsZero() == c.ends {
				t.Fatalf("silent under %.1f GB: ended %v", c.silent, !ended.IsZero())
			}
			left := 6 - (ended.Sub(begun).Seconds() - 20)
			t.Logf("silent under %.1f GB: ended %v with %.2f GB left in Windows", c.silent, c.ends, left)
			if c.ends && (left < 0.5 || left > 2) {
				t.Error("too early or too late")
			}
		})
	}
}

// The step that had the line open ends, and the next number comes 5.6 s later. Windows has 3 GB all the time,
// and Ubuntu takes files into memory while a step grows past its plan and stops.
func TestFilesOfUbuntuEndNoStepOnALateNumber(t *testing.T) {
	for _, files := range []float64{0, 1, 2, 3} {
		synctest.Test(t, func(t *testing.T) {
			begun := time.Now()
			now := func() float64 { return time.Since(begun).Seconds() }
			step := func() float64 { return min(2.5, 0.8+0.5*max(0, now()-20)) }
			unused := func() uint64 { return in(7 - step() - files*min(1, max(0, now()-20)/3)) }
			withLine(t, room{free: 5 * gib, total: 11 * gib}, aLine(t, func() uint64 { return 3 * gib }, unused, func() time.Duration {
				if n := now(); n > 19.4 && n < 25 {
					return 5600 * time.Millisecond
				}
				return tells
			}), unused)
			ended := followed(t, t.TempDir(), 1, func() uint64 { return in(step()) }, func() {})
			time.Sleep(time.Minute)
			synctest.Wait()
			if !ended.IsZero() {
				t.Errorf("%.0f GB of files: ended after %s", files, ended.Sub(begun))
			}
		})
	}
}

// A new step does not start on an old number.
func TestASilentWindowsIsNoRoom(t *testing.T) {
	for ago, want := range map[time.Duration]bool{0: true, 3 * time.Second: true, 10 * time.Second: false, -time.Hour: false} {
		r := room{free: 5 * gib, total: 11 * gib, windows: &said{free: 6 * gib, at: time.Now().Add(-ago)}}
		if r.carries(gib) != want {
			t.Errorf("a number of %s ago: room is %v", ago, !want)
		}
	}
}

// Two past their plan, and the memory of the first comes back late. The second waits for it, unless it
// takes 1 GB a second itself, also when that begins while it waits already.
func TestARunawayDoesNotKeepTheWait(t *testing.T) {
	for _, c := range []struct {
		name string
		runs time.Duration
	}{{"calm", time.Hour}, {"it runs away at once", 0}, {"it runs away while it waits", 800 * time.Millisecond}} {
		t.Run(c.name, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				var gone time.Time
				withRoom(t, func() uint64 {
					if !gone.IsZero() && time.Since(gone) > 4*time.Second {
						return 6 * gib
					}
					return gib * 4 / 10
				})
				dir := t.TempDir()
				followed(t, dir, 1, func() uint64 { return 4 * gib }, func() { gone = time.Now() })
				second := followed(t, dir, 2, func() uint64 {
					if gone.IsZero() {
						return 2 * gib
					}
					return 2*gib + in(min(3, max(0, (time.Since(gone)-c.runs).Seconds())))
				}, func() {})
				time.Sleep(time.Minute)
				synctest.Wait()
				if c.runs == time.Hour {
					if !second.IsZero() {
						t.Error("the calm one did not wait")
					}
				} else if after := second.Sub(gone); second.IsZero() || after > c.runs+time.Second {
					t.Error("it ended after", after)
				}
			})
		})
	}
}

// Memory taken in bursts is still growing between two of them.
func TestOneThatGrowsInBurstsIsSeenInTime(t *testing.T) {
	for _, c := range []struct{ rate, every, least float64 }{
		{0.5, 0.3, 0.5}, {1, 0.3, 0.5}, {2, 0.3, 0.5}, {0.5, 0.5, 0.5}, {1, 0.5, 0.5}, {2, 0.5, 0.5},
		{0.5, 1, 0.3}, {1, 1, 0.5}, {2, 1, 0.5}, {1, 2, 0.5}, {2, 2, 0.5},
	} {
		synctest.Test(t, func(t *testing.T) {
			_, left := endsAt(t, 6, func(s float64) float64 {
				return 1.2 + c.rate*c.every*math.Floor(max(0, s-20.03)/c.every)
			})
			t.Logf("%.1f GB a second in bursts of %.1f s: ended with %.2f GB free", c.rate, c.every, left)
			if left < c.least {
				t.Error("too late")
			}
		})
	}
}

// A small one that runs away goes, and not a large one that is calm.
func TestAFastOneGoesBeforeALargeCalmOne(t *testing.T) {
	for _, rate := range []float64{0.3, 0.5, 1, 2} {
		synctest.Test(t, func(t *testing.T) {
			begun := time.Now()
			fast := func() float64 { return 1.1 + rate*max(0, time.Since(begun).Seconds()-20) }
			var ended *time.Time
			was := readRoom
			defer func() { readRoom, ranOut = was, false }()
			readRoom = func() room {
				takes := 4 + fast()
				if ended != nil && !ended.IsZero() {
					takes = 4
				}
				return room{free: in(max(0, 8-takes)), total: 11 * gib}
			}
			dir := t.TempDir()
			calm := followed(t, dir, 1, func() uint64 { return 4 * gib }, func() {})
			ended = followed(t, dir, 2, func() uint64 { return in(fast()) }, func() {})
			time.Sleep(time.Minute)
			synctest.Wait()
			if ended.IsZero() || !calm.IsZero() {
				t.Errorf("%.1f GB a second: the fast one ended %v, the calm one %v", rate, !ended.IsZero(), !calm.IsZero())
			}
		})
	}
}

// When the last step ended is read from the sizes. A clock that was wrong once wrote a time to come.
func TestATimeToComeIsNoEnd(t *testing.T) {
	q := &queue{dir: t.TempDir()}
	last := time.Now().Add(-2 * time.Second).Truncate(time.Second)
	b := fmt.Sprintf(`{"a":{"at":%d,"runs":[{"memory":1}]},"b":{"at":%d,"runs":[{"memory":1}]}}`, last.Unix(), last.Add(time.Hour).Unix())
	if err := os.WriteFile(filepath.Join(q.dir, "sizes.json"), []byte(b), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, _, left := q.fresh(); !left.Equal(last) {
		t.Error("the last one ended", left, "and not", last)
	}
}

// Windows gives no number for a while and several steps grow past their plan: they count each other, so that one of
// them ends in time and Windows never runs out.
func TestStepsThatGrowTogetherOnALateNumber(t *testing.T) {
	for _, c := range []struct {
		steps int
		more  float64
		gap   time.Duration
	}{{1, 3, 2 * time.Second}, {2, 2.5, 1500 * time.Millisecond}, {2, 2.5, 4 * time.Second}, {2, 2.5, 10 * time.Second}, {2, 2.5, 35 * time.Second}, {3, 1.6, 10 * time.Second}, {3, 1.6, 35 * time.Second}} {
		synctest.Test(t, func(t *testing.T) {
			begun := time.Now()
			now := func() float64 { return time.Since(begun).Seconds() }
			ends := make([]*time.Time, c.steps)
			one := func() float64 { return min(c.more, 0.3*max(0, now()-20)) }
			taken := func() (sum float64) {
				for _, e := range ends {
					if e == nil || e.IsZero() {
						sum += one()
					}
				}
				return
			}
			windows := func() float64 { return 3.3 - taken() }
			line := aLine(t, func() uint64 { return in(max(0, windows())) }, func() uint64 { return in(max(0, 5-taken())) }, func() time.Duration {
				if n := now(); n > 19.9 && n < 20.4 {
					return c.gap
				}
				return tells
			})
			was := readRoom
			t.Cleanup(func() { readRoom, ranOut = was, false })
			readRoom = func() room {
				return room{free: in(max(0, 6-taken())), total: 11 * gib, unused: in(max(0, 5-taken())), windows: line()}
			}
			dir, lowest := t.TempDir(), 9.0
			for i := range ends {
				ends[i] = followed(t, dir, int64(i+1), func() uint64 { return in(1 + one()) }, func() {})
			}
			for now() < 70 {
				time.Sleep(100 * time.Millisecond)
				lowest = min(lowest, windows())
			}
			synctest.Wait()
			if lowest < 0 {
				t.Errorf("%d steps, no number for %s: %.2f GB free in Windows at the least", c.steps, c.gap, lowest)
			}
		})
	}
}
