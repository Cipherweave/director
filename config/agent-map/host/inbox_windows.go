package main

import (
	"os"
	"strings"
	"time"
)

func inboxPath(path string) bool { return strings.HasPrefix(path, `\\.\pipe\`) }

// A pipe opened as a file has no time limit of its own.
func writeInbox(path string, lines []byte) error {
	done := make(chan error, 1)
	go func() {
		c, err := connect(path)
		if err != nil {
			done <- err
			return
		}
		defer c.Close()
		if _, err = c.Write(lines); err != nil {
			done <- begun{err}
			return
		}
		if file, ok := c.(*os.File); ok {
			// Returns once Claude has read all of it.
			file.Sync()
		}
		done <- nil
	}()
	select {
	case err := <-done:
		return err
	case <-time.After(inboxWait):
		return os.ErrDeadlineExceeded
	}
}
