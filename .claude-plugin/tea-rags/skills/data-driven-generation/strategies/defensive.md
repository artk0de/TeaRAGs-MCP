# Defensive Strategy

**When:** chunk.bugFixRate "critical" + file.ageDays "old" or "legacy" — legacy
code with history of bugs.

## Approach

- Never delete old code — use wrapper pattern
- Add feature flags for instant rollback
- Keep old code path entirely intact as fallback
- Write comprehensive tests covering existing edge cases (study bug-fix commits
  for clues)
- Plan gradual rollout: per-user, per-tenant, or percentage-based
- Document cleanup date (remove wrapper after 30 days stable in production)
- If `file.blameDominantAuthorPct.label === "silo"` or `"deep-silo"` — request
  review from the live-line owner (`blameDominantAuthor`) before merging. They
  wrote the code that's currently there. Owner = current git user
  (`git config user.name` / `user.email`) → no review request, no pause; widen
  coverage + corner-case tests (boundaries, null/empty, negative controls)
  instead.

## Why

This code has proven that straightforward modifications break it. The defensive
wrapper pattern provides a rollback mechanism that direct editing does not.
Keeping the old path intact means production can revert instantly if the new
code misbehaves.
