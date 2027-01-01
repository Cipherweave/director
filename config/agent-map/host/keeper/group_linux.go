package keeper

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"

	"golang.org/x/sys/unix"
)

const groupCgroupRoot = "/sys/fs/cgroup"

type linuxCgroup struct {
	dir          *os.File
	number       string
	uid          uint32
	owned        bool
	unit         string
	invocation   string
	anchor       *exec.Cmd
	cancelAnchor func(bool) error
	term         map[string]bool
}

func (processGroups) Make(id string) (Group, error) {
	g, err := makeLinuxGroup(id)
	if err == nil {
		groupOpened(g.(*processGroup).backend, true)
	}
	return g, err
}

func makeLinuxGroup(id string) (Group, error) {
	if !groupID.MatchString(id) {
		return nil, groupBadID(id)
	}
	unit := "director-keeper-" + id + ".scope"
	g, identity, scopeErr := makeGroupScope(unit)
	if scopeErr == nil {
		return &processGroup{id: identity, backend: g}, nil
	}
	if !errors.Is(scopeErr, errScopeUnavailable) {
		return nil, scopeErr
	}
	parent, err := groupCurrentCgroup()
	if err != nil {
		return nil, err
	}
	if parent != "" {
		g, err := makePlainGroup(parent, id)
		if err != nil {
			return nil, err
		}
		if g != nil {
			identity := Identity{How: "cgroup", Name: g.dir.Name(), Number: g.number, Certain: true}
			return &processGroup{id: identity, backend: g}, nil
		}
	}
	return makeLinuxMark(id)
}

func makePlainGroup(current, id string) (*linuxCgroup, error) {
	create := func(parent string) (*linuxCgroup, error) {
		path := filepath.Join(parent, "director-keeper-"+id)
		if err := os.Mkdir(path, 0700); err != nil {
			if errors.Is(err, os.ErrPermission) || errors.Is(err, unix.EROFS) {
				return nil, nil
			}
			return nil, fmt.Errorf("make keeper cgroup: %w", err)
		}
		g, err := openLinuxCgroup(path)
		if err != nil {
			return nil, errors.Join(err, os.Remove(path))
		}
		g.owned = true
		return g, nil
	}
	parent := filepath.Dir(current)
	if !validGroupCgroup(parent) {
		return create(current)
	}
	hasMemory := func(path string) bool {
		controllers, err := os.ReadFile(filepath.Join(path, "cgroup.subtree_control"))
		if err != nil {
			return false
		}
		for _, controller := range strings.Fields(string(controllers)) {
			if controller == "memory" {
				return true
			}
		}
		return false
	}
	first, second := current, parent
	if !hasMemory(current) && hasMemory(parent) {
		// Prefer the delegated sibling if it can provide memory accounting.
		first, second = parent, current
	}
	// Create at most one cgroup. A keeper can die before publishing its inode.
	g, err := create(first)
	if err != nil || g != nil {
		return g, err
	}
	return create(second)
}

func (processGroups) Find(id Identity) (Group, error) {
	if id.How == "" {
		return findLinuxGroupByName(id.Name)
	}
	if id.How == "mark" {
		return findMarkedGroup(id)
	}
	path := id.Name
	switch id.How {
	case "scope":
		if !validGroupScope(id.Name) {
			return nil, groupBadID(id.Name)
		}
		invocation, cgroup, err := groupScopeInfo(id.Name)
		if err != nil {
			return nil, err
		}
		if invocation != id.Number {
			return nil, ErrGone
		}
		path = cgroup
	case "cgroup":
		if !validGroupCgroup(path) || !strings.HasPrefix(filepath.Base(path), "director-keeper-") {
			return nil, groupBadID(path)
		}
	default:
		return nil, fmt.Errorf("cannot find Linux group of type %q", id.How)
	}
	g, err := openLinuxCgroup(path)
	if err != nil {
		return nil, err
	}
	if id.How == "scope" {
		// Pin the directory, then recheck the invocation before using the pinned object.
		invocation, currentPath, checkErr := groupScopeInfo(id.Name)
		if checkErr != nil || invocation != id.Number || currentPath != path {
			if checkErr == nil {
				checkErr = ErrGone
			}
			return nil, errors.Join(checkErr, g.close())
		}
	} else {
		if id.Number != g.number {
			return nil, errors.Join(ErrGone, g.close())
		}
		g.owned = true
	}
	return &processGroup{id: id, backend: g, started: true}, nil
}

