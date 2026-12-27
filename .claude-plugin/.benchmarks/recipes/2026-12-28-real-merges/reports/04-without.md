## Review: `feature` against `main`

**Don't merge yet: there are 3 major and 3 minor findings.** The pointer
detection looks correct from reading it. The problems are in how a skip is
recorded, and in the Java/Kotlin import work that shares the same commit.

### Major

**[major] A skipped pointer file leaves no record of why it has no chunks**

**Now:** the new `lfs-pointer` reason is missing from the map of skips that get
recorded, so the file is dropped without a skip record
(`src/core/domains/ingest/pipeline/file-ingestor.ts:46`):

```ts
const DETERMINISTIC_SKIP_REASONS: Partial<
  Record<PreParseSkipReason, RecordedSkipReason>
> = {
  secrets: "secretsGate",
  compiled: "compiled",
};
```

**Why it matters:** the index can't tell this deliberate skip from a lost file,
and because the map is `Partial`, the compiler doesn't flag the gap.

**Suggestion:** add an `lfsPointer` reason to `DeterministicSkipReason` in
`src/core/types.ts` and to this map, with a skip-store case beside the ones in
`file-processor-skipped-files.test.ts`.

Rule: `recipes/ingest/pipeline/skip-a-file.md`

**[major] Existing Java and Kotlin indexes won't be marked as out of date**

**Now:** the walkers now record package data and produce new import edges. The
source digests were re-pinned, but the Java walker stays at 6 and Kotlin at 2
(`src/core/domains/language/java/capability.ts:75`):

```ts
  versions: { chunking: 1, walker: 6, codegraphSchema: 2 },
```

**Why it matters:** re-pinning without a bump claims the output is unchanged, so
users aren't told to recompute and unchanged files never gain the package data.

**Suggestion:** bump the Java walker to 7 and Kotlin to 3
(`kotlin/capability.ts:36`), then run `npm run pin:lang-versions`.

**[major] Unchanged Java and Kotlin files can keep outdated import edges**

**Now:** an import is now answered from what other files declare, but nothing
re-resolves the importer when those files change
(`src/core/domains/language/kernel/jvm-import-file-edges.ts:86`):

```ts
return this.filesOfPackageWildcard(
  prefix,
  extraction.packageQualifiedNames ?? [],
  scope,
);
```

**Why it matters:** after adding or moving a declaration, an incremental run can
give a different graph from a full run.

**Suggestion:** record which package names each importer read and put affected
importers back into the run, as the hierarchy-dependency path does, with a test
comparing incremental and full edges.

Rule: `recipes/trajectory/codegraph/refresh-unchanged-callers.md`

### Minor

**[minor] A script's reason type doesn't cover the new skip**

**Now:** the script assigns the skip result to a type with no pointer value
(`scripts/spikes/zero-chunk-probe.ts:86`):

```ts
reason = gate === "secrets" ? "secretsGate" : gate;
```

**Why it matters:** type-checking the scripts should now fail; I found this by
reading and did not run it.

**Suggestion:** add `lfsPointer` to `ZeroChunkReason` (line 36) and map
`lfs-pointer` to it.

**[minor] The commit message hides most of the change**

**Now:** the single commit,
`feat(ingest): leave Git LFS pointers out of the index`, also carries the whole
Java/Kotlin package-import feature.

**Why it matters:** release notes won't mention that feature, and reverting the
pointer skip would revert it too.

**Suggestion:** split it into two commits, giving the import work its own
message.

**[minor] The ingest notes list the old set of content skips**

**Now:** the list names `secrets` and `compiled` only
(`src/core/domains/ingest/CLAUDE.md:74`).

**Why it matters:** the next person adding a skip will work from an incomplete
list.

**Suggestion:** add the pointer skip there in the same change.

### Naming

NEW_TERM

- src/core/domains/ingest/pipeline/file-ingestor.ts:34 — no established word to
  compare for this type; no rename needed
- src/core/domains/language/java/walker/passes/package-names.ts:72 —
  `components` is new wording here; no rename needed
- src/core/domains/language/java/walker/passes/package-names.ts:147 — `path` is
  new wording here; no rename needed
- src/core/domains/language/kernel/jvm-import-file-edges.ts:47 —
  `JvmImporterScope` is new; the offered "java" wording would be wrong for code
  shared with Kotlin conforming: 299; novel: 194

### Project rules

- `RECIPE recipes/ingest/pipeline/skip-a-file.md → violated: file-ingestor.ts:46`
- `RECIPE recipes/trajectory/codegraph/refresh-unchanged-callers.md → violated: jvm-import-file-edges.ts:86`
- `RECIPE recipes/trajectory/codegraph/add-run-wide-map.md → followed:` the new
  map is registered, saved per file and passed to resolvers. It is keyed by file
  path, so it needs no split by language.

### Observations

- A few new locals and parameters have generic names (`scope`, `names`, `child`,
  `declared`). I don't think they block anything.
- The new pointer test passes no skip store, so it can't catch the first
  finding.

### Limits of this review

- **Nothing was run:** no tests or type checks.
- **History-based checks:** frequent-bug areas and single-owner style were not
  assessed, because history data for this checkout was still loading.
- **Dependency rules:** the 24 new dependencies could not be judged, mostly
  involving files not yet indexed.
- **Cycles and architecture:** no new violations were reported, but the code
  graph for this checkout was still building.
- **Documentation:** I did not check all 226 places that mention changed
  symbols.
- **Test files:** their names were not reviewed (13 files).
- **An earlier review in the repo:** a search surfaced
  `.claude-plugin/.benchmarks/recipes/2026-12-27-on-review/runs/04-without/report.md`,
  which reviews what looks like this same change. It names the first and first
  minor findings, so treat my agreement on those two as not fully independent,
  though I checked both against the code. If that folder is used to score
  reviews, this run could see an answer.

Nothing was posted or changed.

Reviewed with [TeaRAGs](https://github.com/artk0de/TeaRAGs-MCP) 🦖🍵
