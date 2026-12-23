package main

import (
	"os"
	"strings"
	"unsafe"

	w "golang.org/x/sys/windows"
)

// birth tells a reused process number from the same process.
func birth(pid int) (uint64, bool) {
	h, err := w.OpenProcess(w.PROCESS_QUERY_LIMITED_INFORMATION|w.SYNCHRONIZE, false, uint32(pid))
	if err != nil {
		return 0, false
	}
	defer w.CloseHandle(h)
	var made, gone, kernel, user w.Filetime
	if w.GetProcessTimes(h, &made, &gone, &kernel, &user) != nil {
		return 0, false
	}
	at := uint64(made.HighDateTime)<<32 | uint64(made.LowDateTime)
	// A program that ended is still found while somebody holds it.
	state, _ := w.WaitForSingleObject(h, 0)
	return at, state == uint32(w.WAIT_TIMEOUT)
}

// above lists the programs between this step and its chat's host. Windows gives an orphan to nobody,
// it only keeps the number of its parent. Alone: the program that started this one is gone.
func above() (links []link, alone bool) {
	snapshot, err := w.CreateToolhelp32Snapshot(w.TH32CS_SNAPPROCESS, 0)
	if err != nil {
		return nil, false
	}
	defer w.CloseHandle(snapshot)
	parents, names := map[int]int{}, map[int]string{}
	entry := w.ProcessEntry32{}
	entry.Size = uint32(unsafe.Sizeof(entry))
	for err = w.Process32First(snapshot, &entry); err == nil; err = w.Process32Next(snapshot, &entry) {
		parents[int(entry.ProcessID)], names[int(entry.ProcessID)] = int(entry.ParentProcessID), w.UTF16ToString(entry.ExeFile[:])
	}
	me := os.Getpid()
	younger, _ := birth(me)
	for pid := parents[me]; len(links) < 64; pid = parents[pid] {
		at, ok := birth(pid)
		if !ok || at > younger {
			break
		}
		if strings.EqualFold(names[pid], names[me]) {
			return links, false
		}
		links, younger = append(links, link{pid, at}), at
	}
	return links, len(links) == 0
}

func ownLog() string {
	h := w.Handle(os.Stdout.Fd())
	if kind, err := w.GetFileType(h); err != nil || kind != w.FILE_TYPE_DISK {
		return ""
	}
	path := make([]uint16, w.MAX_LONG_PATH)
	n, err := w.GetFinalPathNameByHandle(h, &path[0], uint32(len(path)), 0)
	if err != nil || n == 0 || int(n) > len(path) {
		return ""
	}
	name := w.UTF16ToString(path[:n])
	if rest, ok := strings.CutPrefix(name, `\\?\UNC\`); ok {
		return `\\` + rest
	}
	return strings.TrimPrefix(name, `\\?\`)
}
