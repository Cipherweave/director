# Working on Director

- Start test windows with `DIRECTOR_BACKGROUND_LAUNCH=1`: they stay hidden and never take the focus.
- Run only the tests of what you changed: `pnpm test <file>`. The public tests run everything.
- Before a push: `pnpm typecheck`, `pnpm test`, and `go test ./...` in `config/agent-map/host`.
- No private data in code, tests or pictures: made-up names, folders and texts only.
