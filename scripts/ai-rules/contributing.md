# Working on grest-ts

Define a shared contract, implement it, wire the runtime in `compose()`, then test through GGTest.
Read the relevant sections of [the framework reference](.agents/skills/grest-ts/references/framework.md) before changing a pattern.
Use each package’s README for its API and `docs/design/` for design decisions.

## Contracts and runtime

- **Contracts and errors (§§1–2).** Share the `api/` package between client and server. Export schema validators and their inferred types.
  List only errors the handler throws. The framework supplies server, input-validation and permission errors where applicable.
  Add `.docs()` to reusable schemas (§7).
- **Implementation and wiring (§§3–4).** Use plain classes with async arrow properties and inferred interfaces.
  Pass dependencies explicitly. Avoid Express-style request objects, routing decorators, DI containers and service locators.
  Bind implementations with `GGHttp` in `compose()`. Declare auth wires on the schema. A schema without a wire is public.
  Use `GGInternalOnly` for service-only APIs.
- **Context and clients (§§8–10).** Use `GGContextKey` for request-scoped state. Follow the typed client examples
  and package index when adding a consumer.
- **Jobs and storage (§11).** Schedule periodic work with `GGJobRunner` and business timers with `GGLocator.setTimeout`.
  Page large queries and scans. Prefer partial updates and conditional version checks over read-modify-put.

## Testing

Read §§5–6 for runtime fixtures, auth, clocks and mocking. Run `npm test -- <file>` for focused checks.
Exercise the contract through a running component. Use constructor fakes for pure unit tests.
For integration tests, mock at the service boundary. Import `mockable` and `testable` from `@grest-ts/testkit-runtime`,
and `mockOf` and `callOn` from `@grest-ts/testkit`. Only async methods are interceptable.
Invoke the runtime instance through its API or `callOn`. Module mocks bypass the runtime.
Run jobs explicitly in tests and use the test clock for business timers.

## Maintaining these instructions

Edit `scripts/ai-rules/contributing.md` and run `npm run generate`. Keep full examples in
`.agents/skills/grest-ts/references/framework.md`, the source for the portable framework skill.
The marketplace reads `.agents/skills/` directly. Edit package READMEs at their source and regenerate
the bundled copies and index. Check the packaged starter with `node --test scripts/ai-rules/check.mjs`.

## Comments

The code is read mostly by coding agents, with each package's README (how to use it) and `docs/design` (why it is
built this way) as the supporting documents. Comment like a well-kept open-source library, and no more:
- **Public exports:** a short JSDoc, usually 1–2 lines: what it is and what it is for, plus what the types can't show
  (units, defaults, what it throws or rejects, ordering and delivery guarantees, lifecycle). Examples go in the README.
- **Option fields:** one line, only where the name and type don't give the meaning, unit or default.
- **Internals:** only the *why* the code can't carry: a hidden constraint, an ordering or race argument, a workaround,
  an invariant across files. 1–3 lines.
- **Never:** a restatement of the code; the change's history (`now`, `no longer`, `was X`); a PR, issue or review
  reference; the name or use case of any application built on grest-ts; a README paragraph repeated (point to its
  section instead).

Changing code, fix the comments, README and design doc it contradicts.
