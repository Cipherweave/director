package main

import (
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

// The queue is a folder: one file per step, locked by its owner for as long as that lives. The
// system lets go of a lock when a program ends, however it ends, so a killed step leaves by itself
// and nothing is left after a crash or a restart.

// step is one row of the queue, as its file holds it.
type step struct {
	Place   int64  `json:"place"`
	PID     int    `json:"pid"`
	Name    string `json:"name"`
	Project string `json:"project"`
	origin
	// Unix seconds; 0 while it waits.
	Began int64 `json:"began"`
	// What it will take: the largest of its last runs, or what is usual here while it is not Known.
	Need  uint64 `json:"need"`
	Known bool   `json:"known"`
	// What it takes now, and the most so far.
	Memory uint64 `json:"memory"`
	High   uint64 `json:"high"`
	// How much the most grew in the last minute. Not in rows of a host before 23 December 2026.
	Rise uint64 `json:"rise"`
	// What it takes in the next second beyond its plan (coming). Not in rows of an older host either.
	Fast uint64 `json:"fast"`
	// The most it may take, set when it starts.
	Limit uint64 `json:"limit"`
}

type queue struct {
	dir, key string
	file     *os.File
	me       step
	waits    watch
	// What steps never measured count as here, and may turn out to be (sizesHere).
	usual, large uint64
	careful      bool
	// It went over its limit.
	cut bool
}

func queueFolder() (string, error) {
	if own := os.Getenv("DIRECTOR_HEAVY_FOLDER"); filepath.IsAbs(own) {
		return own, nil
	}
	cache, err := os.UserCacheDir()
	return filepath.Join(cache, "director-heavy"), err
}

// join puts this command at the end of the queue.
func join(args []string) (*queue, error) {
	dir, err := queueFolder()
	if err == nil {
		err = os.MkdirAll(dir, 0o700)
	}
	if err != nil {
		return nil, err
	}
	q := &queue{dir: dir}
	q.me = step{PID: os.Getpid(), Name: short(args), origin: startedBy()}
	q.me.Project, q.key = identity(args)
	if !q.locked(func() {
		all := q.sizes()
		q.lookAround(all, readRoom().total)
		if r, ok := all[q.key]; ok {
			q.me.Known, q.me.Need = true, r.most()
		}
		q.me.Place = time.Now().UnixNano()
		for _, s := range q.steps(true) {
			q.me.Place = max(q.me.Place, s.Place+1)
		}
		q.file, err = os.OpenFile(q.path(), os.O_RDWR|os.O_CREATE|os.O_EXCL, 0o600)
		if err != nil {
			return
		}
		// A host that looks at the list can hold a new file for a moment.
		for i := 0; !tryLock(q.file); i++ {
			if i == 100 {
				err = errors.New("its file could not be locked")
				q.file.Close()
				return
			}
			time.Sleep(10 * time.Millisecond)
		}
		err = q.write()
	}) {
		return nil, errors.New("the list is in use")
	}
	return q, err
}

// lookAround says what the commands of this computer usually take. Those that end while this one waits
// count too.
func (q *queue) lookAround(all map[string]size, total uint64) {
	most := []uint64{}
	for _, s := range all {
		most = append(most, s.most())
	}
	q.usual, q.large, q.careful = sizesHere(most, total)
	if !q.me.Known {
		q.me.Need = q.usual
	}
}

func (q *queue) path() string { return filepath.Join(q.dir, fmt.Sprintf("%020d.step", q.me.Place)) }

// locked runs one short look or change that no other step may come between.
func (q *queue) locked(do func()) bool {
	f, err := os.OpenFile(filepath.Join(q.dir, "turn.lock"), os.O_RDWR|os.O_CREATE, 0o600)
	if err != nil {
		return false
	}
	defer f.Close()
	for end := time.Now().Add(5 * time.Second); !tryLock(f); time.Sleep(5 * time.Millisecond) {
		if time.Now().After(end) {
			return false
		}
	}
	do()
	return true
}

func (q *queue) write() (err error) {
	q.heed(false)
	b, err := json.Marshal(q.me)
	if err == nil {
		_, err = q.file.WriteAt(b, 0)
	}
	if err == nil {
		err = q.file.Truncate(int64(len(b)))
	}
	return err
}

// steps lists everybody who waits or runs. Only inside locked may it clean up after the dead.
func (q *queue) steps(clean bool) []step {
	list := []step{}
	names, _ := filepath.Glob(filepath.Join(q.dir, "*.step"))
	for _, name := range names {
		if q.file != nil && name == q.path() {
			list = append(list, q.me)
			continue
		}
		f, err := os.OpenFile(name, os.O_RDWR, 0)
		if err != nil {
			continue
		}
		dead := tryLock(f)
		b, _ := io.ReadAll(io.LimitReader(f, 64<<10))
		f.Close()
		if dead {
			q.lost(b)
			if clean {
				os.Remove(name)
			}
			continue
		}
		var s step
		if json.Unmarshal(b, &s) != nil || s.Place == 0 {
			if !clean {
				continue
			}
			// Somebody alive whose row cannot be read counts as running, so nothing starts beside it.
			s = step{Name: "another step", Began: time.Now().Unix(), Need: guess}
			fmt.Sscanf(filepath.Base(name), "%d.step", &s.Place)
		} else if !s.Known && q.usual > 0 {
			// An older host writes a fixed guess.
			s.Need = q.usual
		}
		list = append(list, s)
	}
	return list
}

// fresh writes my row and gives it with all others: who goes first when memory runs out is decided on
// numbers of this moment, not of a second ago. left is when the last step that was measured ended: a
// time that is still to come was written by a clock that was wrong.
func (q *queue) fresh() (me step, all []step, left time.Time) {
	if q == nil {
		return
	}
	if !q.locked(func() { q.write(); all = q.steps(false) }) {
		all = q.steps(false)
	}
	for _, s := range q.sizes() {
		if at := time.Unix(s.At, 0); at.After(left) && !at.After(time.Now()) {
			left = at
		}
	}
	return q.me, all, left
}

// inside tells whether mark is a step that runs now: then this one is a part of it.
func (q *queue) inside(mark string) bool {
	found := false
	if mark != "" {
		for _, s := range q.steps(false) {
			found = found || (s.Began > 0 && s.Place != q.me.Place && fmt.Sprint(s.Place) == mark)
		}
	}
	return found
}

func (q *queue) leave() {
	q.locked(func() {
		q.file.Close()
		os.Remove(q.path())
	})
}

// over leaves the queue and remembers what the step took.
func (q *queue) over(good bool) {
	q.locked(func() { q.learn(run1{q.me.High}, good) })
	q.leave()
}

// What a command took, the last five times. Its words are not kept, only their fingerprint.
type run1 struct {
	Memory uint64 `json:"memory"`
}
type size struct {
	Name string `json:"name"`
	At   int64  `json:"at"`
	Runs []run1 `json:"runs"`
}

func (s size) most() (memory uint64) {
	for _, r := range s.Runs {
		memory = max(memory, r.Memory)
	}
	return
}

func (q *queue) sizes() map[string]size {
	all := map[string]size{}
	b, _ := os.ReadFile(filepath.Join(q.dir, "sizes.json"))
	if json.Unmarshal(b, &all) != nil {
		return map[string]size{}
	}
	for k, s := range all {
		if len(s.Runs) == 0 {
			delete(all, k)
		}
	}
	return all
}

func (q *queue) learn(r run1, good bool) {
	all := q.sizes()
	s, known := all[q.key]
	// A run that failed may have stopped early: it can only show that the step is larger.
	if r.Memory == 0 || (!good && (!known || r.Memory <= s.most())) {
		return
	}
	s.Name, s.At, s.Runs = q.me.Name, time.Now().Unix(), append(s.Runs, r)
	s.Runs = s.Runs[max(0, len(s.Runs)-5):]
	all[q.key] = s
	if len(all) > 300 {
		keys := make([]string, 0, len(all))
		for k := range all {
			keys = append(keys, k)
		}
		sort.Slice(keys, func(a, b int) bool { return all[keys[a]].At < all[keys[b]].At })
		for _, k := range keys[:len(all)-300] {
			delete(all, k)
		}
	}
	if b, err := json.Marshal(all); err == nil {
		// Written beside it and moved, so a crash never leaves half a file.
		name := filepath.Join(q.dir, "sizes.json")
		if os.WriteFile(name+".new", b, 0o600) == nil {
			os.Rename(name+".new", name)
		}
	}
}

// identity names the project and gives the command a fingerprint. Copies of one git project are the
// same project, so a build measured in one copy is known in all.
func identity(args []string) (project, key string) {
	cwd, _ := os.Getwd()
	root := cwd
	for dir := cwd; ; dir = filepath.Dir(dir) {
		ceiling := false
		for _, boundary := range filepath.SplitList(os.Getenv("GIT_CEILING_DIRECTORIES")) {
			if dir != cwd && filepath.Clean(boundary) == dir {
				ceiling = true
			}
		}
		if ceiling {
			project = cwd
			break
		}
		if info, err := os.Stat(filepath.Join(dir, ".git")); err == nil {
			root, project = dir, dir
			if !info.IsDir() {
				b, _ := os.ReadFile(filepath.Join(dir, ".git"))
				to := filepath.ToSlash(strings.TrimSpace(strings.TrimPrefix(string(b), "gitdir:")))
				if main, _, ok := strings.Cut(to, "/.git/worktrees/"); ok && filepath.IsAbs(filepath.FromSlash(main)) {
					project = filepath.FromSlash(main)
				}
			}
			break
		}
		if filepath.Dir(dir) == dir {
			project = cwd
			break
		}
	}
	words := []string{project, strings.TrimPrefix(cwd, root)}
	for _, a := range args {
		words = append(words, strings.ReplaceAll(a, root, "."))
	}
	return project, fmt.Sprintf("%x", sha256.Sum256([]byte(strings.Join(words, "\x00"))))[:24]
}

// heavyRows is the list for the app, on the host's own line. It never waits for anybody.
func heavyRows() []map[string]any {
	rows := []map[string]any{}
	if dir, err := queueFolder(); err == nil {
		for _, s := range (&queue{dir: dir}).steps(false) {
			rows = append(rows, map[string]any{"id": fmt.Sprint(s.Place), "pid": s.PID, "name": s.Name, "project": s.Project, "owner": s.Owner, "waiting": s.Began == 0, "memory": s.Memory, "need": s.uses(time.Now())})
		}
	}
	return rows
}
