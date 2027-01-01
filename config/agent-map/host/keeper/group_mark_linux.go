package keeper

import (
	"bytes"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"sync"

	"golang.org/x/sys/unix"
)

var groupKeeperChildren = struct {
	sync.Mutex
	births map[int]string
	// open holds every group this process made and has not closed yet, of any kind.
	open      map[groupBackend]bool
	ambiguous bool
}{births: make(map[int]string), open: make(map[groupBackend]bool)}

// Called with groupKeeperChildren held.
func groupMayAdopt() bool {
	return !groupKeeperChildren.ambiguous && len(groupKeeperChildren.open) == 1
}

func groupOpened(g groupBackend, open bool) {
	groupKeeperChildren.Lock()
	defer groupKeeperChildren.Unlock()
	if open {
		groupKeeperChildren.open[g] = true
		groupKeeperChildren.ambiguous = groupKeeperChildren.ambiguous || len(groupKeeperChildren.open) > 1
	} else {
		delete(groupKeeperChildren.open, g)
	}
}

func init() {
	groupStartKeeperChild = func(cmd *exec.Cmd) error {
		groupKeeperChildren.Lock()
		defer groupKeeperChildren.Unlock()
		if err := cmd.Start(); err != nil {
			return err
		}
		pid := cmd.Process.Pid
		child, err := markedRead(pid, "")
		if err != nil {
			return errors.Join(err, cmd.Process.Kill(), cmd.Wait())
		}
		groupKeeperChildren.births[pid] = child.birth
		return nil
	}
}

func makeLinuxMark(id string) (Group, error) {
	if err := unix.Prctl(unix.PR_SET_CHILD_SUBREAPER, 1, 0, 0, 0); err != nil {
		return nil, fmt.Errorf("become keeper subreaper: %w", err)
	}
	g, err := makeMarkedGroup(id)
	if err == nil {
		mark := g.(*processGroup).backend.(*markedGroup)
		mark.adopting = true
		groupOpened(mark, true)
	}
	return g, err
}

func markedRead(pid int, id string) (markedMember, error) {
	dir := "/proc/" + strconv.Itoa(pid)
	raw, err := os.ReadFile(dir + "/stat")
	if err != nil {
		return markedMember{}, err
	}
	end := bytes.LastIndex(raw, []byte(") "))
	if end < 0 {
		return markedMember{}, fmt.Errorf("malformed process stat for %d", pid)
	}
	tail := string(raw[end+2:])
	fields := strings.Fields(tail)
	if len(fields) < 20 {
		return markedMember{}, fmt.Errorf("malformed process stat for %d", pid)
	}
	parent, err := strconv.Atoi(fields[1])
	if err != nil {
		return markedMember{}, err
	}
	result := markedMember{pid: pid, parent: parent, birth: fields[19], zombie: fields[0] == "Z" || fields[0] == "X"}
	if id == "" || result.zombie {
		return result, nil
	}
	env, err := os.ReadFile(dir + "/environ")
	if err != nil && !errors.Is(err, os.ErrNotExist) && !errors.Is(err, unix.ESRCH) {
		// A non-dumpable process has root-owned proc entries even when
		// its credentials still identify it as ours.
		result.unreadable, err = groupProcessOwned(dir)
	}
	if err != nil {
		return markedMember{}, err
	}
	for _, entry := range bytes.Split(env, []byte{0}) {
		if groupMarkMatches(string(entry), id) {
			result.marked = true
			break
		}
	}
	if result.marked || result.unreadable {
		current, err := markedRead(pid, "")
		if err != nil {
			return markedMember{}, err
		}
		if current.birth != result.birth {
			return markedMember{}, unix.ESRCH
		}
	}
	return result, nil
}

func groupProcessOwned(dir string) (bool, error) {
	raw, err := os.ReadFile(dir + "/status")
	if err != nil {
		return false, err
	}
	uid := strconv.Itoa(os.Geteuid())
	for _, line := range strings.Split(string(raw), "\n") {
		fields := strings.Fields(line)
		if len(fields) >= 3 && fields[0] == "Uid:" {
			return fields[1] == uid || fields[2] == uid, nil
		}
	}
	return false, fmt.Errorf("process status has no UID: %s", dir)
}

