---
paths:
  - "src/core/**"
  - "src/bootstrap/**"
  - "src/mcp/**"
---

# Typed Errors (MANDATORY)

All runtime errors MUST use concrete error classes from unified hierarchy.

## Rules

1. **NEVER `throw new Error("message")`** — always concrete error class from
   hierarchy in `src/core/contracts/errors.ts`.

2. **Adapters catch raw errors, throw typed errors.** External API messages go
   in `cause`, not typed error's `message`.

3. **Domains throw domain-specific errors.** Each domain has own abstract base
   (`IngestError`, `ExploreError`, `TrajectoryError`).

4. **Facades validate input** and throw `InputValidationError` subclasses before
   calling infrastructure code.

5. **Programming errors are the only exception.** Invariant violations (e.g.
   "Pipeline not started", "Shard count must be at least 1") may use plain
   `Error` — caller bugs, not user-facing.

6. **MCP tool handlers NEVER contain try/catch.** All error handling centralized
   in `errorHandlerMiddleware` via `registerToolSafe`.

## Error Hierarchy

```
TeaRagsError (abstract)                    src/core/primitives/errors/tea-rags-error.ts
  ├─ UnknownError                          src/core/primitives/errors/tea-rags-error.ts
  ├─ InputValidationError (abstract)       src/core/api/public/errors.ts
  ├─ InfraError (abstract)                 src/core/adapters/errors.ts
  ├─ IngestError (abstract)                src/core/domains/ingest/errors/ingest-errors.ts
  ├─ ExploreError (abstract)               src/core/domains/explore/errors/explore-errors.ts
  ├─ TrajectoryError (abstract)            src/core/domains/trajectory/errors.ts
  └─ ConfigError (abstract)                src/core/primitives/errors/tea-rags-error.ts
                                           (re-exported by src/bootstrap/errors.ts)
```

## Reference

- Contract: `src/core/contracts/errors.ts`
- Spec: `docs/superpowers/specs/2026-03-18-error-handling-design.md`
