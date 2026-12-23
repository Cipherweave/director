// The waiter of a Claude chat: a hook command with asyncRewake, which Claude leaves running in the
// background. It asks the app once a second whether the chat has news while at rest. Given words,
// it prints them and ends with 2, which wakes the chat with them. In every other case it ends
// quietly with 0.
package main

import (
	"encoding/json"
	"fmt"
	"io"
	"os"
	"regexp"
	"runtime"
	"strconv"
	"time"
)

var (
	askEvery = time.Second
	// Unanswered calls in a row before it gives up: the app is gone.
	askTries = 120
)

var claudeVersion = regexp.MustCompile(`^claude-code_(\d+)-(\d+)-(\d+)`)

// backgrounds says whether this Claude runs such a hook in the background. An older one would wait
// for it and be blocked, so there it ends at once. Claude names its version to what it starts.
func backgrounds(agent string) bool {
	m := claudeVersion.FindStringSubmatch(agent)
	if m == nil {
		return false
	}
	var v [3]int
	for i := range v {
		v[i], _ = strconv.Atoi(m[i+1])
	}
	return v[0] > 2 || v[0] == 2 && (v[1] > 1 || v[1] == 1 && v[2] >= 333)
}

// reach is the way to the app. In Ubuntu only the session's own owner: starting the Windows helper
// every second would keep the antivirus busy.
func reach() (io.ReadWriteCloser, error) {
	if os.Getenv("DIRECTOR_RELAY") != "" {
		return dialRelay()
	}
	if runtime.GOOS != "windows" && os.Getenv("DIRECTOR_WINDOWS") != "" {
		return nil, fmt.Errorf("no relay")
	}
	return connect(os.Getenv("DIRECTOR_SOCKET"))
}

func waitForNews(in io.Reader, out io.Writer) int {
	var event struct {
		Session string `json:"session_id"`
		Name    string `json:"hook_event_name"`
		Agent   string `json:"agent_id"`
	}
	if !backgrounds(os.Getenv("AI_AGENT")) || json.NewDecoder(io.LimitReader(in, 8<<20)).Decode(&event) != nil {
		return 0
	}
	data, err := json.Marshal(map[string]any{
		"session_id": event.Session, "hook_event_name": "DirectorWait", "from": event.Name,
		"agent_id": event.Agent, "born": time.Now().UnixMilli(),
	})
	if err != nil {
		return 0
	}
	input := map[string]any{"caller": os.Getenv("DIRECTOR_CALLER"), "args": []string{"--director-hook", string(data)}}
	for failed := 0; failed < askTries; time.Sleep(askEvery) {
		var reply struct {
			Ok     bool
			Result *struct {
				Wake string
				Stop bool
			}
		}
		c, err := reach()
		if err == nil {
			// The app answers at once; one that does not is asked again.
			late := time.AfterFunc(15*time.Second, func() { c.Close() })
			if err = json.NewEncoder(c).Encode(input); err == nil {
				err = json.NewDecoder(c).Decode(&reply)
			}
			late.Stop()
			c.Close()
		}
		if err != nil || !reply.Ok {
			failed++
			continue
		}
		failed = 0
		if r := reply.Result; r != nil {
			if r.Stop {
				return 0
			}
			if r.Wake != "" {
				fmt.Fprintln(out, r.Wake)
				return 2
			}
		}
	}
	return 0
}
