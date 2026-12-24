package main

import (
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

// Heavy steps (a build, a long test, a window) run side by side while memory carries them: `director orchestration heavy -- <command>`.
// It needs no running app. Who waits and who runs is in a folder of the user (heavy_queue.go), what
// may run at the same time is decided in heavy_fit.go. The command keeps its input, output and exit code.

const heavyUse = `Use: director orchestration heavy -- <command>
Several commands at once: director orchestration heavy -- bash -c "npm ci && npm run build"`

// turnMark tells a heavy step inside another one that it already has its turn.
const turnMark = "DIRECTOR_HEAVY_TURN"

func heavy(args []string) int {
	if len(args) < 2 || args[0] != "--" {
		fmt.Fprintln(os.Stderr, heavyUse)
		return 2
	}
	args = args[1:]
	// Looked up before waiting, so that a wrong name does not wait for its turn first.
	path, err := exec.LookPath(args[0])
	if err != nil {
		if errors.Is(err, os.ErrPermission) {
			fmt.Fprintf(os.Stderr, "%s may not be run.\n", args[0])
			return 126
		}
		fmt.Fprintf(os.Stderr, "%s was not found.\n%s\n", args[0], heavyUse)
		return 127
	}
	q, err := join(args)
	if err != nil {
		fmt.Fprintln(os.Stderr, "This step could not be put in the queue, so it starts now:", err)
		return runStep(path, args, nil, stepLimit(readRoom()))
	}
	if q.inside(os.Getenv(turnMark)) {
		q.leave()
		return runStep(path, args, nil, 0) // The limit of the step around it holds for it too.
	}
	q.wait()
	os.Setenv(turnMark, fmt.Sprint(q.me.Place))
	code := runStep(path, args, q, q.me.Limit)
	q.ended(code == 0)
	q.over(code == 0 || q.cut)
	return code
}

// wait returns when it is this step's turn, and says its place each time that changes.
func (q *queue) wait() {
	queued, told := time.Now(), ""
	var free time.Time
	for {
		now := readRoom()
		var v verdict
		looked := q.locked(func() {
			q.lookAround(q.sizes(), now.total)
			now.large, now.careful = q.large, q.careful
			all := q.steps(true)
			if running(all) > 0 {
				free = time.Time{}
			} else if free.IsZero() {
				free = time.Now()
			}
			alone := time.Duration(0)
			if !free.IsZero() {
				alone = time.Since(free)
			}
			if v = turn(q.me, all, now, alone); v.start {
				q.me.Began = time.Now().Unix()
				q.me.Limit = stepLimit(now)
				q.write()
			}
		})
		if looked && v.start {
			if told != "" {
				fmt.Fprintf(os.Stderr, "Started after waiting %s.\n", spell(time.Since(queued)))
			}
			return
		}
		// A new line only when something changed: an agent pays for every line it reads. And none while the
		// line to Windows is only being opened.
		if looked && v.key != told && !(now.silent() && time.Since(queued) < mute) {
			told = v.key
			fmt.Fprintln(os.Stderr, v.text)
		}
		time.Sleep(250 * time.Millisecond)
	}
}

type sizeAt struct {
	at   time.Time
	high uint64
}

// follow measures the running step until stop is closed. use gives its memory now, what of it was
// pushed out to swap. over is called once, when that is more than the limit, or when memory runs out
// at two looks in a row and it is this step's turn to go. Without a queue it only does that.
func (q *queue) follow(stop <-chan struct{}, limit uint64, use func() (uint64, uint64), over func()) {
	written, pause := time.Time{}, 50*time.Millisecond
	var g guard
	// The most it had taken at each look of the last minute.
	var last []sizeAt
	for {
		select {
		case <-stop:
			return
		case <-time.After(pause):
		}
		at := time.Now()
		memory, swapped := use()
		// Looking may take a twentieth of the time at most. The lock of the list can take seconds without any
		// work here: that is no looking.
		pause = max(looks, 20*time.Since(at))
		if q != nil {
			q.me.Memory = memory
			// Swapped out memory is part of its size and may come back, but it is not in use now.
			q.me.High = max(q.me.High, memory+swapped)
			last = append(last, sizeAt{at, q.me.High})
			for at.Sub(last[0].at) > time.Minute {
				last = last[1:]
			}
			q.me.Rise = q.me.High - last[0].high
			if time.Since(written) > time.Second {
				written = time.Now()
				q.locked(func() { q.write() })
			}
		}
		if limit > 0 && memory > limit {
			over()
			return
		}
		r, more := room{}, uint64(0)
		past := limit > 0 && (q == nil || memory > q.me.Need)
		if past {
			r = readRoom()
			if q != nil && r.windows != nil {
				r.mine = q.me.High - highBefore(last, r.windows.age())
				if r.windows.age() > 2*tells {
					// The number is late: the others grew since then too.
					for _, o := range q.steps(false) {
						if o.Began > 0 && o.Place != q.me.Place {
							r.mine += o.Rise
						}
					}
				}
			}
		}
		if q != nil {
			if past {
				more = coming(last, q.me.Need, r.reserve())
			}
			q.me.Fast = more
		}
		if !past || !r.out(more) {
			g = guard{}
		} else if me, all, left := q.fresh(); g.goes(me, all, left, r.tooFast(more), time.Now()) {
			ranOut = true
			over()
			// Its row keeps what it held until it is gone, so that the next one sees it leave.
			return
		}
	}
}

// short is what others see of a command: its program and one plain word after it. Never more,
// because the rest of a command can hold a password.
func short(args []string) string {
	name := strings.TrimSuffix(strings.ToLower(filepath.Base(args[0])), ".exe")
	if len(args) > 1 && len(args[1]) <= 20 && strings.Trim(args[1], "abcdefghijklmnopqrstuvwxyz:-") == "" && args[1][0] != '-' {
		name += " " + args[1]
	}
	return head(strings.ToValidUTF8(strings.Map(func(r rune) rune {
		if r < 32 || r == 127 {
			return -1
		}
		return r
	}, name), ""), 60)
}

func spell(d time.Duration) string {
	if d < time.Minute {
		return fmt.Sprintf("%d s", int(d.Seconds()))
	}
	return fmt.Sprintf("%d min", int(d.Minutes()))
}

func gb(n uint64) string { return fmt.Sprintf("%.1f GB", float64(n)/(1<<30)) }
