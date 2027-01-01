package keeper

import (
	"math"
	"sort"
	"time"
)

// MemoryRules evaluates a keeper snapshot without changing it.
type MemoryRules struct{}

var _ Rules = MemoryRules{}

var ruleLimits = [...]Limit{Physical, Commit, Local}

func ruleApplies(side Side, limit Limit) bool {
	switch side {
	case Ubuntu:
		return true
	case Windows:
		return limit == Physical || limit == Commit
	case Unix:
		return limit == Local
	default:
		return false
	}
}

// ruleOf is a job's number for a limit. A job of Ubuntu is measured once, inside Ubuntu, and that
// same number counts in Windows.
func ruleOf(m Memory, side Side, limit Limit) (uint64, bool) {
	if side == Ubuntu {
		limit = Local
	}
	n, known := m[limit]
	return n, known
}

func ruleSubtract(a, b uint64) uint64 {
	return a - min(a, b)
}

func ruleAdd(a, b uint64) uint64 {
	return a + min(b, math.MaxUint64-a)
}

func ruleCountsPending(ask Row, seen Seen, limit Limit) bool {
	row := seen.Row
	if row.State == Recovering && row.Loose && row.Note == recoveryUnverifiedNote {
		return false
	}
	if row.ID == ask.ID || row.State == Waiting || !ruleApplies(row.Side, limit) ||
		(!seen.Alive && row.Side != ask.Side && seen.Quiet >= 24*time.Hour) {
		return false
	}
	// An unidentifiable survivor is already accounted for in the reading.
	return !(row.Loose && !seen.Alive && row.Keeper == (Process{}))
}

// A chat takes its memory while it opens. After that nothing is kept back for it: what it uses is
// missing from the free memory already, and an open chat may rest for days.
const chatLoads = 10 * time.Second

func rulePending(seen Seen, limit Limit) (uint64, bool) {
	row := seen.Row
	expected, known := ruleOf(row.Expected, row.Side, limit)
	if seen.Alive && row.Checked && row.State != Recovering {
		if held, measured := ruleOf(row.Held, row.Side, limit); measured {
			if row.Kind == Agent && row.Wrote.Sub(row.Asked)+seen.Quiet >= chatLoads {
				return 0, true
			}
			return ruleSubtract(expected, held), known
		}
	}
	return expected, known
}

func ruleGuestRoom(r Reading, limit Limit) uint64 {
	if held, known := r.GuestHolds[limit]; known && r.GuestMost != 0 {
		return ruleSubtract(r.GuestMost, held)
	}
	return math.MaxUint64
}

func (MemoryRules) Decide(ask Row, rows []Seen, r Reading) Answer {
	if ask.Side != Windows && ask.Side != Ubuntu && ask.Side != Unix {
		return Answer{Short: Local, Missing: true}
	}
	// A known permanent refusal takes precedence over a temporary shortage.
	for _, limit := range ruleLimits {
		if !ruleApplies(ask.Side, limit) {
			continue
		}
		total, known := r.Total[limit]
		need, estimated := ruleOf(ask.Expected, ask.Side, limit)
		if known && estimated && (total < KeepFree || need > total-KeepFree) {
			return Answer{Never: true, Short: limit, Needs: need, Has: ruleSubtract(total, KeepFree)}
		}
	}

	for _, limit := range ruleLimits {
		if !ruleApplies(ask.Side, limit) {
			continue
		}
		need, estimated := ruleOf(ask.Expected, ask.Side, limit)
		free, read := r.Free[limit]
		if _, total := r.Total[limit]; !total || !read || !estimated {
			return Answer{Short: limit, Missing: true, Needs: need}
		}

		var guest uint64
		for _, seen := range rows {
			row := seen.Row
			if row.State == Recovering && row.Loose && row.Note == recoveryUnverifiedNote {
				// A recovery claim is not a running keeper. Any surviving memory
				// is already in the system reading.
				continue
			}
			if seen.Unsure {
				return Answer{Short: limit, Missing: true, Needs: need}
			}
			if !ruleCountsPending(ask, seen, limit) {
				continue
			}
			pending, known := rulePending(seen, limit)
			if !known {
				return Answer{Short: limit, Missing: true, Needs: need}
			}
			if row.Side == Ubuntu && limit != Local {
				guest = ruleAdd(guest, pending)
			} else {
				free = ruleSubtract(free, pending)
			}
		}
		if limit != Local && (guest != 0 || ask.Side == Ubuntu) {
			// Ubuntu uses up what it holds first; only the rest comes from Windows.
			room, own := ruleGuestRoom(r, limit), ruleSubtract(r.GuestOwn, guest)
			guest = ruleSubtract(guest, r.GuestOwn)
			free = ruleSubtract(free, min(guest, room))
			if ask.Side == Ubuntu {
				need = min(ruleSubtract(need, own), ruleSubtract(room, guest))
			}
		}
		has := ruleSubtract(free, KeepFree)
		if free < KeepFree || need > has {
			return Answer{Short: limit, Needs: need, Has: has}
		}
	}
	return Answer{Yes: true}
}

