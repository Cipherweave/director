package main

import (
	"os"
	"os/exec"
)

func terminalRaw() {
	raw := exec.Command("stty", "-echo", "-icanon", "min", "1", "time", "0")
	raw.Stdin = os.Stdin
	if err := raw.Run(); err != nil {
		panic(err)
	}
}
