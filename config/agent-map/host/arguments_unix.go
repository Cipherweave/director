//go:build !windows

package main

import (
	"encoding/binary"
	"strings"
)

// splitArguments reads macOS's block of one process: the number of arguments, the program's path,
// zeros up to a round address, the arguments, then the environment up to an empty entry.
func splitArguments(b []byte) (args, env []string) {
	if len(b) < 5 {
		return nil, nil
	}
	count := int(binary.LittleEndian.Uint32(b))
	_, rest, _ := strings.Cut(string(b[4:]), "\x00")
	rest = strings.TrimLeft(rest, "\x00")
	for rest != "" {
		var one string
		one, rest, _ = strings.Cut(rest, "\x00")
		if len(args) < count {
			args = append(args, one)
		} else if one == "" {
			break
		} else {
			env = append(env, one)
		}
	}
	return args, env
}