func ruleWaiting(rows []Seen) []Seen {
	var waiting []Seen
	for _, seen := range rows {
		// One that hangs would never take its place, and everybody behind it would wait for it.
		if seen.Alive && !seen.Unsure && seen.Quiet < QuietAfter && seen.Row.State == Waiting {
			waiting = append(waiting, seen)
		}
	}
	sort.Slice(waiting, func(i, j int) bool {
		a, b := waiting[i].Row, waiting[j].Row
		if a.Asked.Equal(b.Asked) {
			return a.ID < b.ID
		}
		return a.Asked.Before(b.Asked)
	})

	return waiting
}

// Give a known, temporarily short request time to accumulate capacity.
const queueBypassFor = 10 * time.Second

type queueReservations map[Limit]bool

func (reservations queueReservations) add(seen Seen, answer Answer, r Reading) {
	ask := seen.Row
	if answer.Never || answer.Missing || answer.Short == "" || ask.Asked.IsZero() {
		return
	}
	// Asked and Wrote come from the ledger clock. A guest memory
	// reading can have a different boot-clock origin.
	age := seen.Quiet + ask.Wrote.Sub(ask.Asked)
	if ask.Wrote.IsZero() {
		age = r.At.Sub(ask.Asked)
	}
	if age >= queueBypassFor {
		reservations[answer.Short] = true
	}
}

func (reservations queueReservations) blocks(ask Row, rows []Seen, r Reading) bool {
	for limit := range reservations {
		need, _ := ruleOf(ask.Expected, ask.Side, limit)
		if !ruleApplies(ask.Side, limit) || need == 0 {
			continue
		}
		if ask.Side != Ubuntu || limit == Local {
			return true
		}

		// The Windows reservation protects only memory a new guest job
		// could still take from Windows. Count pending guest memory from
		// the stricter Windows view, which excludes stale foreign rows.
		room := ruleGuestRoom(r, limit)
		if room == math.MaxUint64 {
			return true
		}
		own := r.GuestOwn
		for _, seen := range rows {
			if seen.Row.Side == Ubuntu && ruleCountsPending(Row{Side: Windows}, seen, limit) {
				pending, _ := rulePending(seen, limit)
				room = ruleSubtract(room, ruleSubtract(pending, own))
				own = ruleSubtract(own, pending)
			}
		}
		if room > 0 && need > own {
			return true
		}
	}
	return false
}

func (rules MemoryRules) Next(rows []Seen, r Reading) (string, []string) {
	var passes []string
	reserved := make(queueReservations)
	for _, seen := range ruleWaiting(rows) {
		ask := seen.Row
		answer := rules.Decide(ask, rows, r)
		if answer.Yes && !reserved.blocks(ask, rows, r) {
			return ask.ID, passes
		}
		if !answer.Never {
			passes = append(passes, ask.ID)
			reserved.add(seen, answer, r)
		}
	}
	return "", nil
}

func (MemoryRules) Brake(first, second Reading, rows []Seen) (string, Limit, bool) {
	if second.At.Sub(first.At) < BrakeApart {
		return "", "", false
	}
	if runStopping(rows) {
		return "", "", false
	}
	var short Limit
	for _, limit := range ruleLimits {
		a, haveFirst := first.Free[limit]
		b, haveSecond := second.Free[limit]
		if !haveFirst || !haveSecond || a >= BrakeAt || b >= BrakeAt {
			continue
		}
		if short == "" {
			short = limit
		}
		var best Row
		var most uint64
		var found bool
		for _, seen := range rows {
			row := seen.Row
			if !seen.Alive || seen.Unsure || seen.Quiet >= QuietAfter || row.State != Running || !ruleApplies(row.Side, limit) {
				continue
			}
			// Never a chat: whether one rests and who leads others only the app knows (memory-stop.ts).
			if row.Kind != Build {
				continue
			}
			held, measured := ruleOf(row.Held, row.Side, limit)
			if !measured {
				held, _ = ruleOf(row.Expected, row.Side, limit)
			}
			if !found || held > most || (held == most && row.ID < best.ID) {
				best, most, found = row, held, true
			}
		}
		if found {
			return best.ID, limit, true
		}
	}
	return "", short, false
}
