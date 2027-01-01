// Package keeper decides about the memory of this computer, in one place for all of Director.
//
// Every start gets a keeper: a small process that asks, waits, starts the job, watches it and ends
// it. Each keeper has one file of its own in one folder and holds it locked while it lives; the
// folder is the list. There is no server and no shared list. The whole design, with what was
// measured for it, is DESIGN_RESOURCES.md.
//
// This file is the contract between the parts. rule*.go only calculates, folder*.go keeps the files
// and the lock, group*.go holds and ends jobs, read*.go measures, keeper*.go joins them.
package keeper

import (
	"context"
	"errors"
	"os/exec"
	"time"
)

const MB = uint64(1) << 20

const (
	// KeepFree stays free in every limit after a start.
	KeepFree = 700 * MB
	// BrakeAt is where one job is stopped, at two readings BrakeApart from each other.
	BrakeAt    = 350 * MB
	BrakeApart = 500 * time.Millisecond
	// BrakeCalm is how often an agent looks while every limit has more than BrakeNear free. A build
	// looks each half second: it can take as much in a moment.
	BrakeCalm = 2 * time.Second
	BrakeNear = 4 * BrakeAt
	// BrakeSettles is how long the row of a job stopped for memory stays after its group is empty:
	// every keeper looks more often than that, sees it, and begins its two readings anew.
	BrakeSettles = time.Second
	// WriteEvery is how often a keeper writes its file though nothing changed. One that has not
	// written for QuietAfter hangs: it is not chosen by the brake and does not hold it.
	WriteEvery = time.Second
	QuietAfter = 3 * time.Second
	// AloneFor is the longest time one unchecked start holds back the next.
	AloneFor = 10 * time.Second
	// AskAgain is how often a waiting keeper looks.
	AskAgain = 250 * time.Millisecond
	// StaleAfter is the longest time between a reading and the job it let start.
	StaleAfter = 2 * time.Second
	// HolderNamed and HolderEnded: when those who wait for the lock say who holds it, and end it.
	HolderNamed = 5 * time.Second
	HolderEnded = 10 * time.Second
	// NobodyToAsk is how long a job tries. Then a build ends with the reason, and an agent starts
	// unchecked, one at a time: a chat that comes back after an update must not stand for good.
	NobodyToAsk = time.Minute
	// Politely is what a job gets between the request to end and the force.
	Politely = 3 * time.Second
)

// Kind of a job.
type Kind string

const (
	Build Kind = "build" // or a test: whatever Director is asked to run
	Agent Kind = "agent"
)

// Side is where a job runs.
type Side string

const (
	Windows Side = "windows"
	Ubuntu  Side = "ubuntu" // inside WSL: counts in Windows too
	Unix    Side = "unix"   // Linux alone, or a Mac
)

// State of a row. Waiting -> Starting -> Running -> Stopping -> gone. Any without its keeper is
// Recovering, then gone.
type State string

const (
	Waiting    State = "waiting"
	Starting   State = "starting"
	Running    State = "running"
	Stopping   State = "stopping"
	Recovering State = "recovering"
)

// End is the one word for how a job ended.
type End string

const (
	Finished         End = "finished"
	Failed           End = "failed"
	StoppedByYou     End = "stopped by you"
	StoppedForMemory End = "stopped for memory"
	Interrupted      End = "interrupted"
)

// Limit is one of the three places that can be short. Never added up.
type Limit string

const (
	Physical Limit = "windows memory"  // free physical memory of Windows
	Commit   Limit = "windows promise" // what Windows can still promise
	Local    Limit = "memory"          // MemAvailable of Ubuntu or Linux, what a Mac has free
)

// Memory is an amount for each limit, in bytes. A limit that a side does not have is not in it: a
// missing one is never read as zero.
type Memory map[Limit]uint64

// Process names one process for good: a number alone is used again.
type Process struct {
	PID   int    `json:"pid"`
	Birth string `json:"birth"`
}

