---
when:
  - report a failure to the caller from core code
  - raise an exception when an external service or a user input is wrong
  - signal that a request cannot be served
  - users see an unknown error code and no hint when a file is missing
  - clients get a generic something went wrong message without a code or hint
when_on_review:
  - the diff adds or changes a throw statement or a Promise rejection
  - the diff adds a class that extends Error or a class of the TeaRagsError
    hierarchy
what:
  Throw a concrete class of the TeaRagsError hierarchy, never a plain Error; put
  the raw error in cause
tags: [error_handling]
paths:
  - "src/core/**"
  - "src/bootstrap/**"
  - "src/mcp/**"
---

# Throwing an error

1. Pick the base by layer: `InputValidationError`
   (`src/core/api/public/errors.ts`), `InfraError`
   (`src/core/adapters/errors.ts`), `IngestError`, `ExploreError`,
   `TrajectoryError` (each in its domain), `ConfigError` for configuration.
2. Reuse an existing subclass; add one next to its siblings only for a new
   cause.
3. An adapter catches the raw error and passes it as `cause`. External text
   never goes into the message.

A plain `Error` stays legal for a broken invariant, a bug of the calling code.

Full rule: `.claude/rules/typed-errors.md`.
