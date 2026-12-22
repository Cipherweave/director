package main

import "fmt"

// A request's text goes to the app as program arguments, which Linux caps near 128 KB each, so the
// most a person or agent can send is a little below that. The app's own line limit is higher.
const requestMostBytes = 112 * 1024

// relayMostBytes is the most of one request line the owner's relay reads (relay_linux.go).
const relayMostBytes = 64 * 1024

func requestBytes(args []string) int {
	size := 0
	for _, arg := range args {
		size += len(arg)
	}
	return size
}

// sizeMessage is the one answer to a request over a layer's limit, the same on every path.
func sizeMessage(size, most int) string {
	return fmt.Sprintf("This request is %d KB; the most is %d KB. Put the long text in a file and pass its path.",
		(size+1023)/1024, most/1024)
}

// requestTooLong says so in words, before anything is sent, so a long brief is never read as
// "Director is not running".
func requestTooLong(args []string) string {
	size := requestBytes(args)
	if size <= requestMostBytes {
		return ""
	}
	return sizeMessage(size, requestMostBytes)
}
