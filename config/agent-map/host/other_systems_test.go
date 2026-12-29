package main

import (
	"go/ast"
	gobuild "go/build"
	"go/importer"
	"go/parser"
	"go/token"
	"go/types"
	"os/exec"
	"slices"
	"strings"
	"testing"
)

// The helper is built on each system for that system alone. A name taken out on Linux stood in the
// Mac's file until a Mac tried to build it: here all three are read by the compiler's own type check.
func TestTheHelperFitsTogetherOnEverySystem(t *testing.T) {
	if _, err := exec.LookPath("go"); err != nil {
		t.Skip("no Go here")
	}
	old := gobuild.Default
	defer func() { gobuild.Default = old }()
	for _, system := range []string{"darwin/arm64", "darwin/amd64", "windows/amd64", "linux/amd64"} {
		t.Run(system, func(t *testing.T) {
			ours := old
			ours.GOOS, ours.GOARCH, _ = strings.Cut(system, "/")
			// Mac's files use C: they are read too, only what C itself holds is not looked at.
			ours.CgoEnabled = ours.GOOS == "darwin"
			pkg, err := ours.ImportDir(".", 0)
			if err != nil {
				t.Fatal(err)
			}
			gobuild.Default = ours
			gobuild.Default.CgoEnabled = false
			set := token.NewFileSet()
			var files []*ast.File
			for _, name := range slices.Concat(pkg.GoFiles, pkg.CgoFiles, pkg.TestGoFiles) {
				file, err := parser.ParseFile(set, name, nil, parser.SkipObjectResolution)
				if err != nil {
					t.Fatal(err)
				}
				files = append(files, file)
			}
			check := types.Config{
				Importer:    importer.ForCompiler(set, "source", nil),
				Sizes:       types.SizesFor("gc", ours.GOARCH),
				FakeImportC: true,
				Error:       func(err error) { t.Error(err) },
			}
			_, _ = check.Check(pkg.Name, set, files, nil)
		})
	}
}