func findLinuxGroupByName(name string) (Group, error) {
	if !groupID.MatchString(name) {
		return nil, groupBadID(name)
	}
	unit := "director-keeper-" + name + ".scope"
	invocation, _, err := groupScopeInfo(unit)
	if err == nil {
		return processGroups{}.Find(Identity{How: "scope", Name: unit, Number: invocation, Certain: true})
	}
	if !errors.Is(err, ErrGone) && !groupManagerAbsent(err) {
		return nil, err
	}
	g, err := findNamedGroup(groupCgroupRoot, "director-keeper-"+name)
	if err != nil {
		return nil, err
	}
	if g != nil {
		g.owned = true
		id := Identity{How: "cgroup", Name: g.dir.Name(), Number: g.number, Certain: true}
		return &processGroup{id: id, backend: g, started: true}, nil
	}
	return findMarkedGroup(Identity{Name: name})
}

// findNamedGroup looks through the whole tree: the keeper that died may have stood in another part
// of it. Only a directory of our own user counts. When a part could not be looked at and nothing
// was found, the group is not gone but uncertain.
func findNamedGroup(root, name string) (*linuxCgroup, error) {
	var found *linuxCgroup
	blind := false
	err := filepath.WalkDir(root, func(path string, entry os.DirEntry, err error) error {
		if errors.Is(err, os.ErrNotExist) {
			return nil // gone since its parent was read, or no cgroup v2 here
		}
		if errors.Is(err, os.ErrPermission) {
			blind = true
			return filepath.SkipDir
		}
		if err != nil {
			return err
		}
		if !entry.IsDir() || entry.Name() != name {
			return nil
		}
		g, err := openLinuxCgroup(path)
		if errors.Is(err, os.ErrPermission) {
			blind = true
			return filepath.SkipDir
		}
		if errors.Is(err, ErrGone) || errors.Is(err, unix.ELOOP) || errors.Is(err, unix.ENOTDIR) {
			return filepath.SkipDir
		}
		if err != nil {
			return err
		}
		// The owner of the directory that is held open: the path could have changed.
		if g.uid != uint32(os.Geteuid()) {
			if err := g.close(); err != nil {
				return err
			}
			return filepath.SkipDir
		}
		if found != nil {
			return errors.Join(errors.New("multiple cgroups for request "+name), g.close())
		}
		found = g
		return filepath.SkipDir
	})
	if err != nil {
		if found != nil {
			err = errors.Join(err, found.close())
		}
		return nil, err
	}
	if found == nil && blind {
		return nil, errGroupUncertain
	}
	return found, nil
}

func groupManagerAbsent(err error) bool {
	if errors.Is(err, context.DeadlineExceeded) {
		return false
	}
	if errors.Is(err, exec.ErrNotFound) {
		return true
	}
	for _, text := range []string{
		"Failed to connect to bus: No such file or directory",
		"Failed to connect to bus: No medium found",
		"Failed to connect to bus: No data available",
		"Failed to connect to bus: Connection refused",
	} {
		if strings.Contains(err.Error(), text) {
			return true
		}
	}
	return false
}

func groupCurrentCgroup() (string, error) {
	raw, err := os.ReadFile("/proc/self/cgroup")
	if err != nil {
		return "", fmt.Errorf("read keeper cgroup: %w", err)
	}
	for _, line := range strings.Split(string(raw), "\n") {
		if path, ok := strings.CutPrefix(line, "0::"); ok {
			result := filepath.Join(groupCgroupRoot, path)
			if result == groupCgroupRoot || validGroupCgroup(result) {
				return result, nil
			}
			return "", fmt.Errorf("invalid current cgroup %q", path)
		}
	}
	return "", nil
}

