package main

import "syscall"

func endsWithUs() *syscall.SysProcAttr { return &syscall.SysProcAttr{Setsid: true} }

// ownSession starts a command in a session of its own. macOS has no setsid command.
const ownSession = `/usr/bin/perl -MPOSIX -e 'POSIX::setsid(); exec @ARGV'`

func gone(pid int) bool { _, ok := birth(pid); return !ok }
