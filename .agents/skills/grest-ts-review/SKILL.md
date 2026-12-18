---
name: grest-ts-review
description: Audit a grest-ts TypeScript diff, path or repository for contract, wiring, schema and testkit violations. Use for convention reviews, not general scalability audits.
---

# Review grest-ts conventions

Review read-only unless the user explicitly requests fixes. Resolve the checker relative to this skill's directory.
If the companion grest-ts skill is installed, consult `../grest-ts/references/framework.md` for the numbered examples below.

## Scope

- Default to the current branch diff against the PR target. If unknown, use the closest existing base among
  `origin/HEAD` and local or remote `dev`, `develop`, `main` and `master` with a positive commit count in `<base>..HEAD`.
  When there are no branch commits, compare the working tree against HEAD. Include staged and unstaged changes. Review only changed lines. State the base used.
- For a path, review the specified file or all tracked files beneath it. Outside Git, enumerate files under the requested path.
- For `--all`, review the whole tracked tree.

Keep existing readable `.ts` and `.tsx` files. Exclude declarations, `node_modules/`, `dist/`, `build/`,
`generated/` and paths containing `.generated.`. Report any unreadable files. If no files remain, stop and say so.

## Check candidates and read the code

From the target repository, pass each file as a separate quoted argument. Batch large lists.

```sh
node "<skill-directory>/scripts/grest-conventions-check.mjs" --json "path/to/File.ts"
```

The checker needs only Node. Exit 1 with a valid JSON `findings` array means error candidates were found.
If the checker cannot run, disclose the gap and review manually. Check actual code even when the array is empty.
Discard matches in comments, string examples, illustrative fixtures and documentation. Verify each candidate
against its context, especially warnings. Keep confirmed GR001–GR005 as errors.

| Area | Checks |
| --- | --- |
| Contracts (§§1, 3, 11) | Trace each route from `GGContractClass` through its implementation to the `GGHttp` binding. Flag missing contracts, signature drift, Express handlers (GR004) and routing or DI decorators (GR005). Require a concrete defect before flagging an explicit interface or prototype method. |
| Wiring (§§4, 8, 10) | Wire production dependencies in `GGRuntime.compose()` without DI containers or service locators. Read `GGSetting`, `GGSecret` and `GGResource` at point of use. Check hardcoded URLs (GR010) and module-level config caches (GR011). Exempt constant defaults, test seeds, examples and genuine constants. |
| Boundaries (§§1, 9) | Use the typed `Api.createClient()` between services. Check raw HTTP and WebSocket calls (GR009), allowing legitimate transport adapters. Look for consumed fields that `IsObject` strips because the schema omits them. |
| Errors and schemas (§§1, 2, 7) | List handler-thrown errors in the contract or callers may see `SERVER_ERROR`. Exclude implied server, input-validation and permission errors. Warn on reusable exported schemas missing `.docs()`. |
| Tests (§§5, 6, 10) | Import `mockable` and `testable` from `@grest-ts/testkit-runtime` (GR001). Import `mockOf`, `spyOn`, `callOn`, `GGTest` and `GGTestContext` from `@grest-ts/testkit` (GR002). Flag global module mocks in integration tests (GR003). Plain unit tests may isolate one class. |

## Report and optional fixes

Group confirmed findings by severity, with `file:line`, the consequence and the relevant convention.
Merge duplicate reports of the same issue. If clean, give the number of files reviewed and any coverage gaps.
Leave broader scaling questions to a separate scalability review.

Only with `--fix` or an explicit fix request, report first and then correct unambiguous GR001 and GR002 imports.
Preserve aliases, type imports and unaffected symbols. Recheck touched files and list anything requiring manual work.
