package keeper

import (
	"os"
	"testing"
)

// While a chat opens its link to Windows again its row is away or without an owner: its jobs go on.
func TestRunRequesterWithoutRowLivesWithItsKeeper(t *testing.T) {
	birth, err := folderBirth(os.Getpid())
	if err != nil {
		t.Fatal(err)
	}
	s, k := newRunSim(t)
	mine := Process{PID: os.Getpid(), Birth: birth}
	chat := Row{ID: "chat", Kind: Agent, Side: Ubuntu, State: Running, Keeper: mine}
	j := runJob{k: k, requester: chat}
	for _, tc := range []struct {
		name string
		seen *Seen
		gone bool
	}{
		{"row away", nil, false}, {"row without owner", &Seen{Row: chat}, false}, {"open", &Seen{Alive: true, Row: chat}, false},
		{"ending", &Seen{Alive: true, Row: Row{ID: "chat", State: Stopping, Keeper: mine}}, true},
	} {
		if delete(s.rows, "chat"); tc.seen != nil {
			s.rows["chat"] = *tc.seen
		}
		if got := j.requesterGone(); got != tc.gone {
			t.Errorf("%s: gone %v", tc.name, got)
		}
	}
	delete(s.rows, "chat")
	j.requester.Keeper.Birth = "another"
	if !j.requesterGone() {
		t.Error("a keeper that ended counts as open")
	}
}
