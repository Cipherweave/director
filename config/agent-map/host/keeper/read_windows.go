package keeper

import (
	"fmt"
	"math"
	"runtime"
	"strings"
	"sync"
	"unsafe"

	"golang.org/x/sys/windows"
)

var (
	readPerformance = windows.NewLazySystemDLL("psapi.dll").NewProc("GetPerformanceInfo")
	readUptime      = windows.NewLazySystemDLL("kernel32.dll").NewProc("GetTickCount64")
	readVM          struct {
		sync.Mutex
		buffer []byte
	}
)

type performanceSample struct {
	Size                                                                           uint32
	Commit, Limit, Peak, Physical, Available, Cache, Kernel, Paged, Nonpaged, Page uintptr
	Handles, Processes, Threads                                                    uint32
}

func bootClock() (int64, int64, error) {
	low, high, _ := readUptime.Call()
	ms := uint64(low)
	if unsafe.Sizeof(low) == 4 {
		ms |= uint64(high) << 32
	}
	return int64(ms / 1000), int64(ms%1000) * 1e6, nil
}

func (p performanceSample) limits() (Reading, error) {
	page := uint64(p.Page)
	if page == 0 || p.Limit == 0 || p.Physical == 0 || p.Commit > p.Limit || p.Available > p.Physical ||
		uint64(max(p.Physical, p.Limit)) > math.MaxUint64/page {
		return Reading{}, fmt.Errorf("invalid GetPerformanceInfo counters")
	}
	return Reading{
		Free:  Memory{Physical: uint64(p.Available) * page, Commit: uint64(p.Limit-p.Commit) * page},
		Total: Memory{Physical: uint64(p.Physical) * page, Commit: uint64(p.Limit) * page},
	}, nil
}

func wslMemory() (Memory, error) {
	readVM.Lock()
	defer readVM.Unlock()
	if readVM.buffer == nil {
		readVM.buffer = make([]byte, 256<<10)
	}
	for {
		var length uint32
		err := windows.NtQuerySystemInformation(windows.SystemProcessInformation, unsafe.Pointer(&readVM.buffer[0]), uint32(len(readVM.buffer)), &length)
		if err == windows.STATUS_INFO_LENGTH_MISMATCH && len(readVM.buffer) < 16<<20 {
			readVM.buffer = make([]byte, max(2*len(readVM.buffer), min(int(length), 16<<20)))
			continue
		}
		if err != nil {
			return nil, fmt.Errorf("read Windows process counters: %w", err)
		}
		if uint64(length) > uint64(len(readVM.buffer)) {
			return nil, fmt.Errorf("Windows process list length exceeds buffer")
		}
		return parseWindowsProcesses(readVM.buffer[:length])
	}
}

func parseWindowsProcesses(buffer []byte) (Memory, error) {
	size := int(unsafe.Sizeof(windows.SYSTEM_PROCESS_INFORMATION{}))
	base := uintptr(unsafe.Pointer(unsafe.SliceData(buffer)))
	var resident, promised uint64
	found := false
	for offset := 0; ; {
		if len(buffer)-offset < size {
			return nil, fmt.Errorf("short Windows process record")
		}
		p := (*windows.SYSTEM_PROCESS_INFORMATION)(unsafe.Pointer(&buffer[offset]))
		name := p.ImageName
		if name.Length != 0 {
			start := uintptr(unsafe.Pointer(name.Buffer))
			if start < base || start-base > uintptr(len(buffer)) || uintptr(name.Length) > uintptr(len(buffer))-(start-base) || start%2 != 0 || name.Length%2 != 0 {
				return nil, fmt.Errorf("invalid Windows process name")
			}
			switch strings.ToLower(name.String()) {
			case "vmmem", "vmmemwsl", "vmmem.exe", "vmmemwsl.exe":
				if math.MaxUint64-resident < uint64(p.WorkingSetSize) || math.MaxUint64-promised < uint64(p.PrivatePageCount) {
					return nil, fmt.Errorf("Windows WSL counters overflow")
				}
				found = true
				resident += uint64(p.WorkingSetSize)
				promised += uint64(p.PrivatePageCount)
			}
		}
		step := int(p.NextEntryOffset)
		if step == 0 {
			break
		}
		if step < size || step%int(unsafe.Alignof(*p)) != 0 || step > len(buffer)-offset {
			return nil, fmt.Errorf("invalid Windows process record offset")
		}
		offset += step
	}
	runtime.KeepAlive(buffer)
	if !found {
		return nil, nil
	}
	return Memory{Physical: resident, Commit: promised}, nil
}

// ReadWindows samples all Windows counters synchronously for diagnostics.
func ReadWindows() (Reading, error) {
	held, err := wslMemory()
	if err != nil {
		return Reading{}, err
	}
	return readWindowsLimits(held)
}

func readWindowsPerformance() (performanceSample, error) {
	var p performanceSample
	p.Size = uint32(unsafe.Sizeof(p))
	ok, _, err := readPerformance.Call(uintptr(unsafe.Pointer(&p)), uintptr(p.Size))
	if ok == 0 {
		return performanceSample{}, fmt.Errorf("GetPerformanceInfo: %w", err)
	}
	return p, nil
}

func readWindowsLimits(held Memory) (Reading, error) {
	p, err := readWindowsPerformance()
	if err != nil {
		return Reading{}, err
	}
	return windowsReading(p, held)
}

func windowsReading(p performanceSample, held Memory) (Reading, error) {
	r, err := p.limits()
	if err != nil {
		return Reading{}, err
	}
	r.GuestHolds = held
	r.At, err = ReadingTime()
	return r, err
}

func readNative(_ Reader, quick bool) (Reading, error) {
	if quick {
		return readWindowsLimits(nil)
	}
	return ReadWindows()
}

// WindowsReader is the reader of a Windows keeper and of the Windows half of one in Ubuntu. The walk
// through all programs, for what WSL holds, is done only when somebody asks for a place: nothing
// runs between two calls, however many keepers there are.
type WindowsReader struct{ physical performanceSample }

func NewWindowsReader() (*WindowsReader, error) {
	physical, err := readWindowsPerformance()
	if err != nil {
		return nil, err
	}
	return &WindowsReader{physical: physical}, nil
}

func (r *WindowsReader) Read() (Reading, error) {
	// A walk that fails leaves the value out; the rule then counts the whole need.
	held, _ := wslMemory()
	result, err := r.readLimits()
	if err != nil {
		return Reading{}, err
	}
	result.GuestHolds = held
	return result, nil
}

func (r *WindowsReader) Quick() (Reading, error) { return r.readLimits() }

// The native basic performance class returns only the live page counters.
// The documented PSAPI call remains the fallback for other Windows versions.
func (r *WindowsReader) readLimits() (Reading, error) {
	const systemBasicPerformanceInformation = 0x7b
	var basic struct {
		Available, Committed, Limit, Peak uintptr
	}
	var length uint32
	size := uint32(unsafe.Sizeof(basic))
	err := windows.NtQuerySystemInformation(systemBasicPerformanceInformation, unsafe.Pointer(&basic), size, &length)
	if err == nil && length == size {
		p := r.physical
		p.Available, p.Commit, p.Limit = basic.Available, basic.Committed, basic.Limit
		if reading, err := windowsReading(p, nil); err == nil {
			return reading, nil
		}
	}
	return readWindowsLimits(nil)
}
