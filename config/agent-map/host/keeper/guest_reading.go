package keeper

import (
	"encoding/json"
	"os"
	"path/filepath"
	"time"
)

const guestReadingFile = "ubuntu-reading.json"

// The already-running Ubuntu half supplies the guest counters. The app reader
// has no reason to start a distro just to see whether it has memory.
func (d *nativeFolder) saveGuestReading(reading Reading) {
	free, total := reading.Free[Local], reading.Total[Local]
	if total == 0 || free > total || reading.GuestMost == 0 {
		return
	}
	name := filepath.Join(d.path, guestReadingFile)
	if info, err := os.Stat(name); err == nil && time.Since(info.ModTime()) < WriteEvery {
		return
	}
	file, err := os.CreateTemp(d.path, ".ubuntu-reading-")
	if err != nil {
		return
	}
	defer os.Remove(file.Name())
	err = json.NewEncoder(file).Encode(reading)
	if file.Close() == nil && err == nil {
		_ = os.Rename(file.Name(), name)
	}
}
func AddGuestReading(root string, reading *Reading) bool {
	boot, err := folderBoot()
	if err != nil {
		return false
	}
	name := filepath.Join(root, "keeper-boot-"+boot, guestReadingFile)
	stat, err := os.Stat(name)
	if err != nil || stat.Size() > 4096 || time.Since(stat.ModTime()) > QuietAfter {
		return false
	}
	body, err := os.ReadFile(name)
	if err != nil {
		return false
	}
	var guest Reading
	if json.Unmarshal(body, &guest) != nil || guest.Total[Local] == 0 || guest.Free[Local] > guest.Total[Local] || guest.GuestMost == 0 {
		return false
	}
	if reading.Free == nil {
		reading.Free = Memory{}
	}
	if reading.Total == nil {
		reading.Total = Memory{}
	}
	reading.Free[Local], reading.Total[Local], reading.GuestMost = guest.Free[Local], guest.Total[Local], guest.GuestMost
	reading.GuestOwn = guest.GuestOwn
	return true
}