func validGroupCgroup(path string) bool {
	return strings.HasPrefix(path, groupCgroupRoot+"/") && filepath.Clean(path) == path
}

func openLinuxCgroup(path string) (*linuxCgroup, error) {
	fd, err := unix.Open(path, unix.O_RDONLY|unix.O_DIRECTORY|unix.O_CLOEXEC|unix.O_NOFOLLOW, 0)
	if errors.Is(err, os.ErrNotExist) {
		return nil, ErrGone
	}
	if err != nil {
		return nil, fmt.Errorf("open keeper cgroup: %w", err)
	}
	dir := os.NewFile(uintptr(fd), path)
	var stat unix.Stat_t
	if err := unix.Fstat(fd, &stat); err != nil {
		return nil, errors.Join(fmt.Errorf("identify keeper cgroup: %w", err), dir.Close())
	}
	return &linuxCgroup{dir: dir, number: strconv.FormatUint(stat.Ino, 10), uid: stat.Uid, term: map[string]bool{}}, nil
}

var errScopeUnavailable = errors.New("systemd user scopes unavailable")

func validGroupScope(unit string) bool {
	id, ok := strings.CutPrefix(unit, "director-keeper-")
	return ok && strings.HasSuffix(id, ".scope") && groupID.MatchString(strings.TrimSuffix(id, ".scope"))
}

func groupSystemd(command string, args ...string) ([]byte, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, command, args...)
	cmd.Env = append(cmd.Environ(), "LC_ALL=C")
	cmd.WaitDelay = 100 * time.Millisecond
	var stdout, stderr strings.Builder
	cmd.Stdout, cmd.Stderr = &stdout, &stderr
	err := groupRunKeeperChild(cmd)
	out := []byte(stdout.String())
	if err != nil {
		var exit *exec.ExitError
		err = errors.Join(err, ctx.Err())
		if errors.As(err, &exit) {
			return out, fmt.Errorf("%s: %w: %s", command, err, strings.TrimSpace(stderr.String()))
		}
		return out, fmt.Errorf("%s: %w", command, err)
	}
	return out, nil
}

func groupScopeInfo(unit string) (string, string, error) {
	out, err := groupSystemd("systemctl", "--user", "show", "--property=LoadState,ControlGroup,InvocationID", "--", unit)
	// systemctl can return a failure status for a unit whose LoadState is not-found.
	if err != nil && !strings.Contains(string(out), "LoadState=not-found") {
		return "", "", err
	}
	properties := map[string]string{}
	for _, line := range strings.Split(string(out), "\n") {
		key, value, ok := strings.Cut(line, "=")
		if ok {
			properties[key] = value
		}
	}
	if properties["LoadState"] == "not-found" || (properties["LoadState"] == "loaded" && properties["ControlGroup"] == "") {
		return "", "", ErrGone
	}
	id, cgroup := properties["InvocationID"], filepath.Join(groupCgroupRoot, properties["ControlGroup"])
	if len(id) != 32 || !validGroupCgroup(cgroup) {
		return "", "", fmt.Errorf("incomplete scope identity for %s", unit)
	}
	return id, cgroup, nil
}

func stopAbandonedGroupScope(unit string) error {
	_, path, err := groupScopeInfo(unit)
	if err != nil {
		// The anchor has exited and the manager has no other keeper PID to attach.
		return nil
	}
	if g, err := openLinuxCgroup(path); err == nil {
		empty, readErr := g.empty()
		closeErr := g.close()
		if readErr == nil && !empty {
			return errors.Join(fmt.Errorf("abandoned scope %s is still populated", unit), closeErr)
		}
	}
	// The manager may already have collected the empty scope.
	_, _ = groupSystemd("systemctl", "--user", "stop", "--", unit)
	return nil
}

