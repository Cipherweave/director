package main

import (
	"bufio"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
)

// A chat in Ubuntu reaches the app through the session's own owner, which lives as long as the
// program: the owner listens on a private socket in Ubuntu, and each hook connects to it. The owner
// passes the call on its error output, where the app already reads its lines. The answer to a command
// comes back on its input beside the terminal frames; a hook gets none. Before this every hook (several a second while an
// answer is written) started the Windows helper, and Windows checked each start: a busy processor.

// relayWait is how long a hook waits for the app's answer: within the 15 seconds a hook lives.
var relayWait = 14 * time.Second

// relayReadMax bounds what one hook connection may send; a line over relayMostBytes is refused.
const relayReadMax = 1 << 20

type hookRelay struct {
	ln      net.Listener
	path    string
	caller  string
	send    func([]byte)
	mu      sync.Mutex
	next    uint64
	waiting map[uint64]chan relayReply
	ended   bool
}

// relayDir is this user's own folder for the socket: in the runtime folder Linux gives each user,
// else in the temporary folder. Nobody else may read or enter it.
func relayDir() (string, error) {
	base := os.Getenv("XDG_RUNTIME_DIR")
	name := "director"
	if info, err := os.Stat(base); base == "" || !filepath.IsAbs(base) || err != nil || !info.IsDir() || syscall.Access(base, 7) != nil {
		base, name = os.TempDir(), "director-"+strconv.Itoa(os.Getuid())
	}
	dir := filepath.Join(base, name)
	if err := os.Mkdir(dir, 0o700); err != nil && !errors.Is(err, os.ErrExist) {
		return "", err
	}
	info, err := os.Lstat(dir)
	if err != nil {
		return "", err
	}
	st, ok := info.Sys().(*syscall.Stat_t)
	if !info.IsDir() || !ok || int(st.Uid) != os.Getuid() {
		return "", errors.New("relay folder not ours")
	}
	if info.Mode().Perm() != 0o700 {
		if err := os.Chmod(dir, 0o700); err != nil {
			return "", err
		}
	}
	return dir, nil
}

// startRelay listens and tells the program where (DIRECTOR_RELAY). send writes one line to the app.
func startRelay(caller string, send func([]byte)) (*hookRelay, error) {
	dir, err := relayDir()
	if err != nil {
		return nil, err
	}
	sweepRelays(dir)
	var id [8]byte
	if _, err := rand.Read(id[:]); err != nil {
		return nil, err
	}
	path := filepath.Join(dir, fmt.Sprintf("relay-%d-%s.sock", os.Getpid(), hex.EncodeToString(id[:])))
	ln, err := net.Listen("unix", path)
	if err != nil {
		return nil, err
	}
	if err := os.Chmod(path, 0o600); err != nil {
		ln.Close()
		return nil, err
	}
	r := &hookRelay{ln: ln, path: path, caller: caller, send: send, waiting: map[uint64]chan relayReply{}}
	go r.serve()
	return r, nil
}

// sweepRelays removes the sockets of owners that were killed before they could.
func sweepRelays(dir string) {
	names, _ := filepath.Glob(filepath.Join(dir, "relay-*.sock"))
	for _, name := range names {
		pid, err := strconv.Atoi(strings.SplitN(strings.TrimPrefix(filepath.Base(name), "relay-"), "-", 2)[0])
		if err == nil && pid > 0 && syscall.Kill(pid, 0) == syscall.ESRCH {
			os.Remove(name)
		}
	}
}

func (r *hookRelay) serve() {
	for {
		c, err := r.ln.Accept()
		if err != nil {
			if errors.Is(err, net.ErrClosed) {
				return
			}
			time.Sleep(10 * time.Millisecond)
			continue
		}
		go r.handle(c)
	}
}

type relayAnswer struct {
	Ok     bool            `json:"ok"`
	Result json.RawMessage `json:"result,omitempty"`
	Error  string          `json:"error,omitempty"`
}

