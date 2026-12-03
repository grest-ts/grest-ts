
---

## 12. Working on grest-ts itself: comments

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
