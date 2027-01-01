package keeper

import (
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"golang.org/x/sys/unix"
)

func bootClock() (int64, int64, error) {
	var ts unix.Timespec
	err := unix.ClockGettime(unix.CLOCK_BOOTTIME, &ts)
	return int64(ts.Sec), int64(ts.Nsec), err
}

func linuxMemory(data string) (free, total uint64, err error) {
values:
	for _, key := range []string{"MemAvailable", "MemTotal"} {
		for _, line := range strings.Split(data, "\n") {
			name, rest, _ := strings.Cut(line, ":")
			if name != key {
				continue
			}
			fields := strings.Fields(rest)
			if len(fields) != 2 || fields[1] != "kB" {
				return 0, 0, fmt.Errorf("invalid %s", key)
			}
			n, err := strconv.ParseUint(fields[0], 10, 54)
			if err != nil {
				return 0, 0, fmt.Errorf("invalid %s: %w", key, err)
			}
			if key == "MemTotal" {
				total = n * 1024
			} else {
				free = n * 1024
			}
			continue values
		}
		return 0, 0, fmt.Errorf("missing %s", key)
	}
	if total == 0 || free > total {
		return 0, 0, fmt.Errorf("inconsistent /proc/meminfo")
	}
	return free, total, nil
}

// linuxOwn is what is available without being unused. An unreadable number counts as nothing.
func linuxOwn(data string, available uint64) uint64 {
	for _, line := range strings.Split(data, "\n") {
		if name, rest, _ := strings.Cut(line, ":"); name == "MemFree" {
			if fields := strings.Fields(rest); len(fields) == 2 && fields[1] == "kB" {
				if unused, err := strconv.ParseUint(fields[0], 10, 54); err == nil {
					return ruleSubtract(available, unused*1024)
				}
			}
		}
	}
	return 0
}

type memoryHierarchy struct {
	root, leaf   string
	max, current string
}

func mountPath(s string) string {
	return strings.NewReplacer(`\040`, " ", `\011`, "\t", `\012`, "\n", `\134`, "\\").Replace(s)
}

func memoryHierarchies(groups, mounts string) ([]memoryHierarchy, error) {
	var out []memoryHierarchy
	for _, group := range strings.Split(strings.TrimSpace(groups), "\n") {
		if group == "" {
			continue
		}
		parts := strings.SplitN(group, ":", 3)
		if len(parts) != 3 || !filepath.IsAbs(parts[2]) || filepath.Clean(parts[2]) != parts[2] {
			return nil, fmt.Errorf("invalid /proc/self/cgroup membership")
		}
		kind, maxName, currentName := "cgroup2", "memory.max", "memory.current"
		if parts[1] != "" {
			if !strings.Contains(","+parts[1]+",", ",memory,") {
				continue
			}
			kind, maxName, currentName = "cgroup", "memory.limit_in_bytes", "memory.usage_in_bytes"
		}
		found := false
		for _, mount := range strings.Split(mounts, "\n") {
			left, right, ok := strings.Cut(mount, " - ")
			fields, fsFields := strings.Fields(left), strings.Fields(right)
			if !ok || len(fields) < 6 || len(fsFields) < 3 || fsFields[0] != kind {
				continue
			}
			if kind == "cgroup" && !strings.Contains(","+fsFields[2]+",", ",memory,") {
				continue
			}
			root, point := mountPath(fields[3]), mountPath(fields[4])
			rel, err := filepath.Rel(root, parts[2])
			if err != nil || rel == ".." || strings.HasPrefix(rel, "../") {
				continue
			}
			out = append(out, memoryHierarchy{point, filepath.Join(point, rel), maxName, currentName})
			found = true
		}
		if !found {
			return nil, fmt.Errorf("cannot locate %s memory hierarchy", kind)
		}
	}
	return out, nil
}

// reusableFiles is what the system keeps of files and gives up at once. Unknown counts as nothing.
func reusableFiles(read func(string) ([]byte, error), dir string) (found uint64) {
	raw, err := read(filepath.Join(dir, "memory.stat"))
	if err != nil {
		return 0
	}
	for _, line := range strings.Split(string(raw), "\n") {
		name, value, _ := strings.Cut(line, " ")
		// The old kind of group counts itself and, with "total_", all below it.
		if name == "inactive_file" || name == "total_inactive_file" {
			if n, err := strconv.ParseUint(strings.TrimSpace(value), 10, 64); err == nil {
				found = max(found, n)
			}
		}
	}
	return found
}