func (r *hookRelay) handle(c net.Conn) {
	defer c.Close()
	c.SetDeadline(time.Now().Add(relayWait + time.Second))
	// The whole line is read (up to relayReadMax, so memory stays bounded), then measured: a cut
	// line used to fail to parse and read as "Invalid arguments".
	line, err := bufio.NewReader(io.LimitReader(c, relayReadMax)).ReadBytes('\n')
	if err != nil && !(errors.Is(err, io.EOF) && len(line) > 0) {
		return
	}
	var input struct {
		Caller string   `json:"caller"`
		Args   []string `json:"args"`
	}
	answer := relayAnswer{Error: "Session ended."}
	if len(line) > relayMostBytes {
		answer.Error = sizeMessage(len(line), relayMostBytes)
	} else if json.Unmarshal(line, &input) != nil || len(input.Args) == 0 {
		answer.Error = "Invalid arguments"
	} else if input.Caller == r.caller {
		if input.Args[0] == "--director-hook" && (len(input.Args) != 3 || (input.Args[2] != "rows" && input.Args[2] != "finish")) {
			// Only to look at: nobody waits for an answer, and there is none.
			if line, err := json.Marshal(map[string]any{"call": map[string]any{"id": 0, "args": input.Args}}); err == nil {
				r.send(line)
			}
			return
		}
		answer = r.call(input.Args)
	}
	json.NewEncoder(c).Encode(answer)
}

// call passes the arguments to the app and waits for its answer. The caller token stays here: the
// app knows whose program this is from the line it read.
func (r *hookRelay) call(args []string) relayAnswer {
	reply := make(chan relayReply, 1)
	r.mu.Lock()
	if r.ended {
		r.mu.Unlock()
		return relayAnswer{Error: "Session ended."}
	}
	r.next++
	id := r.next
	r.waiting[id] = reply
	r.mu.Unlock()
	line, err := json.Marshal(map[string]any{"call": map[string]any{"id": id, "args": args}})
	if err == nil {
		r.send(line)
	}
	timer := time.NewTimer(relayWait)
	defer timer.Stop()
	select {
	case got, ok := <-reply:
		if ok {
			return relayAnswer{Ok: got.Ok, Result: got.Result, Error: got.Error}
		}
	case <-timer.C:
	}
	r.mu.Lock()
	delete(r.waiting, id)
	r.mu.Unlock()
	return relayAnswer{Error: "Director did not answer."}
}

// deliver takes one answer the app wrote on the input.
func (r *hookRelay) deliver(got relayReply) {
	r.mu.Lock()
	reply := r.waiting[got.ID]
	delete(r.waiting, got.ID)
	r.mu.Unlock()
	if reply != nil {
		reply <- got
	}
}

// end stops listening and frees every hook still waiting: the app is gone or the program ended.
func (r *hookRelay) end() {
	r.mu.Lock()
	if r.ended {
		r.mu.Unlock()
		return
	}
	r.ended = true
	for id, reply := range r.waiting {
		close(reply)
		delete(r.waiting, id)
	}
	r.mu.Unlock()
	r.ln.Close()
	os.Remove(r.path)
}

// openRelay starts the relay of a chat in Ubuntu when the app reads it (DIRECTOR_HOOK_RELAY=1).
// Without one every hook falls back to the Windows helper, as before.
func openRelay() *hookRelay {
	wanted := os.Getenv("DIRECTOR_HOOK_RELAY") == "1"
	os.Unsetenv("DIRECTOR_HOOK_RELAY")
	os.Unsetenv("DIRECTOR_RELAY")
	caller := os.Getenv("DIRECTOR_CALLER")
	if !wanted || caller == "" || os.Getenv("DIRECTOR_WINDOWS") == "" {
		return nil
	}
	r, err := startRelay(caller, errLine)
	if err != nil {
		diagnostic("hook relay", err)
		return nil
	}
	relayReplies, relayEnded = r.deliver, r.end
	os.Setenv("DIRECTOR_RELAY", r.path)
	return r
}

// dialRelay reaches the session's owner, quickly or not at all.
func dialRelay() (net.Conn, error) {
	return net.DialTimeout("unix", os.Getenv("DIRECTOR_RELAY"), 500*time.Millisecond)
}

// relayFallback notes, in the user's own folder, that a hook had to start the Windows helper.
func relayFallback(kind string, cause error) {
	dir, err := relayDir()
	if err != nil {
		return
	}
	path := filepath.Join(dir, "relay.log")
	if info, err := os.Stat(path); err == nil && info.Size() > 1<<20 {
		os.Remove(path)
	}
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_APPEND|os.O_CREATE, 0o600)
	if err != nil {
		return
	}
	defer f.Close()
	fmt.Fprintf(f, "%s %s: no relay (%v), the Windows helper carries it\n", time.Now().UTC().Format(time.RFC3339), kind, cause)
}