func groupScopeTimeout(unit string, err error) error {
	if cleanup := stopAbandonedGroupScope(unit); cleanup != nil {
		return errors.Join(err, cleanup)
	}
	return errors.Join(errScopeUnavailable, err)
}

func makeGroupScope(unit string) (*linuxCgroup, Identity, error) {
	if _, err := groupSystemd("systemctl", "--user", "show", "--property=Version"); err != nil {
		if !groupManagerAbsent(err) && !errors.Is(err, context.DeadlineExceeded) {
			return nil, Identity{}, err
		}
		return nil, Identity{}, errors.Join(errScopeUnavailable, err)
	}
	// The manager creates an empty scope around a gated anchor. It cannot run payload code.
	anchor := exec.Command("/bin/true")
	cancel, err := startUnixGate(anchor, anchor.Environ(), func(int) error { return nil })
	if err != nil {
		return nil, Identity{}, err
	}
	drop := func(cause error) (*linuxCgroup, Identity, error) {
		return nil, Identity{}, errors.Join(cause, cancel(false), groupWaitGate(anchor))
	}
	_, err = groupSystemd("busctl", "--user", "call", "org.freedesktop.systemd1", "/org/freedesktop/systemd1",
		"org.freedesktop.systemd1.Manager", "StartTransientUnit", "ssa(sv)a(sa(sv))",
		unit, "fail", "3", "PIDs", "au", "1", strconv.Itoa(anchor.Process.Pid), "Delegate", "b", "true",
		"CollectMode", "s", "inactive-or-failed", "0")
	if err != nil {
		// Retire the anchor before checking the unit. A late start has no live PID to
		// attach, or has attached an anchor that exits so systemd can collect the scope.
		_, _, dropErr := drop(err)
		if errors.Is(err, context.DeadlineExceeded) {
			return nil, Identity{}, groupScopeTimeout(unit, dropErr)
		}
		return nil, Identity{}, errors.Join(errScopeUnavailable, dropErr)
	}
	invocation, path, err := groupScopeInfo(unit)
	if err != nil {
		_, _, dropErr := drop(err)
		if errors.Is(err, context.DeadlineExceeded) {
			return nil, Identity{}, groupScopeTimeout(unit, dropErr)
		}
		return nil, Identity{}, errors.Join(errScopeUnavailable, dropErr)
	}
	g, err := openLinuxCgroup(path)
	if err != nil {
		return drop(errors.Join(errScopeUnavailable, err))
	}
	procs, err := g.read("cgroup.procs")
	if err != nil || !containsGroupPID(procs, anchor.Process.Pid) {
		return drop(errors.Join(errScopeUnavailable, err, g.close()))
	}
	// A scope that cannot accept processes is unsuitable for a gated launch.
	f, err := g.open("cgroup.procs", unix.O_WRONLY)
	if err == nil {
		err = f.Close()
	}
	if err != nil {
		return drop(errors.Join(errScopeUnavailable, err, g.close()))
	}
	g.anchor, g.cancelAnchor = anchor, cancel
	g.unit, g.invocation = unit, invocation
	return g, Identity{How: "scope", Name: unit, Number: invocation, Certain: true}, nil
}

func (g *linuxCgroup) open(name string, mode int) (*os.File, error) {
	fd, err := unix.Openat(int(g.dir.Fd()), name, mode|unix.O_CLOEXEC|unix.O_NOFOLLOW, 0)
	if err != nil {
		return nil, fmt.Errorf("open group %s: %w", name, err)
	}
	return os.NewFile(uintptr(fd), name), nil
}

func (g *linuxCgroup) read(name string) (string, error) {
	f, err := g.open(name, unix.O_RDONLY)
	if err != nil {
		return "", err
	}
	bytes, err := io.ReadAll(f)
	return string(bytes), errors.Join(err, f.Close())
}

