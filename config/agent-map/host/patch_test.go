package main

import (
	"reflect"
	"testing"
)

func TestFilesOfAPatch(t *testing.T) {
	patch := "apply_patch <<'E'\n*** Begin Patch\n*** Update File: src/a b.ts\n*** Move to: src/c.ts\n@@\n-x\n+*** Add File: no\n*** Add File: new.txt\n+hi\n*** Delete File: old.txt\n*** End Patch\nE"
	want := []string{"src/a b.ts", "src/c.ts", "new.txt", "old.txt"}
	if got := patched(map[string]any{"command": patch}); !reflect.DeepEqual(got, want) {
		t.Fatalf("got %v", got)
	}
	if got := patched(map[string]any{"command": "echo '*** Add File: x'"}); len(got) != 0 {
		t.Fatalf("a plain command has no files: %v", got)
	}
}