func constrainLinux(read func(string) ([]byte, error), hierarchies []memoryHierarchy, free, total uint64) (uint64, uint64, error) {
	for _, h := range hierarchies {
		for dir := h.leaf; ; dir = filepath.Dir(dir) {
			path := filepath.Join(dir, h.max)
			b, err := read(path)
			switch {
			case err != nil && !(h.max == "memory.max" && os.IsNotExist(err)):
				return 0, 0, fmt.Errorf("read cgroup limit: %w", err)
			case err == nil && strings.TrimSpace(string(b)) != "max":
				limit, err := strconv.ParseUint(strings.TrimSpace(string(b)), 10, 64)
				if err != nil {
					return 0, 0, fmt.Errorf("parse %s: %w", path, err)
				}
				path = filepath.Join(dir, h.current)
				b, err := read(path)
				if err != nil {
					return 0, 0, fmt.Errorf("read cgroup usage: %w", err)
				}
				used, err := strconv.ParseUint(strings.TrimSpace(string(b)), 10, 64)
				if err != nil {
					return 0, 0, fmt.Errorf("parse %s: %w", path, err)
				}
				used -= min(used, reusableFiles(read, dir))
				total = min(total, limit)
				free = min(free, limit-min(limit, used))
			}
			if dir == h.root {
				break
			}
		}
	}
	return free, total, nil
}

// linuxPlace is what does not change while a program runs, or seldom: which limits hold for it. A
// quick reading takes the one of the last seconds.
type linuxPlace struct {
	wsl         bool
	hierarchies []memoryHierarchy
	at          time.Time
}

const linuxPlaceKept = 10 * time.Second

var linuxPlaces struct {
	sync.Mutex
	last linuxPlace
}

func placeLinux(read func(string) ([]byte, error), quick bool) (linuxPlace, error) {
	linuxPlaces.Lock()
	defer linuxPlaces.Unlock()
	if quick && !linuxPlaces.last.at.IsZero() && time.Since(linuxPlaces.last.at) < linuxPlaceKept {
		return linuxPlaces.last, nil
	}
	release, err := read("/proc/sys/kernel/osrelease")
	if err != nil {
		return linuxPlace{}, err
	}
	groups, err := read("/proc/self/cgroup")
	if err != nil {
		return linuxPlace{}, err
	}
	mounts, err := read("/proc/self/mountinfo")
	if err != nil {
		return linuxPlace{}, err
	}
	hs, err := memoryHierarchies(string(groups), string(mounts))
	if err != nil {
		return linuxPlace{}, err
	}
	linuxPlaces.last = linuxPlace{strings.Contains(strings.ToLower(string(release)), "microsoft"), hs, time.Now()}
	return linuxPlaces.last, nil
}

func readLinux(read func(string) ([]byte, error), place linuxPlace) (Reading, error) {
	data, err := read("/proc/meminfo")
	if err != nil {
		return Reading{}, err
	}
	free, total, err := linuxMemory(string(data))
	if err != nil {
		return Reading{}, err
	}
	guestMost, guestOwn := total, linuxOwn(string(data), free)
	free, total, err = constrainLinux(read, place.hierarchies, free, total)
	if err != nil {
		return Reading{}, err
	}
	return Reading{Free: Memory{Local: free}, Total: Memory{Local: total}, GuestMost: guestMost, GuestOwn: guestOwn}, nil
}

func readNative(windows Reader, quick bool) (Reading, error) {
	place, err := placeLinux(os.ReadFile, quick)
	if err != nil {
		return Reading{}, err
	}
	local, err := readLinux(os.ReadFile, place)
	if err != nil {
		return Reading{}, err
	}
	local.At, err = ReadingTime()
	if err != nil {
		return Reading{}, err
	}
	if place.wsl {
		if windows == nil {
			return Reading{}, ErrNoWindows
		}
		var host Reading
		if linked, ok := windows.(interface {
			readHost(Reading, bool) (Reading, error)
		}); ok {
			host, err = linked.readHost(local, quick)
		} else if quick {
			host, err = windows.Quick()
		} else {
			host, err = windows.Read()
		}
		if err != nil {
			return Reading{}, fmt.Errorf("%w: %w", ErrNoWindows, err)
		}
		return JoinWindows(local, host)
	}
	local.GuestMost, local.GuestOwn = 0, 0
	return local, nil
}

// ReadLocalLinux reads the guest alone for diagnostics and Windows pipe tests.
func ReadLocalLinux() (Reading, error) {
	place, err := placeLinux(os.ReadFile, false)
	if err != nil {
		return Reading{}, err
	}
	r, err := readLinux(os.ReadFile, place)
	if err != nil {
		return Reading{}, err
	}
	r.At, err = ReadingTime()
	return r, err
}
