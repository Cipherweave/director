package main

import (
	"crypto/sha256"
	"director/host/keeper"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"slices"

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

type ending = keeper.Ending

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

func linksGone(links []link) bool {
	return slices.ContainsFunc(links, func(l link) bool { at, ok := birth(l.pid); return !ok || at != l.birth })
}
func queueFolder() (string, error) {
	if own := os.Getenv("DIRECTOR_HEAVY_FOLDER"); filepath.IsAbs(own) {
		return own, nil
	}
	cache, err := os.UserCacheDir()
	return filepath.Join(cache, "director-heavy"), err
}
func writeEnding(e ending) {
	dir, err := queueFolder()
	if err != nil || os.MkdirAll(dir, 0700) != nil {
		return
	}
	e.At = time.Now().UnixMilli()
	name := filepath.Join(dir, e.ID+".end")
	if _, err := os.Stat(name); err == nil {
		return
	}
	b, err := json.Marshal(e)
	if err != nil {
		return
	}
	part, err := os.CreateTemp(dir, ".ending-")
	if err != nil {
		return
	}
	defer os.Remove(part.Name())
	_, err = part.Write(b)
	if part.Close() == nil && err == nil {
		_ = os.Rename(part.Name(), name)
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

func lostEnding(row keeper.Row) {
	if row.Kind == keeper.Build && row.Owner != "" {
		writeEnding(ending{ID: row.ID, Name: row.Name, Owner: row.Owner, Log: row.Log, End: "lost"})
	}
}
