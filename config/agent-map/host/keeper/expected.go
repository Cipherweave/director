package keeper

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sync"
	"unicode/utf8"
)

type EstimateClass uint64

const (
	EstimateBuild  EstimateClass = EstimateClass(512 * MB)
	EstimateClaude EstimateClass = EstimateClass(300 * MB)
	EstimateCodex  EstimateClass = EstimateClass(750 * MB)
)

const (
	expectedEntries = 500
	expectedRuns    = 5
	expectedMaxFile = 4 << 20
	expectedMaxName = 256
)

type expectedEntry struct {
	Project string   `json:"project"`
	Job     string   `json:"job"`
	Peaks   []uint64 `json:"peaks"`
}

// ExpectedStore uses a single atomic file. Callers serialize Record across
// processes using their shared keeper lock. Project and job are stable names.
type ExpectedStore struct {
	path   string
	warn   func(error)
	warned sync.Once
	mu     sync.Mutex
}

func NewExpectedStore(path string, warn func(error)) *ExpectedStore {
	return &ExpectedStore{path: path, warn: warn}
}

func (s *ExpectedStore) Expected(project, job string, class EstimateClass) (uint64, error) {
	if !validExpectedName(project) || !validExpectedName(job) {
		return 0, fmt.Errorf("invalid project or job name")
	}
	switch class {
	case EstimateBuild, EstimateClaude, EstimateCodex:
	default:
		return 0, fmt.Errorf("unknown memory estimate class")
	}
	entries, err := s.load()
	if err != nil {
		return 0, err
	}
	for _, entry := range entries {
		if entry.Project == project && entry.Job == job {
			var peak uint64
			for _, n := range entry.Peaks {
				peak = max(peak, n)
			}
			return peak, nil
		}
	}
	return uint64(class), nil
}

func (s *ExpectedStore) Record(project, job string, peak uint64) error {
	if !validExpectedName(project) || !validExpectedName(job) || peak == 0 {
		return fmt.Errorf("invalid project, job, or memory peak")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	entries, err := s.load()
	if err != nil {
		return err
	}
	var peaks []uint64
	for i, entry := range entries {
		if entry.Project == project && entry.Job == job {
			peaks = entry.Peaks
			entries = append(entries[:i], entries[i+1:]...)
			break
		}
	}
	peaks = append(peaks, peak)
	if len(peaks) > expectedRuns {
		peaks = peaks[len(peaks)-expectedRuns:]
	}
	entries = append(entries, expectedEntry{project, job, peaks})
	if len(entries) > expectedEntries {
		entries = entries[len(entries)-expectedEntries:]
	}
	return s.save(entries)
}

func validExpectedName(s string) bool {
	return len(s) > 0 && len(s) <= expectedMaxName && utf8.ValidString(s)
}

func (s *ExpectedStore) load() ([]expectedEntry, error) {
	f, err := os.Open(s.path)
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("open memory history: %w", err)
	}
	data, readErr := io.ReadAll(io.LimitReader(f, expectedMaxFile+1))
	if err := errors.Join(readErr, f.Close()); err != nil {
		return nil, fmt.Errorf("read memory history: %w", err)
	}
	var entries []expectedEntry
	if len(data) > expectedMaxFile || json.Unmarshal(data, &entries) != nil || entries == nil || !validExpectedEntries(entries) {
		s.warned.Do(func() {
			if s.warn != nil {
				s.warn(fmt.Errorf("memory history is damaged; using first estimates"))
			}
		})
		return nil, nil
	}
	return entries, nil
}

func validExpectedEntries(entries []expectedEntry) bool {
	if len(entries) > expectedEntries {
		return false
	}
	seen := make(map[[2]string]bool, len(entries))
	for _, entry := range entries {
		key := [2]string{entry.Project, entry.Job}
		if seen[key] || !validExpectedName(entry.Project) || !validExpectedName(entry.Job) || len(entry.Peaks) == 0 || len(entry.Peaks) > expectedRuns {
			return false
		}
		seen[key] = true
		for _, peak := range entry.Peaks {
			if peak == 0 {
				return false
			}
		}
	}
	return true
}

func (s *ExpectedStore) save(entries []expectedEntry) (err error) {
	f, err := os.CreateTemp(filepath.Dir(s.path), ".expected-*")
	if err != nil {
		return fmt.Errorf("create memory history replacement: %w", err)
	}
	temp := f.Name()
	defer func() {
		if err != nil {
			if cleanup := os.Remove(temp); cleanup != nil && !errors.Is(cleanup, os.ErrNotExist) {
				err = errors.Join(err, fmt.Errorf("remove incomplete memory history: %w", cleanup))
			}
		}
	}()
	if err := errors.Join(json.NewEncoder(f).Encode(entries), f.Close()); err != nil {
		return fmt.Errorf("write memory history replacement: %w", err)
	}
	if err := os.Rename(temp, s.path); err != nil {
		return fmt.Errorf("replace memory history: %w", err)
	}
	return nil
}
