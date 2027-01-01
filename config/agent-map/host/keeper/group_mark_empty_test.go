//go:build linux || darwin

package keeper

import (
	"errors"
	"testing"
)

// The programs of the group that were seen have ended. Only one that could not be read leaves a doubt.
func TestGroupMarkedEmptyIsUncertainOnlyWhenUnread(t *testing.T) {
	for _, unread := range []bool{false, true} {
		g := &markedGroup{name: "former-family", known: map[int]string{}, sawDescendant: true, unread: unread}
		empty, err := g.empty()
		if empty == unread || errors.Is(err, errGroupUncertain) != unread || (!unread && err != nil) {
			t.Errorf("unread=%v: empty=%v err=%v", unread, empty, err)
		}
	}
}