// Identity names a group for good: its name can be used again by a later one.
type Identity struct {
	How    string `json:"how"` // "job object", "scope", "cgroup", "mark"
	Name   string `json:"name"`
	Number string `json:"number"` // invocation id of a scope, inode of a cgroup
	// Certain is false where something may be left behind and nobody could tell.
	Certain bool `json:"certain"`
}

// Row is what stands in a keeper's file. Only its keeper writes it.
type Row struct {
	Version int       `json:"version"`
	ID      string    `json:"id"` // of the request: random, never used again
	Kind    Kind      `json:"kind"`
	Side    Side      `json:"side"`
	Name    string    `json:"name"`            // for the map; never a command line
	Owner   string    `json:"owner,omitempty"` // the chat it belongs to
	Log     string    `json:"log,omitempty"`   // receipt output file, omitted from the map row
	Asked   time.Time `json:"asked"`
	Wrote   time.Time `json:"written,omitzero"` // last Write, by the folder side’s boot clock
	State   State     `json:"state"`
	// Since is wall time for the map. Never use it for calculations.
	Since time.Time `json:"since"`
	// RecoveryAt records when death was first observed, on the boot clock.
	RecoveryAt    time.Time `json:"recoveryAt,omitzero"`
	AnswerPending bool      `json:"answerPending,omitempty"`
	// Lock is "asks" before the lock is taken and "has" while it is held, else empty.
	Lock     string    `json:"lock,omitempty"`
	LockAt   time.Time `json:"lockAt,omitzero"`
	Keeper   Process   `json:"keeper"`
	Partner  *Process  `json:"partner,omitempty"` // the Windows half of an Ubuntu keeper
	Group    *Identity `json:"group,omitempty"`   // written before the job runs
	Expected Memory    `json:"expected"`
	Held     Memory    `json:"held,omitempty"`
	Loose    bool      `json:"loose,omitempty"`  // no real group: something may stay behind when the keeper dies
	Checked  bool      `json:"checked"`          // false: it started while nobody could be asked
	Short    Limit     `json:"short,omitempty"`  // what a waiting one waits for
	Note     string    `json:"note,omitempty"`   // one of the fixed sentences of the map
	Inside   string    `json:"inside,omitempty"` // verified enclosing keeper row
	Passes   []string  `json:"passes,omitempty"` // older requests passed at admission
}

// Seen is a file as another one sees it.
type Seen struct {
	Row   Row
	Alive bool // its keeper holds it
	// Unsure: the file is there and cannot be read. Nobody knows what it holds, so nobody new starts.
	Unsure bool
	// Quiet is how long ago the file was written, by the clock of the folder's side. It counts sleep.
	Quiet time.Duration
}

// Reading is one look at all limits of this computer. Rows are measured before it, never after.
type Reading struct {
	At    time.Time // of a clock that also counts sleep
	Free  Memory
	Total Memory
	// What all of WSL holds of Windows now, and the most it may: for jobs of Ubuntu. Without them a
	// job of Ubuntu counts in Windows with its whole need: rather too much than too little.
	GuestHolds Memory
	GuestMost  uint64
	// What Ubuntu holds and can give away (files it keeps in memory): it costs Windows nothing more.
	GuestOwn uint64
}

// Answer to one question. Exactly one of Yes, Never and Short says something.
type Answer struct {
	Yes   bool
	Never bool  // larger than the computer allows at all, in the limit Short
	Short Limit // wait: this one is short
	// Missing: it waits because Short could not be read or a row is Unsure, not because memory is short.
	Missing bool
	Needs   uint64
	Has     uint64 // free there after what running ones will still take and KeepFree
}

var (
	// ErrHolder: the lock is held and its holder cannot be named. Nobody is ended for it.
	ErrHolder = errors.New("the lock is held and nobody can say by whom")
	// ErrHeld: somebody holds this file already. For Hold: the same request was asked twice.
	ErrHeld = errors.New("another keeper holds this file")
	// ErrFolderUnavailable means the admission folder could not be opened.
	ErrFolderUnavailable = errors.New("the admission folder is unavailable")
	// ErrFolderLocks means the storage cannot lock rows.
	ErrFolderLocks = errors.New("The admission folder is on a drive that cannot lock files")
	// ErrNoWindows: Ubuntu does not reach Windows.
	ErrNoWindows = errors.New("Windows cannot be asked")
	// ErrGone: the group is not there any more, or it is a later one of the same name.
	ErrGone = errors.New("the group is gone")
)

