package main

import "testing"

func TestOnlyTheHookItselfIsTheWaiter(t *testing.T) {
	for _, args := range [][]string{
		{"/bin/sh", "-c", "director --director-hook wait"},
		{"/opt/x/director", "--director-hook", "wait"},
	} {
		if !isWaiter(args) {
			t.Error("not seen as the waiter:", args)
		}
	}
	for _, args := range [][]string{
		{"/bin/sh", "-c", "sleep 999; director --director-hook wait"},
		{"python3", "job.py", "--director-hook wait"},
		{"other", "--director-hook", "wait"},
	} {
		if isWaiter(args) {
			t.Error("hidden as the waiter:", args)
		}
	}
}
