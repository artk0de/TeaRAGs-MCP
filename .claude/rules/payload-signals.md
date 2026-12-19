---
paths:
  - "src/core/domains/trajectory/**/payload-signals.ts"
  - "src/core/domains/trajectory/**/types.ts"
  - "src/core/domains/trajectory/**/infra/metrics*.ts"
---

# Payload Signal Descriptors

Applies all trajectory providers. Each provider defines own
`PayloadSignalDescriptor[]` array.

## Structure (MANDATORY)

Payload signal descriptors = **flat array** of `PayloadSignalDescriptor`.

Every signal explicit object — NO computed patterns, NO `.map()`, NO spread.

```typescript
// CORRECT — explicit flat list
export const myPayloadSignalDescriptors: PayloadSignalDescriptor[] = [
  { key: "provider.file.commitCount", type: "number", treeDependence: "history-only", description: "Total commits modifying this file", stats: { percentiles: [25, 50, 75, 95] } },
  { key: "provider.chunk.commitCount", type: "number", treeDependence: "history-only", description: "Commits touching this specific chunk", stats: { percentiles: [95] } },
];

// WRONG — never do this
...(["commitCount", "ageDays"].map(suffix => ({ key: `provider.chunk.${suffix}`, ... })))
```

## Naming Convention

| Level | Key format                 | Example (git provider)  |
| ----- | -------------------------- | ----------------------- |
| File  | `<provider>.file.<field>`  | `git.file.commitCount`  |
| Chunk | `<provider>.chunk.<field>` | `git.chunk.commitCount` |

A FLAT key (no namespace, e.g. `language`) has no level in its path, so it
declares one: `level: "file"` when the value describes the whole file, omitted
when it describes the chunk. `level: "file"` search results keep only
file-declared flat keys (`chunk-grouping/file-scope.ts`) — a flat file-level key
without the declaration vanishes from them silently.

## Adding a New Payload Signal

### Checklist (ALL steps mandatory)

1. **Add type field** to provider's file/chunk signal interface in `types.ts`. A
   field the overlay OMITS to mean "no data" is declared optional (`?:`) and
   listed in the provider's `optionalOverlayKeys`, so a re-enrichment deletes it
   instead of merging around it (git: `GIT_OPTIONAL_OVERLAY_KEYS` is built from
   `Record<OptionalOverlayKey<…>, true>`, so the compiler demands it)
2. **Add computation** in provider's `computeFileSignals()` or
   `computeChunkSignals()`
3. **Add descriptor** to payload signal descriptors array, with its REQUIRED
   `treeDependence` (`history-only` / `line-count` / `tree-content` /
   `tree-graph`, `PayloadSignalTreeDependence`): how a dirty or linked working
   tree's row gets the value. `line-count` needs a formula in the trajectory's
   `lineCountFormulas` (the registry throws without one). Decide it against what
   a REINDEX of the dirty tree writes — the parity harness
   `working-tree-git-parity.test.ts` is the oracle: `git.chunk.relativeChurn` is
   `history-only` because the chunk walk counts over HEAD-carried rows
4. **Add `stats` field** if numeric and consumed by derived signals or adaptive
   bounds
5. **Add/update filter** in provider's `filters.ts` if signal user-filterable
6. **Update CLAUDE.md** — add to `tea-rags API SELECTION` filter fields table
   and search examples
7. **Update website docs** — `website/docs/usage/advanced/git-enrichments.md`,
   `website/docs/architecture/data-model.md`,
   `website/docs/usage/advanced/filters.md` as applicable
8. **Add tests** — computation tests, descriptor tests (`signals.test.ts`),
   filter tests (`filters.test.ts`)

### Modifying an Existing Signal

1. Update computation logic
2. Update descriptor if `type`, `description`, or `stats` changed
3. Update filters if key or semantics changed
4. Update CLAUDE.md if user-facing behavior changed
5. Update website docs if user-facing behavior changed
6. Update all affected tests

### Removing a Signal

1. Remove type field from interface
2. Remove computation
3. Remove descriptor from payload signal descriptors array
4. Remove related filter(s) from `filters.ts`
5. Remove/update any derived signals depending on it
6. Update CLAUDE.md — remove from filter fields table and examples
7. Update website docs — remove from `git-enrichments.md`, `data-model.md`,
   `filters.md`
8. Remove/update all affected tests

### Stats Declaration

Numeric signals consumed by derived signals or adaptive bounds MUST declare
`stats`:

```typescript
// p25 needed for dampening threshold:
{ key: "provider.file.commitCount", stats: { percentiles: [25, 50, 75, 95] } }

// p95 needed for adaptive bounds:
{ key: "provider.file.ageDays", stats: { percentiles: [95] } }

// Not consumed by derived signals — no stats:
{ key: "provider.file.taskIds", type: "string[]", description: "..." }
```

## File/Chunk Signal Parity

Some file-level signals have chunk-level equivalents. These = **independent
descriptors** — not derived from file-level via computation.

Each provider defines own parity. Not all file signals need chunk equivalents —
only those where chunk-level granularity adds meaningful discrimination.

## Verification

After any change to payload signals:

```bash
npx tsc --noEmit && npx vitest run
```