func (g *linuxCgroup) write(name, value string) error {
	f, err := g.open(name, unix.O_WRONLY)
	if err != nil {
		return err
	}
	_, err = io.WriteString(f, value)
	return errors.Join(err, f.Close())
}

func (g *linuxCgroup) start(cmd *exec.Cmd) (func(bool) error, error) {
	return startUnixGate(cmd, cmd.Environ(), func(pid int) error {
		if err := g.write("cgroup.procs", strconv.Itoa(pid)); err != nil {
			if g.unit == "" || (!errors.Is(err, unix.EPERM) && !errors.Is(err, os.ErrPermission)) {
				return fmt.Errorf("attach gated command: %w", err)
			}
			// The user manager can mediate a move across the keeper's own session boundary.
			invocation, path, err := groupScopeInfo(g.unit)
			if err != nil {
				return err
			}
			if invocation != g.invocation || path != g.dir.Name() {
				return ErrGone
			}
			_, err = groupSystemd("busctl", "--user", "call", "org.freedesktop.systemd1", "/org/freedesktop/systemd1",
				"org.freedesktop.systemd1.Manager", "AttachProcessesToUnit", "ssau", g.unit, "", "1", strconv.Itoa(pid))
			if err != nil {
				return fmt.Errorf("attach gated command to scope: %w", err)
			}
			procs, err := g.read("cgroup.procs")
			if err != nil {
				return err
			}
			if !containsGroupPID(procs, pid) {
				return ErrGone
			}
		}
		return g.dropAnchor()
	})
}

func (g *linuxCgroup) dropAnchor() error {
	if g.anchor == nil {
		return nil
	}
	anchor, cancel := g.anchor, g.cancelAnchor
	g.anchor, g.cancelAnchor = nil, nil
	return errors.Join(cancel(false), groupWaitGate(anchor))
}

func (g *linuxCgroup) held() (Memory, error) {
	raw, err := g.read("memory.current")
	if errors.Is(err, os.ErrNotExist) {
		return nil, errors.Join(errGroupMemoryUnavailable, err)
	}
	if err != nil {
		return nil, err
	}
	value, err := strconv.ParseUint(strings.TrimSpace(raw), 10, 64)
	if err != nil {
		return nil, fmt.Errorf("read group memory.current: %w", err)
	}
	stat, err := g.read("memory.stat")
	if err != nil {
		return nil, err
	}
	wanted := map[string]uint64{
		"active_file": 0, "inactive_file": 0, "slab_reclaimable": 0,
		"file_dirty": 0, "file_writeback": 0,
	}
	seen := 0
	for _, line := range strings.Split(stat, "\n") {
		key, raw, _ := strings.Cut(line, " ")
		if _, ok := wanted[key]; !ok {
			continue
		}
		n, err := strconv.ParseUint(raw, 10, 64)
		if err != nil {
			return nil, fmt.Errorf("read group memory.stat %s: %w", key, err)
		}
		wanted[key] = n
		seen++
	}
	if seen != len(wanted) {
		return nil, errors.New("incomplete group memory.stat")
	}
	// Shmem is on the anonymous LRU. Keep dirty and writeback pages charged
	// because reclaim has to wait for I/O.
	file := wanted["active_file"] + wanted["inactive_file"]
	dirty := wanted["file_dirty"] + wanted["file_writeback"]
	reclaimable := file - min(file, dirty) + wanted["slab_reclaimable"]
	return Memory{Local: value - min(value, reclaimable)}, nil
}

