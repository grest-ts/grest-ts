---
name: grest-ts
description: Build or test contract-first TypeScript services using @grest-ts packages, GGContractClass, GGHttpSchema, GGRuntime or GGTest. Use for framework wiring, schemas and integration tests.
---

# Working with grest-ts

Start with the shared API contract, implement it with plain classes, wire dependencies in
`compose()`, then test through the running component. Follow the versions and existing
package layout in the target project.

Read the relevant numbered sections of [the framework reference](references/framework.md)
before writing code. For package APIs, use the [package index](references/packages.md)
to open only the matching README. Resolve paths from this skill directory.

- **Contracts and errors (§§1–2, 7).** Export validators and inferred types from the shared
  API package. Declare the errors the handler throws. Document reusable schemas with `.docs()`.
- **Implementation and runtime (§§3–4).** Pass dependencies explicitly. Bind handlers via
  `GGHttp` in `compose()`. A schema without an auth wire is public. Use `GGInternalOnly`
  for internal calls. Avoid routing decorators, DI containers and HTTP request objects.
- **Integration tests (§§5–6).** Exercise the API via GGTest. Mock service boundaries using
  `mockable` and `testable` from `@grest-ts/testkit-runtime` and `mockOf` and `callOn` from
  `@grest-ts/testkit`. Only async methods can be intercepted. Control time and jobs explicitly.
- **Context and clients (§§8–10).** Use `GGContextKey` for request-scoped state. Check
  typed client examples and package locations before adding a consumer.
- **Job tests and common pitfalls (§§5, 11).** Page large queries and scans. Prefer conditional updates over
  read-modify-put. Schedule periodic work with `GGJobRunner` and business timers with
  `GGLocator.setTimeout`.

Run the project's relevant checks. Report what you exercised and any unverified integration boundaries.
