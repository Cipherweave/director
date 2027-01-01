package keeper

import (
	"bufio"
	"context"
	"io"
	"strings"
	"testing"
)

func launchLines(input io.Reader) <-chan string {
	lines := make(chan string, 16)
	go func() {
		defer close(lines)
		scanner := bufio.NewScanner(input)
		for scanner.Scan() {
			select {
			case lines <- scanner.Text():
			default:
			}
		}
	}()
	return lines
}

func launchExpect(t *testing.T, ctx context.Context, lines <-chan string, want string) {
	t.Helper()
	var seen []string
	for {
		select {
		case line, ok := <-lines:
			if !ok {
				t.Fatalf("terminal closed before %q, read %q", want, seen)
			}
			seen = append(seen, line)
			if strings.Contains(line, want) {
				return
			}
		case <-ctx.Done():
			t.Fatalf("waiting for %q, read %q: %v", want, seen, ctx.Err())
		}
	}
}
