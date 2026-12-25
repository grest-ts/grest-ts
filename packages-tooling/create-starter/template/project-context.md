# Project context

This is a **grest-ts** project (npm workspaces monorepo).
Framework docs: https://github.com/grest-ts/grest-ts

## Package layout

```
api/      — shared API contracts
            api/src/api/   ← contract definitions live here
server/   — backend implementation + integration tests
            server/src/AppRuntime.ts   ← runtime entry point (compose() wires everything)
            server/src/services/       ← API implementations
            server/test/integration/   ← integration tests
            server/test/TestContext.ts ← extend GGTestContext here for auth helpers
client/   — frontend
```

## Key conventions

- Contracts defined in `api/` are imported by both `server/` and `client/`.
- All service wiring is in `AppRuntime.compose()` — no DI, plain constructors.
- Integration tests use `GGTest.startWorker(AppRuntime)` + `GGTestContext.apis()`.
- Run server: `cd server && npm run dev`
- Run tests: `cd server && npm test`

## Framework guidance

Use the `grest-ts` skill when available. Otherwise, check the installed packages' READMEs and
the [framework examples](https://github.com/grest-ts/grest-ts/blob/dev/.agents/skills/grest-ts/references/framework.md)
against the project's dependency versions.
