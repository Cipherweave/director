//go:build linux || darwin

package keeper

import (
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"strconv"
	"strings"
)

const keeperGroupMark = "DIRECTOR_KEEPER_GROUP="

type markedMember struct {
	pid, parent                     int
	birth                           string
	marked, zombie                  bool
	adoptable, ownChild, unreadable bool
}

type markedGroup struct {
	name                    string
	root                    int
	known                   map[int]string
	term                    map[string]bool
	adopting, sawDescendant bool
	// unread: a program of this person could not be looked at, and may be one of the group.
	unread bool
}

func makeMarkedGroup(id string) (Group, error) {
	var seed [16]byte
	if _, err := rand.Read(seed[:]); err != nil {
		return nil, fmt.Errorf("name marked group: %w", err)
	}
	number := hex.EncodeToString(seed[:])
	backend := &markedGroup{name: id + "-" + number, known: map[int]string{}, term: map[string]bool{}}
	return &processGroup{id: Identity{How: "mark", Name: id, Number: number}, backend: backend}, nil
}

func (g *markedGroup) start(cmd *exec.Cmd) (func(bool) error, error) {
	env := cmd.Environ()
	for i := len(env) - 1; i >= 0; i-- {
		if strings.HasPrefix(env[i], keeperGroupMark) {
			env = append(env[:i], env[i+1:]...)
		}
	}
	env = append(env, keeperGroupMark+g.name)
	return startUnixGate(cmd, env, func(pid int) error {
		member, err := markedRead(pid, g.name)
		if err == nil {
			g.root = pid
			g.known[pid] = member.birth
		}
		return err
	})
}

func (g *markedGroup) matches(all []markedMember) []markedMember {
	members := make([]markedMember, 0)
	for {
		before := len(g.known)
		for _, member := range all {
			if member.ownChild && member.pid != g.root {
				continue
			}
			adopted := g.adopting && member.adoptable && member.parent == os.Getpid()
			if adopted || member.marked || g.known[member.pid] == member.birth || g.known[member.parent] != "" {
				g.known[member.pid] = member.birth
			}
		}
		if len(g.known) == before {
			break
		}
	}
	for _, member := range all {
		if g.known[member.pid] == member.birth {
			members = append(members, member)
		}
	}
	return members
}

func (g *markedGroup) prune(all []markedMember) {
	current := make(map[int]string, len(all))
	for _, member := range all {
		current[member.pid] = member.birth
	}
	for pid, birth := range g.known {
		if current[pid] != birth {
			delete(g.known, pid)
		}
	}
}

func groupMarkMatches(value, name string) bool {
	if value == keeperGroupMark+name {
		return true
	}
	// A trailing dash denotes a request whose published nonce was lost.
	if !strings.HasSuffix(name, "-") {
		return false
	}
	nonce, ok := strings.CutPrefix(value, keeperGroupMark+name)
	_, err := hex.DecodeString(nonce)
	return ok && len(nonce) == 32 && err == nil
}

func findMarkedGroup(id Identity) (Group, error) {
	if !groupID.MatchString(id.Name) {
		return nil, groupBadID(id.Name)
	}
	if id.How == "mark" {
		if _, err := hex.DecodeString(id.Number); len(id.Number) != 32 || err != nil {
			return nil, groupBadID(id.Number)
		}
	}
	members, err := markedSnapshot(id.Name + "-" + id.Number)
	if err != nil {
		return nil, err
	}
	for _, member := range members {
		if (member.marked || member.unreadable) && !member.zombie {
			return nil, errGroupUncertain
		}
	}
	return nil, ErrGone
}

func (g *markedGroup) held() (Memory, error) {
	members, err := g.members()
	if err != nil {
		return nil, err
	}
	var total uint64
	for _, member := range members {
		bytes, err := markedResident(member.pid)
		current, checkErr := markedRead(member.pid, "")
		if errors.Is(checkErr, os.ErrNotExist) ||
			(checkErr == nil && (current.birth != member.birth || current.zombie)) {
			continue
		}
		if err := errors.Join(err, checkErr); err != nil {
			return nil, fmt.Errorf("read group member %d memory: %w", member.pid, err)
		}
		total += bytes
	}
	return Memory{Local: total}, nil
}

func (g *markedGroup) empty() (bool, error) {
	members, err := g.members()
	if err != nil || len(members) != 0 {
		return false, err
	}
	// A Mac does not hand orphans to the keeper. What was seen of the group has ended, and the same
	// look decides here as in findMarkedGroup: only what could not be read leaves a doubt.
	if g.sawDescendant && g.unread && !g.adopting {
		return false, errGroupUncertain
	}
	return true, nil
}

func memberKey(member markedMember) string { return strconv.Itoa(member.pid) + ":" + member.birth }
