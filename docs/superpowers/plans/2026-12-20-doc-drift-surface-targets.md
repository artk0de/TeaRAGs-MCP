# Doc drift surface targets (bwilt.2) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use dinopowers:executing-plans
> (wraps superpowers:executing-plans) task-by-task. Steps use checkbox (`- [ ]`)
> syntax for tracking.

**Goal:** A class or module mention drifts on its member surface rather than its
body. `review_docs` shows what changed for directory and surface targets.
Uncited target keys are collected, and line-anchored links drift on the code
they cover.

**Architecture:** Two new target kinds, `surface` and `lines`. The hashing lives
in the trajectory domain as pure units (`member-surface.ts`, `line-anchor.ts`)
behind `DocTargetHashes#compute`. A content-addressed snapshot table
(migration 075) records the lines behind directory and surface hashes, and feeds
the `review_docs` diff and GC. Every store change is a new daemon op (31pvm
lesson). Revision 11 migrates class stamps with a three-way rule, so no ack is
lost and no drift is silently acknowledged.

**Tech Stack:** TypeScript, DuckDB (codegraph store via daemon), vitest.

**Spec:**
`docs/superpowers/specs/2026-12-20-doc-drift-surface-targets-design.md` (rev 3,
Fable-reviewed twice). Read the spec section each Task names. It is the source
of truth for every rule below.

## Global Constraints

- Key formats: `surface\u0000<relPath>\u0000<symbolId>` and
  `lines\u0000<relPath>\u0000<start>-<end>`.
- Surface kinds: `class`, `interface`, `enum`, `type_alias`, `module`.
  `symbolKind === undefined` → symbol key.
- Direct member: same file, `scope.join(sep) === D.fqName` (exact) for a
  separator in `SCOPE_SEPARATORS`.
- Snapshot line forms: `m\u0000<memberKey>\u0000<header>` and
  `r\u0000<n>\u0000<line>`. Lines are sorted by UTF-16 code unit and hashed with
  sha256 (`fileContentHash`).
- Header lexer per spec §1 rev 3: the body is the last top-level brace group,
  `=`/`=>` open a body only after the parameter list, Ruby names stay intact,
  and the cap is 40 lines (falling back to the whole member text).
- Migration 075 creates
  `cg_doc_target_snapshots(hash VARCHAR PRIMARY KEY, lines VARCHAR[])` and no
  other index. Inserts are anti-joins.
- New daemon ops: `writeDocTargetSnapshots`, `readDocTargetSnapshots`,
  `listDocTargetSnapshotHashes`, `deleteUncitedDocTargets`,
  `acknowledgeDocSectionsWithSnapshots`.
- `DOC_REFERENCE_REVISION` 10 → 11 (once, in Task 5).
- Existing tests are immutable. Additive only. Revision-number pins may move and
  each is listed.
- Every implementation subagent:
  - writes all code through /tea-rags:data-driven-generation, with the Step 7
    GATE `review_changes` from its own build;
  - works in its own worktree reset to main;
  - never pushes;
  - never reindexes.
- Owner silo: artk0de (the owner), so no reviewer routing is needed.

**Impact (tea-rags blastRadius):**

| File                     | commits | blast                                       |
| ------------------------ | ------- | ------------------------------------------- |
| `daemon/client.ts`       | 108     | fanIn 5                                     |
| `daemon/op-commands.ts`  | 78      | —                                           |
| `dto/doc-drift.ts`       | 4       | transitive 111 (regional)                   |
| `doc-reference-store.ts` | 6       | transitive 106 (regional)                   |
| `builder.ts`             | 11      | fanOut 14, instability 0.93, so wiring only |

Shared taskId: ltqx3 is everywhere, and n2qwk covers builder, section-references
and doc-references-section.

**Templates:** there is no battle-tested template in
`**/codegraph/doc-references/**` or `**/codegraph/**` (locality none, area
young). Use the style siblings `DirectoryMembershipIndex`
(`directory-membership.ts`) and `symbolBodyHash` (`target-body-hash.ts`).

**Naming:** MISFIT → plan uses the lexicon suggestion; NEW_TERM → project term
(topTerms / concept.terms) if same meaning, else one-line justification in the
Task.

- CONFORMS: `MemberSurfaceIndex`, `DocTargetSnapshot`, `DocTargetSnapshotDiff`.
- NEW_TERM kept: `memberSurfaceHash`, `coveringSymbolsOf` and
  `collectUncitedDocTargets`. These are new concepts and no project term covers
  them.

