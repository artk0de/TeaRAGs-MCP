# Doc Drift Directory Targets Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use dinopowers:executing-plans
> (wraps superpowers:subagent-driven-development / executing-plans) to implement
> this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** a doc section that cites a directory goes dirty when the directory's
direct level changes: its files, the types those files declare, or its immediate
subdirectories.

**Architecture:** this adds a third drift target kind, `directory`, next to
symbol and file.

- A pure unit (`directory-membership.ts`) builds one index per completion pass
  and hashes each cited directory's direct level.
- `DocTargetHashes` recomputes directory keys only on a complete file map.
- The first stamp of a new directory key is dated from git through the existing
  single `git log` pass, which moves to `--name-status`.
- Surfaces learn the new kind: `review_docs`, `review_changes` and the DTO.

**Tech Stack:** TypeScript, vitest, DuckDB store (no schema change), git CLI
adapter.

**Spec:**
`docs/superpowers/specs/2026-12-20-doc-drift-directory-targets-design.md` (read
it first; it is normative where this plan is brief).

## Global Constraints

- **Existing tests are immutable.** Add new `describe`/`it` blocks only.
- **No new logic in `builder.ts`.** It has fanOut 14 and instability 0.93; it
  may only wire new units in.
- **Typed errors** per `.claude/rules/typed-errors.md`.
- **Domains never read files.** Git and filesystem access stays behind ports;
  see `.claude/rules/domain-boundaries.md`.
- **Doc history never touches the user's git index.** The working-tree listing
  goes through `execWorktreeDiffOnScratchIndex` (bd s5kpv).
- **Determinism.** Sort by UTF-16 code unit (`a < b`), never `localeCompare`.
- **Naming.** `directoryMembershipHash` and `DirectoryMembershipIndex` CONFORM;
  `lastMembershipChangeByDirectory` and `isDirectoryMembershipEntity` are
  NEW_TERM, kept because the concept is new.

  > Naming: MISFIT → plan uses the lexicon suggestion; NEW_TERM → project term
  > (topTerms / concept.terms) if same meaning, else one-line justification in
  > the Task.

- **Implementation subagents carry this line verbatim:**

  > Write all code through /tea-rags:data-driven-generation (invoke it before
  > the first edit). Its Step 7 GATE runs before every commit: review_changes
  > from your own build (node build/cli/index.js call review_changes '<json>';
  > MCP only with no build), repair introduced findings, quote the GATE line in
  > your report. Reuse tea-rags results already in your context instead of
  > re-searching.

- **Commits.** Scope `drift` or `trajectory`; header ≤100 chars; body lines
  ≤100; message written to a file and committed with `git commit -F`.

## Impact (tea-rags blastRadius, 2026-12-20)

- **Highest radius:**
  - `git-cli/doc-history.ts`: transitiveImpact 348.
  - `contracts/types/doc-history.ts`: 314, fanIn 4.
  - `dto/doc-drift.ts`: 111.

  Each gets its own task with explicit tests.

- **Ownership:** every file is an artk0de silo; no reviewer pairing needed.
- **Coordination:** bd ltqx3 spans 9 of the 12 files.

---

### Task 1: Membership unit and directory target key

**Files:**

- Create
  `src/core/domains/trajectory/codegraph/doc-references/directory-membership.ts`.
- Modify `src/core/domains/trajectory/codegraph/doc-references/target-key.ts`.
- Share `DOC_FILE` instead of adding a third copy: move it to one exported place
  in `doc-references/` and import it from `builder.ts` and
  `target-body-hash.ts`.
- Tests:
  - `tests/core/domains/trajectory/codegraph/doc-references/directory-membership.test.ts`;
  - additions to the existing target-key test file.

**Interfaces:**

- **Produces:**
  - The `DocDriftTarget` union gains `{ kind: "directory"; relPath: string }`.
  - `encodeDocTargetKey` writes `directory\u0000<relPath>`. It throws a
    programming `Error` on an empty path or a trailing slash.
  - `decodeDocTargetKey` returns `null` for `directory\u0000`.
  - `isDirectoryMembershipEntity(def: SymbolDefinition, typeScopes: ReadonlySet<string>): boolean`
    is true iff `symbolKind ∈ {class, interface, enum, type_alias, module}`, the
    row is not `isSchemaColumn`, and no proper prefix of `def.scope`, joined as
    an fqName, is in `typeScopes`. `typeScopes` holds the file's
    class/interface/enum/type_alias fqNames; modules are transparent.
  - `class DirectoryMembershipIndex` with
    `constructor(input: { filePaths: Iterable<string>; symbols: readonly SymbolDefinition[]; isDocFile: (p: string) => boolean })`
    and `hashOf(dir: string): string | undefined`.
    - It returns a sha256 hex over the sorted lines `f\0<name>`,
      `e\0<name>\0<fqName>` and `d\0<name>`.
    - It returns `undefined` when no known file exists at any depth below `dir`.
    - The index is built once; lookups are O(entries of dir).
  - `directoryMembershipHash(dir, input)` is a convenience wrapper.

