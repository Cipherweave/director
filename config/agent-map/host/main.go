// Director's private command and per-session process owner.
package main

import (
	"encoding/json"
	"fmt"
	"io"
	"os"
	"time"
)

func main() {
	args := os.Args[1:]
	if len(args) >= 3 && args[0] == "--host" {
		if run(args[1], args[2:]) {
			return
		}
		os.Exit(1)
	}
	time.AfterFunc(15*time.Second, func() { os.Exit(1) })
	c, err := connect(os.Getenv("DIRECTOR_SOCKET"))
	if err == nil {
		defer c.Close()
		input := map[string]any{"caller": os.Getenv("DIRECTOR_CALLER"), "args": args}
		var reply struct {
			Ok     bool
			Result json.RawMessage
			Error  string
		}
		if json.NewEncoder(c).Encode(input) == nil && json.NewDecoder(c).Decode(&reply) == nil {
			if reply.Ok {
				fmt.Println(string(reply.Result))
				return
			}
			fmt.Fprintln(os.Stderr, reply.Error)
			os.Exit(1)
		}
	}
	fmt.Fprintln(os.Stderr, "Director is not running or unavailable. Start this copy of Director.")
	os.Exit(1)
}

func forward(input *os.File, output *os.File, mode string, resize func(uint16, uint16) error) <-chan struct{} {
	done := make(chan struct{})
	go func() {
		if mode == "shell" {
			dec := json.NewDecoder(os.Stdin)
			for {
				var frame struct {
					Data       string
					Rows, Cols uint16
				}
				if dec.Decode(&frame) != nil {
					break
				}
				if frame.Rows > 0 && frame.Cols > 0 {
					resize(frame.Rows, frame.Cols)
				}
				if len(frame.Data) > 0 {
					if _, err := io.WriteString(input, frame.Data); err != nil {
						break
					}
				}
			}
		} else {
			io.Copy(input, os.Stdin)
		}
		input.Close()
		if mode != "list" {
			close(done)
		}
	}()
	go io.Copy(os.Stdout, output)
	return done
}
