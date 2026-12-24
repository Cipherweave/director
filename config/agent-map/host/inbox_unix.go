//go:build !windows

package main

import (
	"io"
	"net"
	"path/filepath"
	"time"
)

func inboxPath(path string) bool { return filepath.IsAbs(path) }

func writeInbox(path string, lines []byte) error {
	c, err := net.DialTimeout("unix", path, inboxWait)
	if err != nil {
		return err
	}
	defer c.Close()
	c.SetDeadline(time.Now().Add(inboxWait))
	if _, err := c.Write(lines); err != nil {
		return begun{err}
	}
	// Claude looks up who wrote to it: this end stays until it has read all, or for a moment.
	c.(*net.UnixConn).CloseWrite()
	c.SetReadDeadline(time.Now().Add(400 * time.Millisecond))
	io.Copy(io.Discard, c)
	return nil
}
