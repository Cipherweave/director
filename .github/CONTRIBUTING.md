# Helping with Director

Thank you for wanting to help.

- **Something does not work:** [open an issue](https://github.com/Cipherweave/director/issues/new/choose).
- **A security problem:** report it in private, as described in [SECURITY.md](SECURITY.md).
- **A change of your own:** for anything larger than a small repair, open an issue first, so that nobody works for nothing.

## Changing the code

Director’s own code is in `src/director`, `src/shared/agent-map` and `config/agent-map`. Most of the rest comes from [Orca](https://github.com/stablyai/orca), which Director is built on.

[Building Director](../config/agent-map/README.md) says what you need and how to build and check the app. These two checks are quick:

```sh
npm run tc:director
pnpm exec vitest run --config config/agent-map/vitest.config.mjs
```

In the pull request, say what changes for the person who uses Director and how you tested it. Use made-up projects in pictures.

Your change goes out under the [MIT licence](../LICENSE), like the rest of Director.
