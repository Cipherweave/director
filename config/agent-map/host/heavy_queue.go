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
	// Unix seconds; 0 while it waits.
	Began int64 `json:"began"`
	// What it will take: the largest of its last runs, or a guess while it is not Known.
	Need    uint64  `json:"need"`
	Cores   float64 `json:"cores"`
	Seconds float64 `json:"seconds"`
	Known   bool    `json:"known"`
	// What it takes now, and the most so far. CPU in cores.
	Memory uint64  `json:"memory"`
	CPU    float64 `json:"cpu"`
	High   uint64  `json:"high"`
	// The most it may take, set when it starts.
	Limit uint64 `json:"limit"`
}

type queue struct {
	dir, key string
	file     *os.File
	me       step
	// Processor seconds of everything the step started, told by the system at its end.
	used float64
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
	q.me = step{PID: os.Getpid(), Name: short(args), Need: guess}
	q.me.Project, q.key = identity(args)
	if !q.locked(func() {
		if r, ok := q.sizes()[q.key]; ok {
			q.me.Known = true
			q.me.Need, q.me.Cores, q.me.Seconds = r.most()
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
		}
		list = append(list, s)
	}
	return list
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
func (q *queue) over(took time.Duration, good bool) {
	seconds := max(took.Seconds(), 0.01)
	q.locked(func() { q.learn(run1{q.me.High, q.used / seconds, seconds}, good) })
	q.leave()
}

// What a command took, the last five times. Its words are not kept, only their fingerprint.
type run1 struct {
	Memory  uint64  `json:"memory"`
	Cores   float64 `json:"cores"`
	Seconds float64 `json:"seconds"`
}
type size struct {
	Name string `json:"name"`
	At   int64  `json:"at"`
	Runs []run1 `json:"runs"`
}

func (s size) most() (memory uint64, cores, seconds float64) {
	for _, r := range s.Runs {
		memory, cores, seconds = max(memory, r.Memory), max(cores, r.Cores), max(seconds, r.Seconds)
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
	memory, _, seconds := s.most()
	// A run that failed may have stopped early: it can only show that the step is larger.
	if r.Memory == 0 || (!good && (!known || (r.Memory <= memory && r.Seconds <= seconds))) {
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
			rows = append(rows, map[string]any{"id": fmt.Sprint(s.Place), "pid": s.PID, "name": s.Name, "project": s.Project, "waiting": s.Began == 0, "memory": s.Memory, "need": s.plan(time.Now())})
		}
	}
	return rows
}
