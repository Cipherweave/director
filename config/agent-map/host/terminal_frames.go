package main

import (
	"bufio"
	"bytes"
	"encoding/json"
	"io"
	"os"
	"time"
)

type terminalFrame struct {
	Data string
	// The program went on in another conversation (/clear): the lock goes with it.
	Chat       string `json:"chat"`
	Rows, Cols uint16
	// The app's answer to a call a hook made through this owner (relay_linux.go).
	Reply *relayReply `json:"reply"`
	// Where Claude's own inbox is, and a message for it (inbox.go).
	Inbox   *inboxAddress `json:"inbox"`
	Message *inboxMessage `json:"message"`
}

var frames = make(chan terminalFrame, 1)
var first terminalFrame

func initialSize(mode string) (uint16, uint16) {
	if mode == "pty" {
		return 150, 90
	}
	go inboxWriter(errLine)
	go func() {
		defer close(frames)
		defer func() {
			if relayEnded != nil {
				relayEnded()
			}
		}()
		dec := json.NewDecoder(os.Stdin)
		for {
			var frame terminalFrame
			if dec.Decode(&frame) != nil {
				return
			}
			if frame.Reply != nil {
				if relayReplies != nil {
					relayReplies(*frame.Reply)
				}
				continue
			}
			if frame.Inbox != nil {
				inboxFrames <- inboxFrame{at: *frame.Inbox}
				continue
			}
			if frame.Message != nil {
				inboxFrames <- inboxFrame{msg: frame.Message}
				continue
			}
			if frame.Chat != "" {
				if path, at := chatLock([]string{"", "--resume", frame.Chat}); path != "" {
					moveLock(at)
				}
				continue
			}
			frames <- frame
		}
	}()
	// A background session may have no visible terminal to measure.
	select {
	case first = <-frames:
		if first.Rows > 0 && first.Cols > 0 && first.Rows <= 600 && first.Cols <= 600 {
			return first.Cols, first.Rows
		}
	case <-time.After(1500 * time.Millisecond):
	}
	return 80, 24
}

func forward(input *os.File, mode string, resize func(uint16, uint16) error) <-chan struct{} {
	done := make(chan struct{})
	go func() {
		if mode == "shell" || mode == "interactive" {
			if first.Data != "" {
				io.WriteString(input, first.Data)
			}
			for frame := range frames {
				if frame.Rows > 0 && frame.Cols > 0 {
					resize(frame.Rows, frame.Cols)
				}
				if len(frame.Data) > 0 {
					if _, err := io.WriteString(input, frame.Data); err != nil {
						break
					}
				}
			}
		} else {
			if relayReplies == nil {
				io.Copy(input, os.Stdin)
			} else {
				messages(input, os.Stdin)
			}
		}
		input.Close()
		if mode != "list" && mode != "auth" {
			close(done)
		}
	}()
	return done
}

// messages passes the app's lines on to a program with its own app interface, and keeps back the
// answers to its hooks, which the app writes between them.
func messages(program io.Writer, app io.Reader) {
	defer relayEnded()
	lines := bufio.NewReader(app)
	for {
		line, err := lines.ReadBytes('\n')
		var frame terminalFrame
		if bytes.HasPrefix(line, []byte(`{"reply":{`)) && json.Unmarshal(line, &frame) == nil && frame.Reply != nil {
			relayReplies(*frame.Reply)
		} else if _, failed := program.Write(line); failed != nil {
			return
		}
		if err != nil {
			return
		}
	}
}
