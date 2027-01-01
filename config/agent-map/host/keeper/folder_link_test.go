package keeper

import (
	"fmt"
	"os"
	"path/filepath"
	"testing"
)

func TestFolderFutureRecords(t *testing.T) {
	folder := testFolder(t)
	for name, replacement := range map[string]func(*Row){
		"future": func(r *Row) { r.Version = 99 },
		"state":  func(r *Row) { r.State = "future" },
		"side":   func(r *Row) { r.Side = "future" },
		"kind":   func(r *Row) { r.Kind = "future" },
	} {
		row := testFolderRow(name)
		replacement(&row)
		body, err := folderEncode(row)
		if err != nil {
			t.Fatal(err)
		}
		body = append(body[:len(body)-2], []byte(",\"futureField\":true}\n")...)
		if err := os.WriteFile(folder.rowPath(name), body, 0600); err != nil {
			t.Fatal(err)
		}
	}
	rows, err := folder.Rows()
	if err != nil || len(rows) != 4 {
		t.Fatalf("Rows: %+v, %v", rows, err)
	}
	for _, row := range rows {
		if row.Unsure != (row.Row.ID != "future") {
			t.Errorf("unexpected classification for %s: %+v", row.Row.ID, row)
		}
	}
}

func TestFolderConcurrentOpen(t *testing.T) {
	root := t.TempDir()
	start := make(chan struct{})
	results := make(chan error, 2)
	for range 2 {
		go func() {
			<-start
			folder, err := openNativeFolder(root)
			if err == nil {
				_, err = folder.Rows()
			}
			results <- err
		}()
	}
	close(start)
	for range 2 {
		if err := <-results; err != nil {
			t.Fatal(err)
		}
	}
}

func BenchmarkFolderRows(b *testing.B) {
	for _, count := range []int{10, 30, 60} {
		b.Run(fmt.Sprint(count), func(b *testing.B) {
			benchFolderRows(b, count, func(root string) Folder {
				f, err := OpenFolder(root)
				if err != nil {
					b.Fatal(err)
				}
				return f
			}, b.TempDir())
		})
	}
}

func benchFolderRows(b *testing.B, count int, open func(string) Folder, root string) {
	folder := open(filepath.Clean(root))
	for i := range count {
		file, err := folder.Hold(testFolderRow(fmt.Sprintf("bench-%d", i)))
		if err != nil {
			b.Fatal(err)
		}
		b.Cleanup(func() {
			if err := file.Close(); err != nil {
				b.Error(err)
			}
		})
	}
	b.ResetTimer()
	for range b.N {
		rows, err := folder.Rows()
		if len(rows) != count || err != nil {
			b.Fatalf("Rows returned %d rows, %v", len(rows), err)
		}
	}
}

func TestFolderRowReadErrorIsLocal(t *testing.T) {
	folder := testFolder(t)
	for _, id := range []string{"bad", "good"} {
		file, err := folder.Hold(testFolderRow(id))
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = file.Close() })
	}
	rows, err := folder.rowsWith(func(id string) (Seen, error) {
		if id == "bad" {
			return Seen{}, os.ErrPermission
		}
		return folder.readRow(id)
	})
	if err != nil || len(rows) != 2 || rows[0].Row.ID != "bad" || !rows[0].Unsure || rows[1].Row.ID != "good" || rows[1].Unsure {
		t.Fatalf("Rows: %+v, %v", rows, err)
	}
}
