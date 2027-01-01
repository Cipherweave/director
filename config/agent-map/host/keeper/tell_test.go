package keeper

import (
	"bytes"
	"encoding/json"
	"os"
	"testing"
	"time"
)

// The app's own test reads the same file (src/shared/agent-map/keeper.test.ts).
func TestTellSample(t *testing.T) {
	at := time.UnixMilli(1798659660000)
	waits := Row{ID: "b2", Kind: Agent, Side: Ubuntu, Name: "Birch", Owner: "o2", State: Waiting, Since: at.Add(-time.Second), Short: Physical, Expected: Memory{Local: 300 * MB}}
	runs := Row{ID: "a1", Kind: Build, Side: Windows, Name: "vitest", Owner: "o1", State: Running, Since: at.Add(-time.Minute), Held: Memory{Physical: 200 * MB, Commit: 260 * MB}, Checked: true, Keeper: Process{PID: 7, Birth: "9"}}
	got, err := json.MarshalIndent(map[string]any{
		"tell": TellOf(waits),
		"list": ListOf(at, []Seen{{Row: runs, Alive: true}, {Row: waits, Alive: true}, {Row: Row{ID: "c3"}, Unsure: true}},
			Reading{At: time.Unix(5, 0), Free: Memory{Physical: 900 * MB, Commit: 3000 * MB, Local: 5000 * MB}, Total: Memory{Physical: 16000 * MB, Commit: 24000 * MB, Local: 12000 * MB}}),
	}, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	want, err := os.ReadFile("testdata/tell.json")
	if err != nil || !bytes.Equal(append(got, '\n'), want) {
		t.Fatalf("testdata/tell.json is not this (%v):\n%s", err, got)
	}
}

// The number of further agents is the answer of the rule itself, never a second calculation.
func TestTellRoom(t *testing.T) {
	size := uint64(EstimateCodex)
	total := Memory{Physical: 64000 * MB, Commit: 64000 * MB, Local: 64000 * MB}
	free := func(n uint64) Memory {
		f := KeepFree + n*size + size/2
		return Memory{Physical: f, Commit: f, Local: f}
	}
	room := func(rows []Seen, r Reading, sides ...Side) map[Side]int {
		return ListOf(time.UnixMilli(1), rows, r, sides...).Room
	}
	if got := room(nil, Reading{Free: free(3), Total: total}, Windows, Ubuntu); got[Windows] != 3 || got[Ubuntu] != 3 || len(got) != 2 {
		t.Fatalf("room for three: %v", got)
	}
	starting := Seen{Row: Row{ID: "s", Kind: Agent, Side: Windows, State: Starting, Checked: true, Expected: Memory{Physical: size, Commit: size}}, Alive: true}
	if got := room([]Seen{starting}, Reading{Free: free(3), Total: total}, Windows); got[Windows] != 2 {
		t.Fatalf("one that is starting takes its place: %v", got)
	}
	if got := room(nil, Reading{Free: Memory{Local: KeepFree}, Total: total}, Unix); got[Unix] != 0 || len(got) != 1 {
		t.Fatalf("a full computer is a known zero: %v", got)
	}
	if got := room(nil, Reading{Free: free(500), Total: Memory{Local: 1 << 50}}, Unix); got[Unix] != roomMost {
		t.Fatalf("the count has an end: %v", got)
	}
	for name, got := range map[string]map[Side]int{
		"no reading": room(nil, Reading{Total: total}, Windows),
		"one unsure": room([]Seen{{Row: Row{ID: "u"}, Unsure: true}}, Reading{Free: free(3), Total: total}, Windows),
		"no side":    room(nil, Reading{Free: free(3), Total: total}),
	} {
		if len(got) != 0 {
			t.Errorf("%s: unknown must stay out, got %v", name, got)
		}
	}
}

func TestTellRoomReservesEarlierRequest(t *testing.T) {
	free := KeepFree + uint64(EstimateCodex)
	r := Reading{Free: Memory{Physical: free, Commit: free, Local: free},
		Total: Memory{Physical: free, Commit: free, Local: free}}
	rows := []Seen{{Alive: true, Row: Row{ID: "earlier", Side: Ubuntu, Kind: Build,
		State: Waiting, Expected: Memory{Local: uint64(EstimateBuild)}}}}
	for _, side := range []Side{Windows, Ubuntu} {
		if got := ListOf(time.Now(), rows, r, side).Room[side]; got != 0 {
			t.Errorf("%s: room after the earlier build = %d, want 0", side, got)
		}
	}
}

func TestTellRoomHonorsQueueBypassBound(t *testing.T) {
	at := time.Unix(20, 0)
	free := KeepFree + uint64(EstimateCodex)
	r := Reading{At: at, Free: Memory{Local: free}, Total: Memory{Local: 8000 * MB}}
	older := Row{ID: "old", Side: Unix, State: Waiting, Asked: at.Add(-queueBypassFor), Wrote: at, Expected: Memory{Local: 2000 * MB}}
	if got := ListOf(time.Now(), []Seen{{Row: older, Alive: true}}, r, Unix).Room[Unix]; got != 0 {
		t.Fatalf("advertised %d new starts while capacity is reserved for the older job", got)
	}
}
