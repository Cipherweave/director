package main

import (
	"errors"
	"net"
)

// Windows programs reach the app's pipe directly: no relay.
func dialRelay() (net.Conn, error) { return nil, errors.New("no relay on Windows") }
func relayFallback(string, error)  {}
