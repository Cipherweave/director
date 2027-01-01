package keeper

import (
	"fmt"
	"os"
	"path/filepath"
	"testing"
)

func checkExpected(t *testing.T, s *ExpectedStore, project, job string, class EstimateClass, want uint64) {
	t.Helper()
	got, err := s.Expected(project, job, class)
	if err != nil || got != want {
		t.Fatalf("expected %d, want %d: %v", got, want, err)
	}
}

func TestReadExpectedLastFive(t *testing.T) {
	path := filepath.Join(t.TempDir(), "history")
	s := NewExpectedStore(path, nil)
	checkExpected(t, s, "p", "build", EstimateBuild, 512*MB)
	checkExpected(t, s, "p", "agent", EstimateClaude, 300*MB)
	checkExpected(t, s, "p", "agent", EstimateCodex, 750*MB)
	for _, n := range []uint64{900, 40, 50, 80, 60, 70} {
		if err := s.Record("p", "build", n*MB); err != nil {
			t.Fatal(err)
		}
	}
	s = NewExpectedStore(path, nil)
	checkExpected(t, s, "p", "build", EstimateBuild, 80*MB)
	checkExpected(t, s, "p2", "build", EstimateBuild, 512*MB)
	checkExpected(t, s, "p", "other", EstimateBuild, 512*MB)
}

func TestReadExpectedBadHistory(t *testing.T) {
	for _, data := range []string{"{", "null", `[{"project":"p","job":"a","peaks":[0]}]`} {
		t.Run(data, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "history")
			if err := os.WriteFile(path, []byte(data), 0600); err != nil {
				t.Fatal(err)
			}
			warnings := 0
			s := NewExpectedStore(path, func(error) { warnings++ })
			for i := 0; i < 2; i++ {
				checkExpected(t, s, "p", "a", EstimateClaude, 300*MB)
			}
			if warnings != 1 {
				t.Fatalf("warnings = %d", warnings)
			}
			if err := s.Record("p", "a", 123*MB); err != nil {
				t.Fatal(err)
			}
			checkExpected(t, NewExpectedStore(path, nil), "p", "a", EstimateClaude, 123*MB)
		})
	}
}

func TestReadExpectedEviction(t *testing.T) {
	path := filepath.Join(t.TempDir(), "history")
	s := NewExpectedStore(path, nil)
	for i := 0; i < expectedEntries; i++ {
		if err := s.Record("project", fmt.Sprint(i), MB); err != nil {
			t.Fatal(err)
		}
	}
	if err := s.Record("project", "0", 2*MB); err != nil {
		t.Fatal(err)
	}
	if err := s.Record("other", "0", 3*MB); err != nil {
		t.Fatal(err)
	}
	entries, err := s.load()
	if err != nil || len(entries) != expectedEntries {
		t.Fatalf("entries = %d: %v", len(entries), err)
	}
	checkExpected(t, s, "project", "0", EstimateBuild, 2*MB)
	checkExpected(t, s, "project", "1", EstimateBuild, 512*MB)
	checkExpected(t, s, "other", "0", EstimateBuild, 3*MB)
}
