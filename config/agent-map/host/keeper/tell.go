package keeper

import (
	"strconv"
	"time"
)

// Tell is what the owner of one chat says about its own start, at each change (MOVE.md).
type Tell struct {
	State State  `json:"state"`
	Short Limit  `json:"short,omitempty"`
	Since Millis `json:"since"`
	Note  string `json:"note,omitempty"`
	// Checked is false where nobody could be asked and the person had opened it by hand.
	Checked bool `json:"checked"`
}

// List is what the one reader of the app says each second. A limit nobody could read is not in Free.
type List struct {
	At    Millis `json:"at"`
	Free  Memory `json:"free"`
	Total Memory `json:"total"`
	Rows  []Line `json:"rows"`
	// Room is how many more agents would start now, on each side of this computer: asked of the same
	// rule that lets them start. A side that cannot be answered is not in it.
	Room    map[Side]int `json:"room,omitempty"`
	Endings []Ending     `json:"heavyEnded,omitempty"`
}

// Ending retains the build receipt consumed by the owner's pane.
type Ending struct {
	ID     string `json:"id"`
	Name   string `json:"name"`
	Owner  string `json:"owner"`
	Passed bool   `json:"passed"`
	At     int64  `json:"at"`
	Log    string `json:"log,omitempty"`
	End    string `json:"end,omitempty"`
}

// roomMost ends the count: nobody needs to know more.
const roomMost = 20

func roomOf(rules Rules, side Side, rows []Seen, reserved queueReservations, r Reading) (int, bool) {
	size := uint64(EstimateCodex) // the larger of the two programs: a promise that holds for both
	expected := Memory{}
	for _, limit := range ruleLimits {
		if ruleApplies(side, limit) {
			expected[limit] = size
		}
	}
	all := append([]Seen(nil), rows...)
	for n := 0; n < roomMost; n++ {
		row := Row{ID: "room-" + strconv.Itoa(n), Kind: Agent, Side: side, State: Waiting, Expected: expected}
		answer := rules.Decide(row, all, r)
		if answer.Missing {
			return 0, false
		}
		if !answer.Yes || reserved.blocks(row, all, r) {
			return n, true
		}
		row.State, row.Checked = Starting, true
		all = append(all, Seen{Row: row, Alive: true})
	}
	return roomMost, true
}

// Reserve the places the queue gets before any new request arrives.
func roomAfterQueue(rows []Seen, r Reading) ([]Seen, queueReservations) {
	reserved := make(queueReservations)
	all := append([]Seen(nil), rows...)
	rules := MemoryRules{}
	positions := make(map[string]int, len(all))
	for i := range all {
		positions[all[i].Row.ID] = i
	}
	for _, seen := range ruleWaiting(rows) {
		ask := seen.Row
		answer := rules.Decide(ask, all, r)
		if answer.Yes && !reserved.blocks(ask, all, r) {
			row := &all[positions[ask.ID]].Row
			row.State, row.Checked = Starting, true
		} else {
			reserved.add(seen, answer, r)
		}
	}
	return all, reserved
}

// Line is one row for the map. Unsure rows have only their id.
type Line struct {
	ID      string `json:"id"`
	Kind    Kind   `json:"kind,omitempty"`
	Side    Side   `json:"side,omitempty"`
	Name    string `json:"name,omitempty"`
	Owner   string `json:"owner,omitempty"`
	State   State  `json:"state,omitempty"`
	Since   Millis `json:"since,omitempty"`
	Short   Limit  `json:"short,omitempty"`
	Note    string `json:"note,omitempty"`
	Held    Memory `json:"held,omitempty"`
	Checked bool   `json:"checked"`
	Alive   bool   `json:"alive"`
	Unsure  bool   `json:"unsure,omitempty"`
}

// Millis is a time as the app counts it.
type Millis int64

func millis(t time.Time) Millis {
	if t.IsZero() {
		return 0
	}
	return Millis(t.UnixMilli())
}

// TellOf and ListOf leave out what the app has no use for: programs' numbers, groups, estimates.
func TellOf(r Row) Tell {
	return Tell{State: r.State, Short: r.Short, Since: millis(r.Since), Note: r.Note, Checked: r.Checked}
}

// at is wall time: the clock of a Reading counts from the start of the computer. sides are those on
// which this computer can start an agent.
func ListOf(at time.Time, rows []Seen, r Reading, sides ...Side) List {
	list := List{At: millis(at), Free: r.Free, Total: r.Total, Rows: make([]Line, 0, len(rows))}
	for _, s := range rows {
		if s.Unsure {
			list.Rows = append(list.Rows, Line{ID: s.Row.ID, Alive: s.Alive, Unsure: true})
			continue
		}
		list.Rows = append(list.Rows, Line{
			ID: s.Row.ID, Kind: s.Row.Kind, Side: s.Row.Side, Name: s.Row.Name, Owner: s.Row.Owner,
			State: s.Row.State, Since: millis(s.Row.Since), Short: s.Row.Short, Note: s.Row.Note,
			Held: s.Row.Held, Checked: s.Row.Checked, Alive: s.Alive,
		})
	}
	if len(sides) == 0 {
		return list
	}
	available, reserved := roomAfterQueue(rows, r)
	for _, side := range sides {
		if n, known := roomOf(MemoryRules{}, side, available, reserved, r); known {
			if list.Room == nil {
				list.Room = map[Side]int{}
			}
			list.Room[side] = n
		}
	}
	return list
}