// Rules only calculate. They take no lock, read no file and no clock.
type Rules interface {
	// Decide for ask, given all rows and a reading taken after them.
	Decide(ask Row, rows []Seen, r Reading) Answer
	// Next is the waiting one that may ask now: the oldest that fits. passes are older ones it passes.
	Next(rows []Seen, r Reading) (id string, passes []string)
	// Brake names the one job to stop, if both readings are under BrakeAt in the same limit. Nothing
	// while an earlier one is still being stopped. Every keeper with a running job asks this for
	// itself, under the lock, and stops only its own job, when the name is its own. So nobody has to
	// tell another keeper anything, and a stop can neither be lost nor hit a later job.
	Brake(first, second Reading, rows []Seen) (id string, short Limit, ok bool)
}

// Folder is the list: one file for each keeper, one lock, for this run of the computer only.
type Folder interface {
	// Hold makes this keeper's file and holds it. Nobody else can write or delete it meanwhile. It
	// sets Asked by the folder's clock, one for Windows and Ubuntu, and Write keeps that. ErrHeld if
	// this id is held already: then the asker waits for Remembered and starts nothing.
	Hold(Row) (File, error)
	// Take holds the file of a dead keeper, to clean up after it, and gives back what stands in it.
	// Exactly one taker gets it. ErrHeld if its keeper lives or another cleans, ErrGone if it is gone.
	// If the text cannot be read, the row has only its id, which is also the name of its group.
	Take(id string) (File, Row, error)
	// Alone lets one unchecked start through at a time, on this side only, also when the folder
	// cannot be reached. The next goes on when done is called, when that keeper dies, or ctx ends.
	Alone(ctx context.Context) (done func(), err error)
	// Rows reads all files. An unreadable one is Unsure, it is never left out.
	Rows() ([]Seen, error)
	// Lock is the one lock. It waits until ctx ends; after HolderNamed it calls named, after
	// HolderEnded it ends a holder it can name for certain. Under it only quick reads and one line.
	// Call unlock to release it and check the returned error.
	Lock(ctx context.Context, mine File, named func(Row)) (unlock func() error, err error)
	// Remember keeps the first answer of a request, Remembered gives it back, also when the file is gone.
	Remember(id string, a Answer) error
	Remembered(id string) (Answer, bool, error)
}

// File is one keeper's own file.
type File interface {
	Write(Row) error // a complete record on success; an interrupted write leaves the row Unsure until its keeper repairs it
	Close() error    // removes it: the job is gone and its group was empty
	Release() error  // lets go and leaves the row there: its group could not be seen empty
}

// Groups hold jobs together, so that all of one can be measured and ended, and nothing else.
type Groups interface {
	// Make an empty group whose name is id.
	Make(id string) (Group, error)
	// Find the one that was written down. ErrGone if it is gone or another one.
	// With only Name set, recover by the boot-local request ID when the row was
	// unreadable or the keeper died before writing its group identity. Return
	// an error if that lookup cannot safely confirm the group or its absence.
	Find(Identity) (Group, error)
}

// Group is one job with everything it starts.
type Group interface {
	Identity() Identity
	// Start puts a gated command or launcher into the group. Without run the payload cannot
	// execute. The payload may first be created by run, and Cmd.Process may refer to the launcher.
	Start(*exec.Cmd) (run func() error, err error)
	// Held reads memory of the whole group. It may return partial Memory with an error.
	// Missing limits are unknown.
	Held() (Memory, error)
	Empty() (bool, error)          // nothing of it is left
	End(ctx context.Context) error // politely, by force after Politely; back when it is empty
	Close() error                  // on Windows this ends what is left in it
}

// Reader measures this computer.
type Reader interface {
	// Read looks at everything, for one who asks for a place: some milliseconds on Windows.
	Read() (Reading, error)
	// Quick gives Free and Total only, for the brake: every running keeper calls it twice a second.
	Quick() (Reading, error)
}