func (g *linuxCgroup) empty() (bool, error) {
	if g.anchor != nil {
		raw, err := g.read("cgroup.procs")
		if err != nil {
			return false, err
		}
		members := strings.Fields(raw)
		if len(members) != 1 || members[0] != strconv.Itoa(g.anchor.Process.Pid) {
			return false, nil
		}
		raw, err = g.read("cgroup.stat")
		if err != nil {
			return false, err
		}
		for _, line := range strings.Split(raw, "\n") {
			if line == "nr_descendants 0" {
				return true, nil
			}
		}
		return false, nil
	}
	raw, err := g.read("cgroup.events")
	if errors.Is(err, os.ErrNotExist) || errors.Is(err, unix.ENODEV) {
		// A removed cgroup could only have disappeared after becoming empty.
		return true, nil
	}
	if err != nil {
		return false, err
	}
	for _, line := range strings.Split(raw, "\n") {
		switch line {
		case "populated 0":
			return true, nil
		case "populated 1":
			return false, nil
		}
	}
	return false, errors.New("cgroup.events has no populated reading")
}

func containsGroupPID(procs string, pid int) bool {
	number := strconv.Itoa(pid)
	for _, member := range strings.Fields(procs) {
		if member == number {
			return true
		}
	}
	return false
}

func (g *linuxCgroup) stop(force bool) error {
	if force {
		err := g.write("cgroup.kill", "1")
		if errors.Is(err, unix.ENODEV) || errors.Is(err, os.ErrNotExist) {
			if empty, checkErr := g.empty(); empty || checkErr != nil {
				return checkErr
			}
			// Older cgroup v2 kernels lack cgroup.kill. Recheck membership on every sweep.
			return g.signalTree(unix.SIGKILL, nil)
		}
		return err
	}
	return g.signalTree(unix.SIGTERM, g.term)
}

func (g *linuxCgroup) signalTree(signal unix.Signal, sent map[string]bool) error {
	dir, err := g.open(".", unix.O_RDONLY|unix.O_DIRECTORY)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) || errors.Is(err, unix.ENODEV) {
			return nil
		}
		return err
	}
	items, err := dir.ReadDir(-1)
	if err := errors.Join(err, dir.Close()); err != nil {
		return err
	}
	raw, err := g.read("cgroup.procs")
	if errors.Is(err, os.ErrNotExist) || errors.Is(err, unix.ENODEV) {
		return nil
	}
	if err != nil {
		return err
	}
	for _, member := range strings.Fields(raw) {
		pid, err := strconv.Atoi(member)
		if err != nil || pid <= 1 {
			return fmt.Errorf("invalid cgroup member %q", member)
		}
		err = signalGroupProcess(pid, signal, sent, func() (bool, error) {
			current, err := g.read("cgroup.procs")
			if errors.Is(err, unix.ENODEV) {
				return false, nil
			}
			return containsGroupPID(current, pid), err
		})
		if err != nil {
			return err
		}
	}
	for _, item := range items {
		if !item.IsDir() {
			continue
		}
		dir, err := g.open(item.Name(), unix.O_RDONLY|unix.O_DIRECTORY)
		if errors.Is(err, os.ErrNotExist) || errors.Is(err, unix.ENODEV) {
			continue
		}
		if err != nil {
			return err
		}
		child := linuxCgroup{dir: dir}
		if err := errors.Join(child.signalTree(signal, sent), dir.Close()); err != nil {
			return err
		}
	}
	return nil
}
func (g *linuxCgroup) close() error {
	groupOpened(g, false)
	anchorErr := g.dropAnchor()
	var removeErr error
	empty, checkErr := false, error(nil)
	if g.owned {
		empty, checkErr = g.empty()
	}
	if empty {
		path := g.dir.Name()
		var stat unix.Stat_t
		err := unix.Lstat(path, &stat)
		if err == nil && strconv.FormatUint(stat.Ino, 10) == g.number {
			removeErr = syscall.Rmdir(path)
		} else if err != nil && !errors.Is(err, os.ErrNotExist) {
			removeErr = err
		}
	}
	return errors.Join(anchorErr, checkErr, removeErr, g.dir.Close())
}

func (g *processGroup) SetMemoryLimit(bytes uint64) error {
	g.mu.Lock()
	defer g.mu.Unlock()
	if backend, ok := g.backend.(*linuxCgroup); ok {
		return backend.write("memory.max", strconv.FormatUint(bytes, 10))
	}
	return nil
}
