package main

import (
	"syscall"
	"unsafe"
)

func terminalRaw() {
	kernel := syscall.NewLazyDLL("kernel32.dll")
	handle, _, _ := kernel.NewProc("GetStdHandle").Call(uintptr(^uint32(9)))
	var mode uint32
	if ok, _, err := kernel.NewProc("GetConsoleMode").Call(handle, uintptr(unsafe.Pointer(&mode))); ok == 0 {
		panic(err)
	}
	if ok, _, err := kernel.NewProc("SetConsoleMode").Call(handle, uintptr(mode&^6)); ok == 0 {
		panic(err)
	}
}
