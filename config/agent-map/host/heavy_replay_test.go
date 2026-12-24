package main

import (
	"bufio"
	"encoding/json"
	"fmt"
	"os"
	"slices"
	"strconv"
	"testing"
	"time"
)

// A replay of half an hour measured on a real computer: DIRECTOR_LINE_SAMPLES is the file with one
// look every five seconds, DIRECTOR_LINE_SIZES the sizes.json of that computer. Both hold names of
// projects and stay outside; this prints only letters and numbers. Without them it does nothing.
//
// Each step that waited is started at the first look where the rule lets it. From then on its own
// later course (what it took so many seconds after its real start) is taken from the free memory,
// and what it took in reality is given back. What a replay cannot know: a job that waited would have
// been faster or slower beside others, the ones after it could have started earlier too, and what
// the agents did with the time.
func TestReplayOfARealHalfHour(t *testing.T) {
	name := os.Getenv("DIRECTOR_LINE_SAMPLES")
	if name == "" {
		t.Skip("no samples")
	}
	type look struct {
		T              float64
		Avail, MemFree uint64
		Win            []uint64
		Steps          []struct {
			step
			Alive bool
		}
	}
	file, err := os.Open(name)
	if err != nil {
		t.Fatal(err)
	}
	defer file.Close()
	looks := []look{}
	lines := bufio.NewScanner(file)
	lines.Buffer(nil, 1<<20)
	for lines.Scan() {
		var l look
		if json.Unmarshal(lines.Bytes(), &l) == nil {
			looks = append(looks, l)
		}
	}
	first, total := int64(looks[0].T), uint64(11<<30)
	if own, err := strconv.ParseUint(os.Getenv("DIRECTOR_LINE_TOTAL_MB"), 10, 32); err == nil {
		total = own << 20
	}
	seen := []uint64{}
	b, _ := os.ReadFile(os.Getenv("DIRECTOR_LINE_SIZES"))
	all := map[string]size{}
	json.Unmarshal(b, &all)
	for _, s := range all {
		if s.At < first {
			seen = append(seen, s.most())
		}
	}
	usual, large, careful := sizesHere(seen, total)
	fmt.Printf("%d commands measured: usual %s, large %s\n", len(seen), gb(usual), gb(large))

	// The course of each step by its age, in looks of five seconds.
	type course struct {
		step
		began, left     int64
		memory, high    []uint64
		fake            int64
		ended, neverRan bool
	}
	courses, order := map[int64]*course{}, []int64{}
	for _, l := range looks {
		for _, s := range l.Steps {
			if !s.Alive {
				continue
			}
			c := courses[s.Place]
			if c == nil {
				c = &course{step: s.step}
				courses[s.Place], order = c, append(order, s.Place)
			}
			c.left = int64(l.T)
			if s.Began > 0 {
				c.began = s.Began
				c.memory, c.high = append(c.memory, s.Memory), append(c.high, s.High)
			}
		}
	}
	slices.Sort(order)
	for _, old := range []bool{true, false} {
		for _, c := range courses {
			c.fake = 0
			if c.began > 0 && c.Place/1e9 < first {
				c.fake = c.began
			}
		}
		lowest, lowestWin := total, uint64(1)<<40
		running, seconds := 0, 0
		for _, l := range looks {
			now := time.Unix(int64(l.T), 0)
			delta := int64(0)
			rows := []step{}
			for _, place := range order {
				c := courses[place]
				if place/1e9 > now.Unix() || (c.began == 0 && now.Unix() > c.left) {
					continue
				}
				// Where its measured course begins: for those that ran before the first look, their age then.
				from := max(c.began, first)
				if c.began > 0 && now.Unix() >= c.began && now.Unix() <= c.left {
					if i := int(now.Unix()-from) / 5; i < len(c.memory) {
						delta -= int64(c.memory[i])
					}
				}
				s := c.step
				s.Began, s.Memory, s.High, s.Rise = 0, 0, 0, 0
				if c.fake > 0 {
					i := int(now.Unix()-max(c.fake, first)) / 5
					if i >= len(c.memory) {
						continue
					}
					s.Began, s.Memory, s.High = c.fake, c.memory[i], c.high[i]
					s.Rise = s.High - c.high[max(i-12, 0)]
					delta += int64(s.Memory)
				}
				if !s.Known {
					if s.Need = guess; !old {
						s.Need = usual
					}
				}
				rows = append(rows, s)
			}
			free := uint64(max(int64(l.Avail)-delta, 0))
			held := l.Avail - min(l.Avail, l.MemFree)
			r := room{free: free, total: total, large: large, careful: careful}
			if len(l.Win) == 2 {
				win := l.Win[1]
				if delta > 0 {
					win -= min(win, uint64(delta)-min(uint64(delta), held))
					held -= min(held, uint64(delta))
				}
				r.held, r.windows = held, &said{free: win, at: time.Now()}
				lowestWin = min(lowestWin, win)
			}
			lowest = min(lowest, free)
			for i, s := range rows {
				if s.Began > 0 {
					running++
					continue
				}
				start := false
				// The replay's clock, not this one's.
				shift := time.Since(now)
				moved := slices.Clone(rows)
				for k := range moved {
					moved[k].Place += shift.Nanoseconds()
					if moved[k].Began > 0 {
						moved[k].Began += int64(shift.Seconds())
					}
				}
				if old {
					start = turnBefore(moved[i], moved, r, func() uint64 { return r.windows.free }, 0, time.Now())
				} else {
					start = turn(moved[i], moved, r, 0).start
				}
				if start {
					c := courses[s.Place]
					c.fake = now.Unix()
					rows[i].Began = c.fake
					if c.began == 0 {
						// It gave up in reality, so nobody knows its course: the usual size for five minutes.
						c.memory = slices.Repeat([]uint64{usual}, 60)
						c.high = c.memory
					}
				}
			}
			seconds += 5
		}
		fmt.Printf("%s: %.2f at once, lowest free %s, in Windows %s\n", map[bool]string{true: "old", false: "new"}[old], float64(running)*5/float64(seconds), gb(lowest), gb(lowestWin))
		for i, place := range order {
			c := courses[place]
			if place/1e9 < first && c.began > 0 {
				continue
			}
			real, then := "never", "never"
			if c.began > 0 {
				real = fmt.Sprintf("%d s", c.began-place/1e9)
			}
			if c.fake > 0 {
				then = fmt.Sprintf("%d s", max(0, c.fake-max(place/1e9, first)))
			}
			fmt.Printf("  %c: waited %s in reality, %s by this rule\n", 'A'+i, real, then)
			if c.began == 0 {
				c.memory, c.high = nil, nil
			}
		}
	}
}