- [ ] **Step 1: write the failing tests.** Every bullet under "Testing →
      `directory-membership.ts`" in the spec gets a named `it`.
  - **Changes that move the hash:** a direct-level file added, removed or
    renamed; a type added, removed or renamed; a subdirectory added or removed.
  - **Near-misses that must not move it:**
    - a body edit (same symbols, different content);
    - a method added to a class (`symbolKind: method`, scope `[Class]`);
    - a private helper `function` added;
    - a `constant` added;
    - `pkg/sub/deep.ts` added when hashing `pkg`.
  - **Ruby:** `module A; class B` (B scope `["A"]`, A kind `module`) contributes
    B; compact `class A::B` (fqName `A::B`, scope `[]`) counts.
  - **Nesting:** a class nested in a class (scope `["Outer"]`, Outer kind
    `class`) does not count.
  - **Ordering and inputs:**
    - input order is irrelevant;
    - a docs README is an `f` line with no entities;
    - rows without `symbolKind` are ignored;
    - `src/core` with `src/core-utils/x.ts` known is gone, since there is no
      file under `src/core/`;
    - a directory holding only subdirectories is not gone.
  - **Codec:** round-trip; rejects an empty path, a trailing slash and
    `directory\0` on decode.
- [ ] **Step 2:** run
      `npx vitest run tests/core/domains/trajectory/codegraph/doc-references/directory-membership.test.ts`.
      Expect a FAIL on the missing module or function.
- [ ] **Step 3:** implement.
- [ ] **Step 4:** run the tests again and expect a PASS. Then run
      `npx tsc --noEmit` and run the existing doc-references tests to show
      nothing regressed.
- [ ] **Step 5:** run the GATE, then commit with
      `feat(drift): directory membership hash and directory target key (bwilt)`.

### Task 2: Membership noise gate (measurement, before Task 3)

**Files:**

- Create `scripts/doc-drift-directory-noise.ts`. This is a measurement script,
  not shipped.

The script measures how often the entity rule would fire:

1. Collect the directories that tea-rags docs cite today by running the existing
   resolver (`extractSectionReferences` over the indexed doc files) and keeping
   the `dir` verdicts. Stored edges do not carry the kind, so they cannot be the
   source.
2. For each of the last 200 commits on main, using git only:
   - **File layer:** count the cited directories whose direct-level file set
     changed, from `git show --name-status --no-renames`.
   - **Entity layer:** count added or removed type declarations in direct-level
     `.ts`/`.js` files. Use the `-U0` diff lines that match
     `^[+-]\s*(export\s+)?(declare\s+)?(abstract\s+)?(class|interface|enum|type)\s+[A-Za-z_]\w*`.
     This is a TS-only approximation; state that in the output.
3. Print the moves per directory and per 100 commits, plus 10 sampled moves with
   the commit subject.

**Acceptance:** the median cited directory moves at most about once per 20
commits, and the 10 samples are real additions. Otherwise, tighten
`isDirectoryMembershipEntity` to class/interface/enum, rerun, and report both
runs. The orchestrator, not the implementer, judges the result.

- [ ] Write the script, run it, and save the output to
      `.claude-plugin/.benchmarks/doc-references/2026-12-20-directory-noise.md`
      together with the command.
- [ ] Commit with
      `chore(scripts): doc drift directory membership noise gate (bwilt)`.

### Task 3: Carry the edge target kind and stamp directory keys

**Files:**

- Modify `doc-references/section-references.ts`: `extractSectionReferences`
  keeps `verdict.targetKind` on the in-memory edge, as an optional
  `targetKind?: "file" | "dir" | "doc"`.
- Modify `doc-references/section-stamps.ts`: `docSectionTargets` emits a
  directory key when `edge.targetKind === "dir"`.
- Add the field to the in-memory edge type only. `DocReferenceEdgeRow` persists
  without it, so `cg_doc_references` has no schema change.
- Test: additions to `section-stamps.test.ts` and the `section-references` test
  file.

**Interfaces:**

- **Consumes:** `encodeDocTargetKey({ kind: "directory", relPath })` from
  Task 1.
