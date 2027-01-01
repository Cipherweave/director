package keeper

import (
	"errors"
	"os"
	"testing"
)

func TestGroupDarwinSawDescendantMakesEmptyUncertain(t *testing.T) {
	g := &markedGroup{name: "former-darwin-family", root: os.Getpid(), known: map[int]string{}, sawDescendant: true}
	if empty, err := g.empty(); empty || !errors.Is(err, errGroupUncertain) {
		t.Fatalf("formerly observed child: empty=%v err=%v, want uncertain", empty, err)
	}
}
