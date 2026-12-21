package main

import (
	"encoding/json"
	"os"
	"sync"
)

// The app's answer to one call the session's owner passed on for a hook (relay_linux.go). It comes
// back on the owner's input, beside the terminal frames.
type relayReply struct {
	ID     uint64          `json:"id"`
	Ok     bool            `json:"ok"`
	Result json.RawMessage `json:"result,omitempty"`
	Error  string          `json:"error,omitempty"`
}

// Set by the relay, when there is one: where the app's answers go, and what ends it.
var relayReplies func(relayReply)
var relayEnded func()

// errMu keeps every line this helper writes on its error output whole: the app reads them one by
// one, and a long call line must never be cut by a status line written at the same moment.
var errMu sync.Mutex

func errLine(b []byte) {
	errMu.Lock()
	defer errMu.Unlock()
	os.Stderr.Write(append(append([]byte{}, b...), '\n'))
}