---

### Task 1: Target key kinds and DTO kinds

**Files:**

- Modify: `src/core/domains/trajectory/codegraph/doc-references/target-key.ts`
  (`DocDriftTarget`, `encodeDocTargetKey`, `decodeDocTargetKey`, and the doc
  comment, where the line "never of a line range" is amended per spec §5)
- Modify: `src/core/api/public/dto/doc-drift.ts`: `DocDriftChangedTarget` gains
  `kind: "surface"` and `kind: "lines"` (with `startLine`, `endLine`)
- Test:
  `tests/core/domains/trajectory/codegraph/doc-references/target-key.test.ts`
  (add a describe block)

**Interfaces — Produces:**

- `DocDriftTarget` adds two variants:
  - `{ kind: "surface"; relPath: string; symbolId: string }`
  - `{ kind: "lines"; relPath: string; startLine: number; endLine: number }`
- Encoding:
  - `encodeDocTargetKey` encodes `lines` as `lines\0<relPath>\0<start>-<end>`; a
    start or end below 1, or `end < start`, is a caller bug (throw);
  - `decodeDocTargetKey` decodes both new kinds and returns `null` for malformed
    ranges.

- [ ] Step 1: Add RED tests: round-trip of both kinds; `lines` with `L40`
      normalised to `40-40`; malformed (`0-3`, `5-2`, `a-b`) decodes to `null`;
      existing kinds unchanged.
- [ ] Step 2: Run
      `npx vitest run tests/core/domains/trajectory/codegraph/doc-references/target-key.test.ts`
      and expect FAIL on the new cases.
- [ ] Step 3: Implement. In the DTO, add the variants to the union. The MCP
      output schema follows the DTO. Find it with
      `find_symbol(contains:["DocDriftChangedTarget"], pathPattern:"src/**")`
      and add the kinds there too.
- [ ] Step 4: Run the tests, both tsc projects and eslint, then the GATE.
- [ ] Step 5: Commit
      `feat(drift): surface and lines doc drift target keys (bwilt.2)`.

### Task 2: Member surface (pure unit)

**Files:**

- Create:
  `src/core/domains/trajectory/codegraph/doc-references/member-surface.ts`
- Test:
  `tests/core/domains/trajectory/codegraph/doc-references/member-surface.test.ts`
- Modify: `src/core/domains/trajectory/codegraph/doc-references/index.ts`
  (export)

**Interfaces — Produces:**

```ts
export interface MemberSurfaceInput {
  definitions: readonly SymbolDefinition[]; // all rows of the file(s) concerned
  readFile: (relPath: string) => string | undefined;
}
export class MemberSurfaceIndex {
  constructor(input: MemberSurfaceInput);
  /** Sorted snapshot lines of the surface of (relPath, symbolId); undefined when no type-kind definition exists. */
  linesOf(relPath: string, symbolId: string): string[] | undefined;
  /** Blame ranges of the surface (definition header + residual + member headers), spec §7. */
  rangesOf(
    relPath: string,
    symbolId: string,
  ): { startLine: number; endLine: number }[] | undefined;
}
export function memberSurfaceHash(lines: readonly string[]): string; // fileContentHash(lines.join("\n"))
export function memberHeader(memberText: string, language: string): string; // exported for fixtures
```

Behaviour is spec §1 rev 3 exactly:

- the surface text with direct-member ranges replaced by headers;
- out-of-range same-file members appended;
- `memberKey` taken from the symbolId tail, with `~2` for overloads;
- `r` lines numbered.

- [ ] Step 1: Add RED tests, built from real walker symbol rows. Use the
      in-memory extraction path; find a test that calls `extractFileInMemory`
      and copy its setup. Required cases:
  - a body edit keeps the hash;
  - a header change, member add, member remove and member rename each move it;
  - a class field add, remove and retype;
  - interface, type-alias and enum property changes;
  - a nested type contributes its header only;
  - an out-of-range same-file member (a Rust `impl`) is appended;
  - a different-file member is not;
  - a kind change makes `linesOf` return `undefined`.
- [ ] Step 2: Add the `memberHeader` fixture matrix (spec §1 list plus rev 3
      additions):
  - a decorator line or attribute line;
  - overloads;
  - a getter/setter pair;
  - a return-type object literal;
  - `Promise<{…}>`;
  - `T extends {…}`;
  - `T = string`;
  - an arrow-typed parameter;
  - a 13-line signature;
  - a header longer than 40 lines (falls back to whole text);
  - a Go receiver;
  - a Python nested class;
  - Ruby `def self.x`, `def x=(v)`, `def ==(o)` and `def []=(k, v)`.
