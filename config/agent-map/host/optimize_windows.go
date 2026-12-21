package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"unsafe"

	w "golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"
	"golang.org/x/sys/windows/svc/mgr"
)

const currentVersion = `Software\Microsoft\Windows\CurrentVersion\`

func setting(out map[string]any) {
	key, err := registry.OpenKey(registry.CURRENT_USER, currentVersion+"GameDVR", registry.QUERY_VALUE)
	if err != nil {
		return
	}
	defer key.Close()
	if value, kind, e := key.GetIntegerValue("HistoricalCaptureEnabled"); e == nil && kind == registry.DWORD && value <= 1 {
		out["recording"] = value == 1
	}
}

func capture(out map[string]any) {
	h, e := w.OpenSCManager(nil, nil, w.SC_MANAGER_CONNECT|w.SC_MANAGER_ENUMERATE_SERVICE)
	if e != nil {
		return
	}
	m := mgr.Mgr{Handle: h}
	defer m.Disconnect()
	names, e := m.ListServices()
	if e != nil {
		return
	}
	pids := []uint32{}
	for _, name := range names {
		if !strings.HasPrefix(strings.ToLower(name), "bcastdvruserservice_") {
			continue
		}
		n, e := w.UTF16PtrFromString(name)
		if e != nil {
			return
		}
		handle, e := w.OpenService(h, n, w.SERVICE_QUERY_STATUS)
		if e != nil {
			return
		}
		service := mgr.Service{Handle: handle}
		status, e := service.Query()
		service.Close()
		if e != nil {
			return
		}
		if status.ProcessId != 0 {
			pids = append(pids, status.ProcessId)
		}
	}
	out["capture"] = pids
}

func startup(out map[string]any) {
	names := []string{}
	for _, root := range []registry.Key{registry.CURRENT_USER, registry.LOCAL_MACHINE} {
		for _, group := range []string{"Run", "Run32"} {
			access := uint32(registry.QUERY_VALUE)
			if group == "Run32" {
				if root == registry.CURRENT_USER {
					continue
				}
				access |= registry.WOW64_32KEY
			}
			run, e := registry.OpenKey(root, currentVersion+"Run", access)
			if e == registry.ErrNotExist {
				continue
			}
			if e != nil {
				return
			}
			defer run.Close()
			entries, e := run.ReadValueNames(0)
			if e != nil {
				return
			}
			key, e := registry.OpenKey(root, currentVersion+`Explorer\StartupApproved\`+group, registry.QUERY_VALUE)
			if e != nil && e != registry.ErrNotExist {
				return
			}
			if e == nil {
				defer key.Close()
			}
			for _, entry := range entries {
				if key != 0 {
					state, _, err := key.GetBinaryValue(entry)
					if err != registry.ErrNotExist && (err != nil || len(state) == 0 || (state[0] != 2 && state[0] != 6)) {
						continue
					}
				}
				cmd, _, err := run.GetStringValue(entry)
				if err != nil {
					continue
				}
				if expanded, err := registry.ExpandString(cmd); err == nil {
					cmd = expanded
				}
				cmd = strings.TrimSpace(cmd)
				if strings.HasPrefix(cmd, `"`) {
					cmd, _, _ = strings.Cut(cmd[1:], `"`)
				} else {
					cmd, _, _ = strings.Cut(cmd, " ")
				}
				if strings.EqualFold(filepath.Ext(cmd), ".exe") {
					names = append(names, filepath.Base(cmd))
				}
			}
		}
	}
	out["startup"] = names
}

func allocation(out map[string]any) {
	root, e := registry.OpenKey(registry.CURRENT_USER, currentVersion+"Lxss", registry.ENUMERATE_SUB_KEYS)
	if e == registry.ErrNotExist {
		out["installed"] = false
	}
	if e != nil {
		return
	}
	defer root.Close()
	entries, e := root.ReadSubKeyNames(0)
	if e != nil {
		return
	}
	for _, entry := range entries {
		key, e := registry.OpenKey(root, entry, registry.QUERY_VALUE)
		if e != nil {
			return
		}
		defer key.Close()
		name, _, e := key.GetStringValue("DistributionName")
		if e != nil {
			continue
		}
		if !strings.EqualFold(name, "Ubuntu") {
			continue
		}
		out["installed"] = true
		base, _, e := key.GetStringValue("BasePath")
		if e != nil {
			return
		}
		base = strings.TrimPrefix(base, `\\?\`)
		if !filepath.IsAbs(base) || len(filepath.VolumeName(base)) != 2 {
			return
		}
		file, _, err := key.GetStringValue("VhdFileName")
		if err == registry.ErrNotExist {
			file = "ext4.vhdx"
		}
		if file != filepath.Base(file) || !strings.EqualFold(filepath.Ext(file), ".vhdx") || strings.Contains(file, ":") {
			return
		}
		path, e := w.UTF16PtrFromString(filepath.Join(base, file))
		if e != nil {
			return
		}
		attr, e := w.GetFileAttributes(path)
		if e != nil || attr&(w.FILE_ATTRIBUTE_DIRECTORY|w.FILE_ATTRIBUTE_REPARSE_POINT) != 0 {
			return
		}
		var high uint32
		low, _, err := kernel.NewProc("GetCompressedFileSizeW").Call(uintptr(unsafe.Pointer(path)), uintptr(unsafe.Pointer(&high)))
		if uint32(low) != 0xffffffff || err == w.ERROR_SUCCESS {
			out["allocated"] = uint64(high)<<32 | uint64(uint32(low))
			out["volume"] = entry
		}
		return
	}
	out["installed"] = false
}

func optimizeRead(ids string) {
	out := map[string]any{}
	setting(out)
	capture(out)
	startup(out)
	allocation(out)
	memory := map[uint32]uintptr{}
	for _, id := range strings.Split(ids, ",") {
		pid, e := strconv.ParseUint(id, 10, 32)
		if e != nil {
			continue
		}
		if row, _, ok := measure(uint32(pid), nil); ok {
			memory[row.PID] = row.Memory
		}
	}
	out["memory"] = memory
	json.NewEncoder(os.Stdout).Encode(out)
}
