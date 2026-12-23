//go:build !windows

package main

import (
	"slices"
	"testing"
)

func TestMacArgumentsAndEnvironmentStayApart(t *testing.T) {
	block := "\x03\x00\x00\x00/opt/tool/bin/codex\x00\x00\x00\x00\x00codex\x00\x00two words\x00HOME=/Users/a\x00DIRECTOR_CALLER=t\x00\x00ptr_munge=\x00"
	args, env := splitArguments([]byte(block))
	if !slices.Equal(args, []string{"codex", "", "two words"}) || !slices.Equal(env, []string{"HOME=/Users/a", "DIRECTOR_CALLER=t"}) {
		t.Errorf("%q %q", args, env)
	}
	for _, short := range []string{"", "\x01", "\x02\x00\x00\x00", "\x02\x00\x00\x00/bin/x"} {
		if args, env := splitArguments([]byte(short)); len(args)+len(env) > 0 {
			t.Errorf("%q gave %q %q", short, args, env)
		}
	}
}