- [ ] Step 3: Run
      `npx vitest run tests/core/domains/trajectory/codegraph/doc-references/member-surface.test.ts`
      and expect FAIL with the module missing.
- [ ] Step 4: Implement it in the style of `DirectoryMembershipIndex` (one pass,
      per-file grouping, sorted code-unit lines).
- [ ] Step 5: Run the tests, tsc and eslint, then the GATE. Commit
      `feat(drift): member surface hash for type mentions (bwilt.2)`.

### Task 3: Line anchors (pure unit)

**Files:**

- Create: `src/core/domains/trajectory/codegraph/doc-references/line-anchor.ts`
- Test:
  `tests/core/domains/trajectory/codegraph/doc-references/line-anchor.test.ts`
- Modify: `doc-references/index.ts` (export)

**Interfaces — Produces:**

```ts
export function parseLineAnchor(
  anchor: string | undefined,
): { startLine: number; endLine: number } | undefined; // L40, L40-58, L40-L58
export function coveringSymbolsOf(
  definitions: readonly SymbolDefinition[],
  range: { startLine: number; endLine: number },
): SymbolDefinition[]; // innermost definitions intersecting the range
```

- [ ] Step 1: Add RED tests:
  - parse forms, including invalid ones;
  - innermost cover (a method, not its class);
  - a range spanning two methods returns both;
  - no cover returns `[]`;
  - a range past EOF returns `[]`.
- [ ] Step 2: Run the tests and expect FAIL.
- [ ] Step 3: Implement.
- [ ] Step 4: Run the tests, tsc and eslint, then the GATE. Commit
      `feat(drift): line anchor parsing and covering symbols (bwilt.2)`.

### Task 4: Snapshot store, migration 075, daemon ops (dedicated: high blast radius)

**Files:**

- Create: migration
  `src/core/domains/maintenance/migration/database/migrations/075-cg-doc-target-snapshots.ts`,
  plus its `.sql` companion (copy the 074 layout and its registration site)
- Modify: the doc store contract `CodegraphDocReferenceStore` (find it with
  `find_symbol(symbol:"CodegraphDocReferenceStore")`), the store
  `src/core/adapters/duckdb/doc-reference-store.ts`, `DuckDbGraphClient`,
  `src/core/adapters/duckdb/daemon/client.ts`, `DaemonDocReferenceStoreProxy`,
  `src/core/adapters/duckdb/daemon/op-commands.ts` / `DaemonOpParamsMap`