- **Produces:** `docSectionTargets` output contains directory keys.

- [ ] Write failing tests:
  - a `dir` edge yields `directory\0<path>`;
  - a `dir` edge to `src/core` never produces a key for `src/core-utils/x.ts`;
  - a file edge and a symbol edge behave exactly as before;
  - a `doc` edge yields no key, as before.
- [ ] Implement, run, and check tsc.
- [ ] Run the GATE, then commit with
      `feat(drift): directory doc references stamp a directory target (bwilt)`.

### Task 4: `DocTargetHashes` directory branch and the complete-map rule

**Files:**

- Modify `doc-references/target-body-hash.ts`:
  - `DocTargetHashesInput` gains `isDocFile` and `docFilePaths`, the
    sub-collection docs.
  - Add a private `directoryIndex()`, a lazy `DirectoryMembershipIndex` over
    `fileContentHashes` keys ∪ `docFilePaths` ∪ symbol relPaths.
  - Add `refreshDirectories()`, which recomputes every stored directory key ONLY
    when `fileContentHashesComplete`. A gone directory gets `remove`.
  - `compute` takes the directory branch before `isGone`, and only when
    complete; otherwise it returns `undefined`.
  - `hashOf` writes no `file\0` companion for a directory.
  - `refreshChangedFiles` skips directory keys.
- Modify `doc-references/builder.ts`, wiring only:
  - pass the new inputs;
  - call `targets.refreshDirectories()` right after `refreshChangedFiles()`,
    before the `status: "fresh"` early return.
- Test: additions to the target-body-hash test file and to the builder test
  file.

**Interfaces:**

- **Consumes:** `DirectoryMembershipIndex` from Task 1.
- **Produces:** `DocTargetHashes#refreshDirectories(): void`.

- [ ] Write failing tests:
  - complete map plus a file added under a cited directory: the stored hash
    moves and `takeWrite` carries it;
  - incomplete map: the stored hash is untouched, with no write and no removal;
  - first citation on an incomplete map: `hashOf` is `undefined`;
  - the next complete run: the key gets a hash;
  - gone directory: removed;
  - subdirectories only: kept;
  - no `file\0<dir>` key ever written;
  - `refreshChangedFiles` leaves directory keys alone;
  - builder, fresh path: no doc changed and `pkg/new.ts` added gives a dirty
    section citing `pkg/`, and `pkg/sub/deep.ts` gives a clean one.
- [ ] Implement, run, and check tsc.
- [ ] Run the GATE, then commit with
      `feat(drift): directory targets recompute on a complete file map only (bwilt)`.

### Task 5: History port — membership changes in the same git pass

**Files:**

- Modify `src/core/contracts/types/doc-history.ts`: `DocHistory` gains
  `lastMembershipChangeByDirectory: () => Promise<ReadonlyMap<string, DocCommit>>`.
- Modify `src/core/adapters/vcs/git/git-cli/doc-history.ts`:
  - the existing `lastCommitByPath` log pass switches `--name-only` to
    `--name-status`, keeping `--no-renames`;
  - one parse fills both maps: an `A` or `D` path sets `dirname(path)` to the
    newest commit;
  - both methods share one memoised pass, so git runs once;
  - uncommitted state comes from
    `execWorktreeDiffOnScratchIndex(..., ["diff","--no-ext-diff","--name-status","--relative","HEAD"])`
    plus untracked files. Only `A`/`D`/untracked set the directory to
    uncommitted; `M` does not.
- Update every other `DocHistory` implementer or fake (`get_callers` on the
  interface; check `openGitDocHistory` and the tests).
- Test: additions to the doc-history adapter tests, which use a real temporary
  git repo like the existing ones.

**Interfaces:**

- **Produces:** `DocHistory#lastMembershipChangeByDirectory()`.

- [ ] Write failing tests:
  - a commit adding `pkg/a.ts`, then a later commit modifying it: the `pkg`
    commit is the add;
  - a delete counts;
  - an uncommitted add counts as uncommitted, and an uncommitted modify does
    not;
  - a directory named `app/[id]` works;
  - the user's index is untouched (reuse the existing scratch-index guard test
    pattern);
  - git runs once for both maps.
- [ ] Implement, run, and check tsc.
- [ ] Run the GATE, then commit with
      `feat(drift): doc history reports the last membership change per directory (bwilt)`.

### Task 6: First stamp for new directory keys (rule b)

**Files:**