func markedSnapshot(name string) ([]markedMember, error) {
	groupKeeperChildren.Lock()
	defer groupKeeperChildren.Unlock()
	seenChildren := make(map[int]string)
	entries, err := os.ReadDir("/proc")
	if err != nil {
		return nil, fmt.Errorf("list processes: %w", err)
	}
	all := make([]markedMember, 0, len(entries))
	for _, entry := range entries {
		pid, err := strconv.Atoi(entry.Name())
		if err != nil || pid <= 1 || pid == os.Getpid() {
			continue
		}
		member, err := markedRead(pid, name)
		if errors.Is(err, os.ErrNotExist) || errors.Is(err, unix.ESRCH) {
			continue
		}
		if err != nil {
			return nil, fmt.Errorf("read process %d: %w", pid, err)
		}
		member.ownChild = groupKeeperChildren.births[pid] == member.birth
		// With a second group beside it nobody knows whose program came back to the keeper.
		member.adoptable = groupMayAdopt()
		if member.ownChild {
			seenChildren[pid] = member.birth
		}
		all = append(all, member)
	}
	groupKeeperChildren.births = seenChildren
	return all, nil
}

func (g *markedGroup) members() ([]markedMember, error) {
	if g.root == 0 {
		return nil, nil
	}
	all, err := markedSnapshot(g.name)
	if err != nil {
		return nil, err
	}
	g.prune(all)
	matches := g.matches(all)
	live := matches[:0]
	for _, member := range matches {
		if !member.zombie {
			live = append(live, member)
		} else if member.pid != g.root && member.parent == os.Getpid() {
			// Reap only adopted members. The caller owns Wait for its command.
			current, err := markedRead(member.pid, "")
			if errors.Is(err, os.ErrNotExist) || errors.Is(err, unix.ESRCH) {
				continue
			}
			if err != nil {
				return nil, err
			}
			if current.birth == member.birth && current.zombie {
				_, err = unix.Wait4(member.pid, nil, unix.WNOHANG, nil)
				if err != nil && !errors.Is(err, unix.ECHILD) {
					return nil, fmt.Errorf("reap group member: %w", err)
				}
			}
		}
	}
	return live, nil
}

func (g *markedGroup) close() error {
	groupOpened(g, false)
	return nil
}

func (g *markedGroup) stop(force bool) error {
	members, err := g.members()
	if err != nil {
		return err
	}
	signal := unix.SIGTERM
	if force {
		signal = unix.SIGKILL
	}
	for _, member := range members {
		var sent map[string]bool
		if !force {
			sent = g.term
		}
		err = signalGroupProcess(member.pid, signal, sent, func() (bool, error) {
			current, err := markedRead(member.pid, "")
			return current.birth == member.birth, err
		})
		if err != nil {
			return err
		}
	}
	return nil
}

func signalGroupProcess(pid int, signal unix.Signal, sent map[string]bool, matches func() (bool, error)) (err error) {
	fd, err := unix.PidfdOpen(pid, 0)
	if errors.Is(err, unix.ESRCH) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("open group member %d: %w", pid, err)
	}
	defer func() { err = errors.Join(err, unix.Close(fd)) }()
	member, err := markedRead(pid, "")
	if errors.Is(err, os.ErrNotExist) || errors.Is(err, unix.ESRCH) {
		return nil
	}
	if err != nil {
		return err
	}
	key := memberKey(member)
	if member.zombie || sent[key] {
		return nil
	}
	same, err := matches()
	if errors.Is(err, os.ErrNotExist) || errors.Is(err, unix.ESRCH) {
		return nil
	}
	if err != nil || !same {
		return err
	}
	if err = unix.PidfdSendSignal(fd, signal, nil, 0); errors.Is(err, unix.ESRCH) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("signal group member %d: %w", pid, err)
	}
	if sent != nil {
		sent[key] = true
	}
	return nil
}

func markedResident(pid int) (uint64, error) {
	raw, err := os.ReadFile("/proc/" + strconv.Itoa(pid) + "/status")
	if err != nil {
		return 0, err
	}
	var total uint64
	seen := 0
	for _, line := range strings.Split(string(raw), "\n") {
		fields := strings.Fields(line)
		if len(fields) == 0 || (fields[0] != "RssAnon:" && fields[0] != "RssShmem:") {
			continue
		}
		if len(fields) != 3 || fields[2] != "kB" {
			return 0, fmt.Errorf("invalid process status field %q", line)
		}
		n, err := strconv.ParseUint(fields[1], 10, 64)
		if err != nil {
			return 0, err
		}
		total += n * 1024
		seen++
	}
	if seen != 2 {
		return 0, errGroupMemoryUnavailable
	}
	return total, nil
}