- Test: `tests/core/adapters/duckdb/daemon/doc-target-snapshots-ops.test.ts`
  (new), the 075 migration test (new, modelled on 074's), and store unit tests
  (new file)

**Interfaces — Produces** (spec §3, §4, §6):

```ts
interface DocTargetSnapshot { hash: string; lines: readonly string[] }
writeDocTargetSnapshots(snapshots: readonly DocTargetSnapshot[]): Promise<void>; // anti-join insert
readDocTargetSnapshots(hashes: readonly string[]): Promise<DocTargetSnapshot[]>;
listDocTargetSnapshotHashes(): Promise<string[]>;
deleteUncitedDocTargets(): Promise<{ targetHashes: number; snapshots: number }>;
acknowledgeDocSectionsWithSnapshots(
  sections: readonly DocSectionLocator[],
  targetHashOverrides: readonly DocTargetHashOverride[],
  snapshots: readonly DocTargetSnapshot[],
): Promise<{ sections: number; stamps: number }>; // one transaction
```

- `deleteUncitedDocTargets` applies the retention rules of spec §4 rev 3:
  - keys reconstructed from `cg_doc_edges` columns, with both `file\0P` and
    `directory\0P` for link edges;
  - file baselines kept for any retained per-file key;
  - lines keys retained by stamps;
  - the NUL separator as a bound parameter.
- The old `acknowledgeDocSections` op delegates to the new one with empty
  snapshots.

- [ ] Step 1: Add RED tests:
  - one daemon round-trip per new op (`DaemonGraphDbClient` → socket →
    `CodegraphDaemonServer` → real DuckDB); copy the setup of
    `doc-ack-tree-overrides.test.ts`;
  - an anti-join duplicate insert;
  - GC retains:
    - stamp-cited keys;
    - edge-reconstructed keys, including the file + directory superset;
    - file baselines;
    - snapshots cited by stamps or hashes;
  - GC is idempotent (the second call returns `{0, 0}`);
  - the transactional ack: a forced failure after the snapshot insert leaves
    neither the snapshot nor the stamp;
  - migration 075 over a DB migrated through 074 (real DuckDB), with the
    index-list check from 074's test;
  - the new op names are present in `REQUIRED_DAEMON_OPS`.
- [ ] Step 2: Run them and expect FAIL.
- [ ] Step 3: Implement it layer by layer. Contract → store → graph client →
      daemon client (forward every parameter, the 31pvm lesson) → proxy →
      op-commands.
- [ ] Step 4: Run
      `npx vitest run tests/core/adapters/duckdb tests/core/domains/maintenance/migration`,
      both tsc projects and eslint, then the GATE. The incompleteChange partner
      list must be empty or explained.
- [ ] Step 5: Commit
      `feat(drift): doc target snapshot store, migration 075, daemon ops (bwilt.2)`.

### Task 5: Stamp side — keys, hashes, migration rule, builder wiring, revision 11

Depends on Tasks 1–4.

**Files:**

- Modify:
  - `target-body-hash.ts`: `DocTargetHashes#compute` gains surface and lines
    branches, and `#definitionRanges` gains a surface branch. A `takeWrite`
    snapshots list carries the lines of every directory and surface hash
    computed.
  - `directory-membership.ts`: expose `linesOf(dir)` next to `hashOf`, same
    lines.
  - `section-stamps.ts`:
    - `docSectionTargets` takes a symbol-kind lookup, emits the surface key for
      type kinds, and emits the lines key for an anchored file link;
    - `stampDocSections` gets the three-way rule of spec §7.
  - `section-stamper.ts`: the candidate passes surface ranges.
  - `section-references.ts`: `DocSectionReferenceEdge` carries the parsed line
    range in memory; `DOC_REFERENCE_REVISION = 11`, with a comment.
  - `builder.ts`, wiring only:
    - the snapshot hash set is loaded;
    - backfill by absence after `refreshDirectories`;
    - write order is snapshots → hashes → stamps;
    - `collectUncitedDocTargets` runs on a complete map, and also on the fresh
      path.
  - New `uncited-doc-targets.ts`: `collectUncitedDocTargets(graphDb)`. It calls
    the store op and returns counts for the timing line.
- Test: new files for each behaviour, plus additive blocks in `builder.test.ts`.
  Revision pins move: list each one.

- [ ] Step 1: Add RED tests:
  - the `stampDocSections` migration matrix:
    - (a) a clean prior symbol stamp → current surface hash, ack kept;
    - (b) a dirty prior stamp or a sentinel → baseline candidate;
    - (c) no prior stamp → baseline;
    - an edited section → current (existing rule);
    - the lines kind against the prior `file\0P` stamp;
  - `docSectionTargets` kinds;
  - `compute`:
    - a surface hash equals `memberSurfaceHash(linesOf)`;
    - a kind change falls back to `symbolBodyHash`;
    - a lines hash covers the innermost symbols, falls back to the file hash
      when nothing covers, and falls back past EOF;
  - a lines key recomputes after a code edit without doc re-extraction
    (`refreshChangedFiles`);
  - a full rebuild equals an incremental run;
  - the builder backfills snapshots for unchanged hashes;
  - write order;
  - GC on a complete map only, and on the fresh path;
  - a second run drops 0 and recomputes 0.
- [ ] Step 2: Run them and expect FAIL.
- [ ] Step 3: Implement it. `mention-resolution.ts` (bugFixRate critical) is NOT
      touched.
- [ ] Step 4: Run
      `npx vitest run tests/core/domains/trajectory/codegraph/doc-references`,
      both tsc projects and eslint, then the GATE.
- [ ] Step 5: Commit
      `feat(drift): surface and lines targets stamped, snapshot backfill, GC (bwilt.2)`.

### Task 6: Read side — key mapping, diff, tree ack snapshots

Depends on Task 5.

**Files:**

- Modify `src/core/api/internal/ops/doc-drift-ops.ts`:
  - `edgeTargetKeys` emits symbol and surface keys;
  - `sectionRange` matches a lines key by `targetRelPath`;
  - `placeDirtySections` sets the kinds, with `cause: "member surface changed"`;
  - `goneTargetsError`;
  - `reviewDocs` attaches the diff for page hashes only;
  - the ack path calls `acknowledgeDocSectionsWithSnapshots`.
- Modify `tree-target-hashes.ts`: `TreeDocTargetHash` carries `lines` for
  directory and surface keys.
- Modify `src/core/api/public/dto/doc-drift.ts`: `DocTargetSnapshotDiff`
  `{ added, removed, changed, truncated? }` on `DocDriftChangedTarget.diff`.
- Create
  `src/core/domains/trajectory/codegraph/doc-references/snapshot-diff.ts`: a
  pure `diffDocTargetSnapshots(stamped, current, kind)` that matches members by
  `memberKey` and runs an LCS over `r` lines, capped at 20.
- Test: a new `snapshot-diff.test.ts`, and additive blocks in
  `tests/core/api/internal/ops/doc-drift-ops.test.ts`.

- [ ] Step 1: Add RED tests:
  - directory and surface diffs: added, removed, changed, the residual sequence,
    the cap and `truncated`;
  - a missing snapshot gives no diff;
  - only page hashes are fetched;
  - a surface row keeps `startLine`/`endLine`, and so does a lines row;
  - a tree ack writes snapshot and stamp together, and the next change shows a
    diff;
  - a no-delta view is byte-identical to before.
- [ ] Step 2: Run them and expect FAIL.
- [ ] Step 3: Implement it.
- [ ] Step 4: Run the tests, tsc and eslint, then the GATE.
- [ ] Step 5: Commit
      `feat(drift): review_docs shows what changed in directory and surface targets (bwilt.2)`.

### Task 7: review_changes — member surface citers

Depends on Task 5.

**Files:**

- Modify `src/core/api/internal/ops/review-sections/doc-references-section.ts`:
  `readReferencing` adds the citers of the enclosing type when the diff touches
  a member header or the member set, with `via: "member surface"`. A body-only
  edit no longer lists the type's citers (spec §3).
- Test: additive blocks in `doc-references-section.test.ts`.

- [ ] Step 1: Add RED tests:
  - a header change → type citers with `via: "member surface"`;
  - a member add → the same;
  - a body-only edit → no type citers, while `Class#method` citers stay.
- [ ] Step 2: Run them and expect FAIL. Step 3: implement it. Step 4: run the
      tests, tsc and eslint, then the GATE.
- [ ] Step 5: Commit
      `improve(drift): review_changes lists type citers on member surface changes (bwilt.2)`.

### Task 8: Offline replay harness, navigator, docs

Depends on Tasks 2 and 5.

**Files:**

- Create `scripts/doc-surface-replay.ts`, the offline gate of spec "Measurement
  gate":
  - per type-kind key cited by stored stamps, over the last 50 commits of its
    file;
  - `git show` text → `extractFileInMemory`;
  - the body hash compared against the surface hash;
  - an oracle from tree-sitter node text that does not reuse the header lexer;
  - a confusion matrix per kind;
  - `--repo <path>` for a non-TypeScript checkout, so it runs without stamps
    (every type-kind definition).
- Modify `src/core/domains/trajectory/codegraph/CLAUDE.md`, the bullet "Doc
  drift stamps …": add the surface and lines kinds, the three-way migration
  rule, and the snapshots and GC.
- Website docs: find the page that documents `review_docs` with
  `find_symbol(contains:["review_docs"], collection:"website-docs")` and add the
  diff field.
- Test: `tests/scripts/doc-surface-replay.test.ts` covers the oracle versus the
  surface on a small fixture history.

- [ ] Step 1: RED test for the oracle confusion counting.
- [ ] Step 2: Implement it. Step 3: GATE. Commit
      `test(scripts): offline replay gate for member surface recall (bwilt.2)`.
- [ ] Step 4: Commit the docs:
      `docs(drift): navigator and website for surface targets and snapshots (bwilt.2)`.

### Task 9 (orchestrator): Live gate

- [ ] Run the replay harness on tea-rags and on one Ruby or Python corpus
      checkout. It requires recall = 1, so 0 misses. Report the noise removed.
- [ ] Run an incremental index of tea-rags on the 11 build (heavy lock) and
      report:
  - the counts of rules (a), (b) and (c);
  - the dirty count before and after;
  - 5 rule-(b) rows;
  - `emitTiming.totalMs`;
  - GC dropped on run 1, then 0 on run 2;
  - the snapshot backfill count.
- [ ] Check one `review_docs` row with a `diff` by hand.
- [ ] After all merges, run `npm run test:coverage` on main once.
