package main

import (
	"bytes"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"strings"
	"unsafe"

	w "golang.org/x/sys/windows"
)

func exclusive(path string) (*os.File, func() bool) {
	p, e := w.UTF16PtrFromString(path)
	if e != nil {
		return nil, nil
	}
	access := uint32(w.GENERIC_READ | w.DELETE)
	if filepath.Base(path) == ".director-updates" {
		access = w.GENERIC_READ | w.FILE_APPEND_DATA
	}
	h, e := w.CreateFile(p, access, 0, nil, w.OPEN_EXISTING, w.FILE_FLAG_OPEN_REPARSE_POINT, 0)
	if e != nil {
		return nil, nil
	}
	var info w.ByHandleFileInformation
	// Windows refuses this list in memory that does not begin at a multiple of eight.
	var streams [512]uint64
	var final [32768]uint16
	n, err := w.GetFinalPathNameByHandle(h, &final[0], uint32(len(final)), 0)
	if err != nil || n >= uint32(len(final)) || w.UTF16ToString(final[:]) != `\\?\`+path ||
		w.GetFileInformationByHandle(h, &info) != nil || info.NumberOfLinks != 1 ||
		info.FileAttributes&(w.FILE_ATTRIBUTE_REPARSE_POINT|w.FILE_ATTRIBUTE_DIRECTORY) != 0 ||
		w.GetFileInformationByHandleEx(h, w.FileStreamInfo, (*byte)(unsafe.Pointer(&streams[0])), uint32(unsafe.Sizeof(streams))) != nil ||
		*(*uint32)(unsafe.Pointer(&streams[0])) != 0 {
		w.CloseHandle(h)
		return nil, nil
	}
	return os.NewFile(uintptr(h), path), func() bool {
		flag := byte(1)
		return w.SetFileInformationByHandle(h, w.FileDispositionInfo, &flag, 1) == nil
	}
}

func note(f *os.File, line []byte) error {
	if _, err := f.Seek(0, io.SeekEnd); err != nil {
		return err
	}
	_, err := f.Write(line)
	return err
}

func hashProgram(path string) string {
	f, e := os.Open(path)
	if e != nil {
		return ""
	}
	defer f.Close()
	return digest(f)
}

func parentIs(path string) bool {
	h, err := w.OpenProcess(w.PROCESS_QUERY_LIMITED_INFORMATION, false, uint32(os.Getppid()))
	if err != nil {
		return false
	}
	defer w.CloseHandle(h)
	var buf [32768]uint16
	n := uint32(len(buf))
	return w.QueryFullProcessImageName(h, 0, &buf[0], &n) == nil && strings.EqualFold(w.UTF16ToString(buf[:n]), path)
}

func installer(path string) string {
	if !parentIs(path) {
		return ""
	}
	f, e := os.Open(path)
	if e != nil {
		return ""
	}
	defer f.Close()
	header, e := io.ReadAll(io.LimitReader(f, 2<<20))
	if e != nil || !bytes.HasPrefix(header, []byte("MZ")) || !bytes.Contains(header, []byte("NullsoftInst")) {
		return ""
	}
	if _, e := f.Seek(0, io.SeekStart); e != nil {
		return ""
	}
	return digest(f)
}

// Only the packaged helper beside the marked installation can use its private update cache.
func updateCache(args []string) {
	self, e := os.Executable()
	if e != nil || len(args) < 3 {
		return
	}
	app := filepath.Clean(filepath.Join(filepath.Dir(self), "../../.."))
	base := filepath.Dir(app)
	product := filepath.Base(base)
	marker, err := os.ReadFile(filepath.Join(app, ".director-install"))
	channel := strings.ReplaceAll(strings.ToLower(product), " ", "-")
	if err != nil || string(marker) != channel+".private.v1" || (product != "Director" && product != "Director Dev") ||
		base != filepath.Join(os.Getenv("LOCALAPPDATA"), product) || filepath.Base(app) != "app" {
		return
	}
	if real, e := filepath.EvalSymlinks(base); e != nil || real != base {
		return
	}
	history := filepath.Join(base, ".director-updates")
	current := args[1]
	if !versionPattern.MatchString(current) {
		return
	}
	if args[0] == "record" {
		// Append only. A broken or nonsequential history will never authorize a removal.
		setup := installer(args[2])
		if setup == "" {
			return
		}
		data, _ := json.Marshal(receipt{current, setup, hashProgram(filepath.Join(app, product+".exe"))})
		if _, err := os.Lstat(history); os.IsNotExist(err) {
			if f, e := os.OpenFile(history, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600); e == nil {
				f.Close()
			}
		}
		if f, _ := exclusive(history); f != nil {
			defer f.Close()
			note(f, append(data, '\n'))
		}
		return
	}
	if !parentIs(filepath.Join(app, product+".exe")) {
		return
	}
	f, _ := exclusive(history)
	if f == nil {
		return
	}
	defer f.Close()
	if st, e := f.Stat(); e != nil || st.Size() >= 1<<20 {
		return
	}
	d := json.NewDecoder(io.LimitReader(f, 1<<20))
	var list []receipt
	for {
		var r receipt
		err := d.Decode(&r)
		if err == io.EOF {
			break
		}
		if err != nil || len(list) >= 1000 {
			return
		}
		if len(list) == 0 || list[len(list)-1] != r {
			list = append(list, r)
		}
	}
	allowed := candidates(list, current, product)
	if len(allowed) == 0 {
		return
	}
	dir := filepath.Join(base, "updates")
	var approved *updateFile
	if args[0] == "remove" {
		if json.Unmarshal([]byte(args[2]), &approved) != nil || approved == nil {
			return
		}
	} else if args[0] != "preview" {
		return
	}
	items := []updateFile{}
	for name, hash := range allowed {
		if approved != nil && approved.Name != name {
			continue
		}
		if item, ok := inspectUpdate(dir, name, hash, exclusive, approved); ok {
			items = append(items, item)
		}
	}
	json.NewEncoder(os.Stdout).Encode(items)
}