- Modify `doc-references/historical-baseline.ts`:
  - `FirstStampCandidate` gains `targetKind: "symbol" | "file" | "directory"`;
  - `DocHistoricalBaseline#firstStamp` looks a directory up in
    `lastMembershipChangeByDirectory()`, read once per pass alongside
    `lastCommitByPath`.
- Modify `doc-references/section-stamper.ts`: in `stampDocSections`, a directory
  key with no stored stamp goes through `firstStampOf` even when the section has
  prior stamps. Other keys keep their stamps.
- Test: additions to the historical-baseline and section-stamper test files.

**Interfaces:**

- **Consumes:** Task 5's port and Task 1's key.

- [ ] Write failing tests:
  - an unchanged section that gains a directory key goes through `firstStampOf`;
  - a membership change newer than the section stamps it dirty with
    `targetCommit`;
  - an older change stamps it clean;
  - the section's other keys and acks are unchanged;
  - a symbol or file candidate behaves exactly as before.
- [ ] Implement, run, and check tsc.
- [ ] Run the GATE, then commit with
      `feat(drift): a new directory target is first-stamped from git history (bwilt)`.

### Task 7: Surfaces — DTO, `review_docs`, `review_changes`

**Files:**

- Modify `src/core/api/public/dto/doc-drift.ts`:
  - `DocDriftChangedTarget.kind` becomes `"symbol" | "file" | "directory"`;
  - `cause` adds `"directory membership changed"`.
- Modify `src/core/api/internal/ops/doc-drift-ops.ts`: `placeDirtySections`
  gains a third branch.
- Modify `src/core/api/internal/ops/review-sections/doc-references-section.ts`:
  - `readReferencing` also queries edges to `dirname(f)` for every file the diff
    adds or deletes;
  - those rows say `via: "directory membership"`. Add the optional field to the
    section payload type.
- Check and update the `review_docs` MCP formatter and any tool describe,
  resource or `agent-context` text that enumerates `changedTargets.kind`. Use
  `find_symbol(contains: ["changedTargets"])`. Regenerate generated resources
  with their script, never by hand.
- Test: additions to `doc-drift-ops` and `doc-references-section` tests.

**Interfaces:**

- **Consumes:** Task 1's codec.

- [ ] Write failing tests:
  - `placeDirtySections` emits
    `{kind: "directory", relPath, cause: "directory membership changed"}`;
  - a diff adding `pkg/new.ts` lists a doc whose section cites `pkg/` with
    `via: "directory membership"`;
  - a diff only modifying `pkg/a.ts` does not list it through the directory;
  - existing kinds are unchanged.
- [ ] Implement, run, and check tsc.
- [ ] Run the GATE, then commit with
      `feat(drift): review_docs and review_changes report directory targets (bwilt)`.

### Task 8: Revision bump and end-to-end

**Files:**

- Modify the `DOC_REFERENCE_REVISION` constant from 7 to 8. Find it with
  `find_symbol(contains: ["DOC_REFERENCE_REVISION"])`, and update its comment to
  say why.
- Bump the `versions.test.ts` pin if one exists. This is the mechanical
  exception; list it in the report.
- Update `website/docs/usage/advanced/doc-drift.md`: one paragraph on directory
  targets — direct level, types only, and what does not count.
- Test: a builder end-to-end test in which a stored index at revision 7 with
  acked sections rebuilds to 8, the acks survive, and a section citing a
  directory whose last membership change is newer turns dirty.

- [ ] Write the failing test, implement, and run the full doc-references and
      doc-drift suites, plus tsc and eslint on the touched files.
- [ ] Run the GATE, then commit with
      `improve(drift): doc reference revision 8 stamps directory targets (bwilt)`.

### Task 9: Live validation (orchestrator only)

- Build main after merging.
- Under the heavy lock, run
  `DEBUG=1 node build/cli/index.js index-codebase --project tea-rags --wait-enrichments --force-enrichments codegraph --json`.
- Record:
  - the number of directory targets stamped;
  - the number of dirty sections they produce;
  - 10 sampled and judged by hand;
  - `review_docs` paged totals before and after.
- In a scratch worktree, add a file under a cited directory and confirm two
  things: `review_changes` lists the doc via directory membership, and after an
  index of that worktree the section is dirty.
- Then run `npm run test:coverage` once on main.

## Order

```text
Task 1 ─┬─ Task 2 (gate) ── Task 3 ── Task 4 ──┐
        ├─ Task 5 ── Task 6 ───────────────────┼── Task 8 ── Task 9
        └─ Task 7 ─────────────────────────────┘
```

Tasks 2, 5 and 7 can run in parallel after Task 1. Task 3 waits for the gate's
verdict on the entity rule.
