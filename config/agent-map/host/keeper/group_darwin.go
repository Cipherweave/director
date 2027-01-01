package keeper

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"time"

	"golang.org/x/sys/unix"
)

func (processGroups) Make(id string) (Group, error) {
	if !groupID.MatchString(id) {
		return nil, groupBadID(id)
	}
	return makeMarkedGroup(id)
}

func (processGroups) Find(id Identity) (Group, error) {
	if id.How != "" && id.How != "mark" {
		return nil, fmt.Errorf("cannot find Mac group of type %q", id.How)
	}
	return findMarkedGroup(id)
}

func markedRead(pid int, id string) (markedMember, error) {
	p, err := unix.SysctlKinfoProc("kern.proc.pid", pid)
	// EIO is the library's answer for a process that is gone: the system returned no row.
	if errors.Is(err, unix.ENOMEM) || errors.Is(err, unix.ESRCH) || errors.Is(err, unix.EIO) {
		return markedMember{}, os.ErrNotExist
	}
	if err != nil {
		return markedMember{}, fmt.Errorf("identify group member %d: %w", pid, err)
	}
	if p.Proc.P_pid != int32(pid) {
		return markedMember{}, os.ErrNotExist
	}
	return darwinGroupMember(*p), nil
}

func darwinGroupMember(p unix.KinfoProc) markedMember {
	t := p.Proc.P_starttime
	return markedMember{pid: int(p.Proc.P_pid), parent: int(p.Eproc.Ppid), birth: fmt.Sprintf("%d.%d", t.Sec, t.Usec), zombie: p.Proc.P_stat == 5}
}

func markedSnapshot(name string) ([]markedMember, error) {
	procs, err := unix.SysctlKinfoProcSlice("kern.proc.all")
	if err != nil {
		return nil, fmt.Errorf("list processes: %w", err)
	}
	all := make([]markedMember, 0, len(procs))
	for _, p := range procs {
		pid := int(p.Proc.P_pid)
		if pid <= 1 || pid == os.Getpid() {
			continue
		}
		member := darwinGroupMember(p)
		if !member.zombie && p.Eproc.Ucred.Uid == uint32(os.Geteuid()) {
			args, err := unix.SysctlRaw("kern.procargs2", pid)
			if err == nil && darwinHasGroupMark(args, name) {
				current, err := markedRead(pid, name)
				if err != nil && !errors.Is(err, os.ErrNotExist) {
					return nil, err
				}
				member.marked = current.birth == member.birth
			} else if err != nil && !errors.Is(err, unix.EINVAL) && !errors.Is(err, unix.ESRCH) {
				// One process that cannot be read is no reason to see none of them.
				_, gone := markedRead(pid, name)
				member.unreadable = !errors.Is(gone, os.ErrNotExist)
			}
		}
		all = append(all, member)
	}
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
	g.unread = false
	for _, member := range all {
		g.unread = g.unread || (member.unreadable && !member.zombie)
	}
	g.prune(all)
	matches := g.matches(all)
	live := matches[:0]
	for _, member := range matches {
		g.sawDescendant = g.sawDescendant || member.pid != g.root
		if !member.zombie {
			live = append(live, member)
		}
	}
	return live, nil
}

func (g *markedGroup) stop(force bool) error {
	members, err := g.members()
	if err != nil {
		return err
	}
	for _, member := range members {
		signal := unix.SIGTERM
		key := memberKey(member)
		if force {
			signal = unix.SIGKILL
		} else if g.term[key] {
			continue
		}
		current, err := markedRead(member.pid, g.name)
		if errors.Is(err, os.ErrNotExist) || (err == nil && current.birth != member.birth) {
			continue
		}
		if err != nil {
			return err
		}
		if err := unix.Kill(member.pid, signal); err != nil && !errors.Is(err, unix.ESRCH) {
			return fmt.Errorf("signal group member %d: %w", member.pid, err)
		}
		g.term[key] = true
	}
	return nil
}

func darwinHasGroupMark(raw []byte, id string) bool {
	if len(raw) < 4 {
		return false
	}
	n := int(uint32(raw[0]) | uint32(raw[1])<<8 | uint32(raw[2])<<16 | uint32(raw[3])<<24)
	_, data, ok := strings.Cut(string(raw[4:]), "\x00")
	if !ok || n < 1 {
		return false
	}
	parts := strings.Split(strings.TrimLeft(data, "\x00"), "\x00")
	if len(parts) <= n {
		return false
	}
	for _, part := range parts[n:] {
		if part == "" {
			break
		}
		if groupMarkMatches(part, id) {
			return true
		}
	}
	return false
}

// RSS includes both private and shared resident pages. Shared pages may be
// counted in more than one member, and compressed pages are outside RSS.
func markedResident(pid int) (uint64, error) {
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	raw, err := exec.CommandContext(ctx, "/bin/ps", "-o", "rss=", "-p", strconv.Itoa(pid)).Output()
	if err != nil {
		return 0, err
	}
	kib, err := strconv.ParseUint(strings.TrimSpace(string(raw)), 10, 64)
	return kib * 1024, err
}

func (*markedGroup) close() error { return nil }
