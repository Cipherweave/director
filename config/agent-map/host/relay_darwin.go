package main

import (
	"errors"
	"net"
)

// The hook relay and the guest session exist only for Ubuntu on Windows.
type hookRelay struct{}

func (*hookRelay) end()            {}
func openRelay() *hookRelay        { return nil }
func dialRelay() (net.Conn, error) { return nil, errors.New("no relay on macOS") }
func relayFallback(string, error)  {}
func guest(*[]string) bool         { return false }
