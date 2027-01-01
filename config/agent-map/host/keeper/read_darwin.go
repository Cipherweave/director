package keeper

import (
	"fmt"

	"golang.org/x/sys/unix"
)

func bootClock() (int64, int64, error) {
	var ts unix.Timespec
	err := unix.ClockGettime(unix.CLOCK_MONOTONIC_RAW, &ts)
	return ts.Sec, ts.Nsec, err
}

func readNative(_ Reader, _ bool) (Reading, error) {
	total, err := unix.SysctlUint64("hw.memsize")
	if err != nil {
		return Reading{}, fmt.Errorf("hw.memsize: %w", err)
	}
	percent, err := unix.SysctlUint32("kern.memorystatus_level")
	if err != nil {
		return Reading{}, fmt.Errorf("kern.memorystatus_level: %w", err)
	}
	r, err := darwinMemory(uint64(percent), total)
	if err != nil {
		return Reading{}, err
	}
	r.At, err = ReadingTime()
	return r, err
}
