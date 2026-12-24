package main

import (
	"bytes"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"syscall"
	"time"
)

// A message of another agent goes into Claude's own inbox, the way its SendMessage does. Claude
// tells every hook where that is; the hook passes it on, and the app hands it, with each message,
// to this owner, which runs in the same system as Claude. The token is in memory only: it is never
// written to a log or a file, and no line this owner writes holds it.

const (
	inboxSocket = "CLAUDE_CODE_MESSAGING_SOCKET"
	inboxToken  = "CLAUDE_CODE_MESSAGING_TOKEN"
)

type inboxAddress struct {
	Socket string `json:"socket"`
	Token  string `json:"token"`
}

type inboxMessage struct {
	ID   string `json:"id"`
	Text string `json:"text"`
}

type inboxFrame struct {
	at  inboxAddress
	msg *inboxMessage
}

// addInbox puts the address into the chat's own events that say its permission mode. SessionStart does
// not: until the first prompt nobody knows whether Claude would hold a message there.
func addInbox(raw, event map[string]any) {
	socket := os.Getenv(inboxSocket)
	if mode, _ := raw["permission_mode"].(string); mode != "" && socket != "" && raw["agent_id"] == nil {
		at := inboxAddress{socket, os.Getenv(inboxToken)}
		if mode == "bypassPermissions" {
			// Claude would hold each message there until a person allows it: an empty address says so.
			at = inboxAddress{}
		}
		event["inbox"] = at
	}
}

// forgetInbox: the app itself may run inside a Claude, and that one's inbox is not this chat's.
func forgetInbox() {
	os.Unsetenv(inboxSocket)
	os.Unsetenv(inboxToken)
}

var inboxFrames = make(chan inboxFrame, 1024)

// inboxWriter writes what waits, in order, everything that is there in one connection.
func inboxWriter(say func([]byte)) {
	var at inboxAddress
	for frame := range inboxFrames {
		var batch []inboxMessage
		for more := true; more; {
			if frame.msg == nil {
				at = frame.at
			} else {
				batch = append(batch, *frame.msg)
			}
			select {
			case frame, more = <-inboxFrames:
			default:
				more = false
			}
		}
		if len(batch) == 0 {
			continue
		}
		err := post(at, batch)
		for _, m := range batch {
			said := map[string]any{"id": m.ID, "ok": err == nil}
			if err != nil {
				said["error"] = inboxTrouble(err)
			}
			if line, e := json.Marshal(map[string]any{"posted": said}); e == nil {
				say(line)
			}
		}
	}
}

var errNoInbox = errors.New("no inbox")

// begun: the writing broke off, so Claude may have some of it. Only a refusal before that is certain.
type begun struct{ error }

// inboxTrouble names an error without the address it holds.
func inboxTrouble(err error) string {
	var code syscall.Errno
	var half begun
	switch {
	case errors.Is(err, errNoInbox):
		return "no inbox"
	case errors.As(err, &half), errors.Is(err, os.ErrDeadlineExceeded):
		return "no answer in time"
	case errors.As(err, &code):
		return code.Error()
	}
	return "not written"
}

func inboxLines(at inboxAddress, batch []inboxMessage) ([]byte, error) {
	var out bytes.Buffer
	lines := json.NewEncoder(&out)
	lines.SetEscapeHTML(false)
	if at.Token != "" {
		if err := lines.Encode(map[string]string{"type": "auth", "token": at.Token}); err != nil {
			return nil, err
		}
	}
	for _, m := range batch {
		var b [16]byte
		if _, err := rand.Read(b[:]); err != nil {
			return nil, err
		}
		b[6], b[8] = b[6]&0x0f|0x40, b[8]&0x3f|0x80
		// Not documented: recorded from Claude's own SendMessage (2.1.357).
		if err := lines.Encode(map[string]any{
			"msgV": 1, "msg_id": fmt.Sprintf("%x-%x-%x-%x-%x", b[:4], b[4:6], b[6:8], b[8:10], b[10:]),
			"type": "user", "message": map[string]string{"role": "user", "content": m.Text}, "priority": "next",
		}); err != nil {
			return nil, err
		}
	}
	return out.Bytes(), nil
}

const inboxWait = 5 * time.Second

func post(at inboxAddress, batch []inboxMessage) error {
	if !inboxPath(at.Socket) {
		return errNoInbox
	}
	lines, err := inboxLines(at, batch)
	if err != nil {
		return err
	}
	return writeInbox(at.Socket, lines)
}
