package keeper

import (
	"os"
	"path/filepath"
	"strconv"
	"strings"

	"golang.org/x/sys/unix"
)

// Orphans lists the programs that came to this process when what had begun them ended, and collects
// those of them that ended. What the keeper started itself is left to whoever waits for it.
func Orphans() []int {
	groupKeeperChildren.Lock()
	defer groupKeeperChildren.Unlock()
	for pid, birth := range groupKeeperChildren.births {
		if now, err := markedRead(pid, ""); err != nil || now.birth != birth {
			delete(groupKeeperChildren.births, pid)
		}
	}
	self := os.Getpid()
	threads, _ := os.ReadDir("/proc/self/task")
	var live []int
	for _, thread := range threads {
		raw, _ := os.ReadFile(filepath.Join("/proc/self/task", thread.Name(), "children"))
		for _, field := range strings.Fields(string(raw)) {
			pid, err := strconv.Atoi(field)
			if err != nil || pid <= 1 {
				continue
			}
			child, err := markedRead(pid, "")
			if err != nil || child.parent != self || groupKeeperChildren.births[pid] == child.birth {
				continue
			}
			if child.zombie {
				_, _ = unix.Wait4(pid, nil, unix.WNOHANG, nil)
				continue
			}
			live = append(live, pid)
		}
	}
	return live
}
