package main

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"sync/atomic"
	"time"
)

// Whose step it is, and what the app is told once it ended with nobody waiting for it: a file beside
// the queue's own, <place>.end. A step whose waiting program still lives leaves none, because the
// chat that started it sees the end by itself.

// origin is the part of a step's file about who started it.
type origin struct {
	Owner string `json:"owner,omitempty"`
	// The file its output goes to, if it is one.
	Log string `json:"log,omitempty"`
	// Nobody waits for it any more.
	Alone bool `json:"alone,omitempty"`
}

type ending struct {
	ID     string `json:"id"`
	Name   string `json:"name"`
	Owner  string `json:"owner"`
	Passed bool   `json:"passed"`
	// Unix milliseconds.
	At  int64  `json:"at"`
	Log string `json:"log,omitempty"`
}

// How long an ending is kept for an app that is closed, and how long a running one hears it.
const (
	endingKept = 7 * 24 * time.Hour
	endingNew  = time.Minute
	endingMost = 100
)

var began = time.Now()

// owner says which chat started this command. Every chat hands its commands a word of its own, and
// that word opens the chat: only its fingerprint is written down. Empty when no chat started it.
func owner() string {
	word := os.Getenv("DIRECTOR_CALLER")
	if word == "" {
		return ""
	}
	return fmt.Sprintf("%x", sha256.Sum256([]byte(word)))[:24]
}

func startedBy() origin {
	if o := owner(); o != "" {
		return origin{Owner: o, Log: ownLog()}
	}
	return origin{}
}

// link is one program between a step and the chat that waits for it.
type link struct {
	pid   int
	birth uint64
}

type watch struct {
	links   []link
	looked  bool
	gone    time.Time
	stopped atomic.Bool
}

// stopping: this step was told to stop. When a chat closes, everything of it is told at once and the
// waiting program may be gone first: from now on that says nothing.
func (q *queue) stopping() {
	if q != nil {
		q.waits.stopped.Store(true)
	}
}

// A closing chat ends its programs from the top down, within a second or so. A waiting program that
// is gone for longer than this was closed by itself.
const closing = 1500 * time.Millisecond

// heed looks whether somebody still waits for this step. over: the step ended by itself.
func (q *queue) heed(over bool) {
	if q.me.Owner == "" || q.me.Alone || q.waits.stopped.Load() {
		return
	}
	if !q.waits.looked {
		q.waits.looked = true
		q.waits.links, q.me.Alone = above()
		return
	}
	if q.waits.gone.IsZero() && slices.ContainsFunc(q.waits.links, func(l link) bool {
		at, ok := birth(l.pid)
		return !ok || at != l.birth
	}) {
		q.waits.gone = time.Now()
	}
	q.me.Alone = !q.waits.gone.IsZero() && (over || time.Since(q.waits.gone) > closing)
}

// ended writes the ending down. To be called before the step's file is let go.
func (q *queue) ended(passed bool) {
	q.heed(true)
	q.leaves(q.me, passed)
}

// lost does it for a step that was killed: what its file still says is all there is.
func (q *queue) lost(file []byte) {
	var s step
	if json.Unmarshal(file, &s) == nil && s.Began > 0 {
		q.leaves(s, false)
	}
}

func (q *queue) leaves(s step, passed bool) {
	if s.Owner == "" || !s.Alone {
		return
	}
	name := filepath.Join(q.dir, fmt.Sprintf("%020d.end", s.Place))
	if _, err := os.Stat(name); err == nil {
		return
	}
	b, err := json.Marshal(ending{fmt.Sprint(s.Place), s.Name, s.Owner, passed, time.Now().UnixMilli(), s.Log})
	if err != nil {
		return
	}
	// Written beside it and moved: nobody reads half of it. Two that find it write the same.
	part := fmt.Sprintf("%s.%d", name, os.Getpid())
	if err = os.WriteFile(part, b, 0o600); err == nil {
		err = os.Rename(part, name)
	}
	if err != nil {
		os.Remove(part)
	}
}

// heavyEnded is the list of endings for the app, the oldest first. An app that was closed has not
// heard them, so a new host begins with all that are kept. The app tells each one once.
func heavyEnded() []ending {
	dir, err := queueFolder()
	if err != nil {
		return nil
	}
	list := []ending{}
	names, _ := filepath.Glob(filepath.Join(dir, "*.end"))
	for _, name := range names {
		info, err := os.Stat(name)
		if err != nil {
			continue
		}
		age := time.Since(info.ModTime())
		if age > endingKept {
			// Not while the file of the killed step is there: it would be found once more.
			if _, err := os.Stat(name[:len(name)-len(".end")] + ".step"); err != nil {
				os.Remove(name)
			}
			continue
		}
		if age > endingNew && time.Since(began) > endingNew {
			continue
		}
		var e ending
		if b, err := os.ReadFile(name); err == nil && json.Unmarshal(b, &e) == nil && e.ID != "" {
			list = append(list, e)
		}
	}
	return list[max(0, len(list)-endingMost):]
}
