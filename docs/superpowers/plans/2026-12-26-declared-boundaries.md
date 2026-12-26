# Declared Boundaries Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use
> superpowers:subagent-driven-development or dinopowers:executing-plans to
> implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for
> tracking.

**Goal:** Judge code in any indexed language against a hand-written
`.tea-rags/boundaries.yml`, and generate the project linter's rules from it.

**Architecture:** One compiled policy decides every edge. The report, planned
edges, `review_changes` and the linter adapters all call it, so they cannot
disagree. Linters sit behind a port with a shared contract suite; ESLint is the
first adapter.

**Tech Stack:** TypeScript, `picomatch`, `yaml`, DuckDB codegraph, ESLint 10
flat config, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-26-declared-boundaries-design.md`

**Beads:** epic `tea-rags-mcp-r8hme.55`; Task N is `tea-rags-mcp-r8hme.55.N`.

## Global Constraints

- No `boundaries.yml` → every existing response stays byte-identical.
- An undeclared dependency between two layers is a violation. Layers are tried
  in declaration order; the first match owns the file.
- Edges without import text and edges with `origin: "model"` are never judged.
- MCP calls never execute a project's linter config. Indexing never writes into
  the repository.
- No language name appears in the detector, the policy or the port.
- Existing tests are immutable. One exception is approved in the spec: the rule
  id and message in `tests/eslint-layer-guard.test.ts` (Task 13).
- Only `tea-rags boundaries sync` writes generated files. Nothing edits
  `eslint.config.*` for the user.
- New symbols are checked with `get_naming_lexicon`. `BoundaryRuleSet` and
  `BoundaryLinterOps` answered NEW_TERM and are kept: "rule set" is the spec's
  word, and `Ops` is the suffix of every class in `api/internal/ops/`.
- Work happens in a worktree. Targeted tests, `tsc` and `eslint` per task; the
  full coverage run once on `main` at the end.

## Impact

Enrichment by `blastRadius`. All files have one owner (artk0de, 100%), so silo
review is not a concern. The index returned no `bugFixRate` for them.

| File                                          | dominantAuthor | commitCount | ageDays | bugFixRate | taskIds (shared)                     |
| --------------------------------------------- | -------------- | ----------- | ------- | ---------- | ------------------------------------ |
| `contracts/types/codegraph-graph.ts`          | artk0de (100%) | 34          | 27      | n/a        | 94hd9, r8hme.8, r8hme.12             |
| `api/internal/ops/architecture-report-ops.ts` | artk0de (100%) | 76          | 18      | n/a        | 94hd9, r8hme.8, r8hme.12, 89k7k.1.14 |
| `api/public/dto/architecture.ts`              | artk0de (100%) | 39          | 18      | n/a        | 94hd9, r8hme.8, r8hme.12             |
| `api/public/dto/review.ts`                    | artk0de (100%) | 31          | 0       | n/a        | 89k7k.1.14                           |
| `contracts/types/diff-detector-finding.ts`    | artk0de (100%) | 14          | 30      | n/a        | 89k7k.1.19.2–.5, ah66x               |
| `diff-families/diff-family-detector.ts`       | artk0de (100%) | 13          | 30      | n/a        | 89k7k.1.19.2–.5, ah66x               |

The ranked answer held no rows for the other touched files. Highest blast
radius: `codegraph-graph.ts`, with 1379 transitive dependents. Its change is
isolated in Task 4.

**Coordinated change candidates:** 94hd9, r8hme.8 and r8hme.12 tie the graph
types, the report ops and the report DTO (Tasks 4–6). 89k7k.1.19.x ties the
finding type and the family contract (Task 11).

## Review Focus

1. A file matches two layers: the first declared wins, in the detector and in
   the generated rule alike (Tasks 2, 8).
2. An import specifier ends in `.js` while the file is `.ts`, or names a
   directory with an `index`: it resolves to the same file (Task 8).
3. `boundaries.yml` is broken while a report is requested: the other detectors
   still answer (Task 6).
4. A linked worktree has its own `boundaries.yml`: that tree's file is read, not
   the main checkout's (Task 6).
5. The generated file runs on Windows path separators (Task 8).

---

### Task 1: Production entry points are not test support

`get_architecture_report` drops `src/index.ts`, `src/bootstrap/factory.ts`,
`src/core/api/index.ts` and the CLI commands from the production graph. In a
sample of 100 source files, 21 were dropped. The new detector reads that graph,
so it would be blind to `cli` and `bootstrap`.

**Files:**

- Modify:
  `src/core/domains/trajectory/codegraph/symbols/boundary-diagnostics/test-support.ts`
- Modify if the cause needs it:
  `src/core/adapters/filesystem/dependency-manifests.ts`,
  `src/core/api/internal/ops/architecture-facts.ts`
- Test:
  `tests/core/domains/trajectory/codegraph/symbols/boundary-diagnostics/test-support.test.ts`

**Interfaces:**

- Produces: `ProductionArchitectureGraph.graph` that contains process entry
  points and what they reach. Signatures stay additive.

- [ ] **Step 1: Confirm the cause** with `dinopowers:systematic-debugging`.
      Hypothesis: only tests import an entry point, so its runtime dependencies
      (`yargs`) are never seen in production, `deriveTestOnlyDependencies` calls
      them test-only, and that in turn becomes the evidence that the entry's
      whole tree is test support. The live report counts 124 test-only
      dependencies. Record what was found in the bead.
- [ ] **Step 2: Write the failing test** with files `src/index.ts`,
      `src/cli/run.ts`, `tests/index.test.ts`, `tests/cli/run.test.ts`; the
      entry imports the command, the command imports `yargs`, both are imported
      by tests, and `yargs` is a declared runtime dependency.

```ts
expect(classification.files.has("src/index.ts")).toBe(false);
expect(classification.files.has("src/cli/run.ts")).toBe(false);
expect(classification.testOnlyDependencies.has("yargs")).toBe(false);
```

- [ ] **Step 3: Run it**, expected FAIL:
      `npx vitest run tests/core/domains/trajectory/codegraph/symbols/boundary-diagnostics/test-support.test.ts`
- [ ] **Step 4: Fix the confirmed cause.** If the hypothesis holds: a dependency
      the manifest declares for runtime is never test-only. Every existing test
      in the file stays green unedited.
- [ ] **Step 5: Run it**, expected PASS. Commit
      `fix(trajectory): keep process entry points in the production graph`.

### Task 2: The policy and its verdict

**Files:**

- Create: `src/core/contracts/types/boundary-policy.ts`
- Create: `src/core/primitives/boundaries/index.ts`,
  `src/core/primitives/boundaries/boundary-policy.ts`
- Test: `tests/core/primitives/boundaries/boundary-policy.test.ts`

**Interfaces:**

- Produces:

```ts
interface BoundaryPermission {
  layer: string;
  typeOnly?: true;
}
interface BoundaryLayer {
  name: string;
  paths: readonly string[];
  isolated?: true;
  mayDependOn: readonly BoundaryPermission[];
}
interface BoundaryException {
  from: string;
  to: string;
  reason: string;
}
interface BoundaryRuleSet {
  source: string; // the yml it came from, repo-relative
  root?: string; // domain files only
  layers: readonly BoundaryLayer[];
  exceptions: readonly BoundaryException[];
}
interface BoundaryPolicy {
  ruleSets: readonly BoundaryRuleSet[];
}
interface BoundaryEdge {
  source: string;
  target: string;
  typeOnly?: boolean;
}
type BoundaryBreachKind = "forbidden" | "isolation" | "typeOnlyBreach";
interface BoundaryLayerPair {
  ruleSource: string;
  sourceLayer: string;
  targetLayer: string;
}
type BoundaryEdgeVerdict =
  | { kind: "allowed" }
  | ({ kind: "allowedTypeOnly" } & BoundaryLayerPair)
  | ({ kind: "excepted"; exception: BoundaryException } & BoundaryLayerPair)
  | ({ kind: "forbidden"; breach: BoundaryBreachKind } & BoundaryLayerPair)
  | { kind: "unassigned"; relPaths: readonly string[] };
interface CompiledBoundaryPolicy {
  layerOf: (relPath: string) => string | undefined; // the project rule set
  judge: (edge: BoundaryEdge) => BoundaryEdgeVerdict;
}
function compileBoundaryPolicy(policy: BoundaryPolicy): CompiledBoundaryPolicy;
function boundaryGlobPattern(glob: string): string; // RegExp source, for renderers
```

- [ ] **Step 1: Write the failing tests**, one per rule, on the spec's sample
      policy:

| Edge                                                                | Verdict                                        |
| ------------------------------------------------------------------- | ---------------------------------------------- |
| `src/mcp/a.ts` → `src/core/api/public/x.ts`                         | `allowed`                                      |
| `src/mcp/a.ts` → `src/core/api/internal/x.ts`                       | `forbidden`, breach `forbidden`                |
| `src/core/api/public/x.ts` → `src/core/domains/explore/y.ts`        | `forbidden` (owned by `api-public`, not `api`) |
| `src/core/domains/explore/a.ts` → `src/core/domains/ingest/b.ts`    | `forbidden`, breach `isolation`                |
| `src/core/domains/explore/a.ts` → `src/core/domains/explore/q/b.ts` | `allowed`                                      |
| `primitives` → `contracts`, `typeOnly: true`                        | `allowed`                                      |
| `primitives` → `contracts`, `typeOnly: false`                       | `forbidden`, breach `typeOnlyBreach`           |
| `primitives` → `contracts`, `typeOnly` absent                       | `allowedTypeOnly`                              |
| an edge an exception covers                                         | `excepted`, carrying the reason                |
| `scripts/x.ts` → `src/mcp/a.ts`                                     | `unassigned`, `relPaths: ["scripts/x.ts"]`     |

Two rule sets: a second set with `root: src/core/domains/explore` forbids an
edge the first allows → `forbidden` with the second's `source`. The first
excepts it → still `forbidden`. An edge with one end outside `root` → the second
set is silent.

- [ ] **Step 2: Run**, expected FAIL (module missing).
- [ ] **Step 3: Implement.** Each covering rule set judges alone; the strictest
      verdict wins: `forbidden`, `allowedTypeOnly`, `excepted`, `allowed`,
      `unassigned`. A slice is the text the first single-`*` segment matched.
- [ ] **Step 4: Run**, expected PASS, plus
      `npx vitest run tests/core/primitives/no-io-guard.test.ts`. Commit
      `feat(contracts): judge an edge against a declared boundary policy`.

### Task 3: Read `.tea-rags/boundaries.yml`

**Files:**

- Create: `src/core/adapters/filesystem/project-boundaries-config.ts` (parsing
  and validation; `ProjectConfigDir` stays a thin reader)
- Modify: `src/core/adapters/filesystem/project-config-dir.ts`
- Test: `tests/core/adapters/filesystem/project-config-boundaries.test.ts`

**Interfaces:**

- Produces: `ProjectConfigDir#readBoundaries(): BoundaryPolicy | undefined`,
  `undefined` when the file is absent.

- [ ] **Step 1: Write the failing tests.** The spec's sample parses to one rule
      set with `source: ".tea-rags/boundaries.yml"`. A string permission and a
      `{ layer, typeOnly: true }` one both parse. Absent file → `undefined`.
      Each of these throws `ProjectConfigError` whose message names the key:
      unknown `version`; unknown top-level or layer key; `mayDependOn` naming an
      unknown layer; empty `paths`; `isolated` with a glob that has no
      single-`*` segment; an exception without `reason`; an existing
      `boundaries.local.yml`.
- [ ] **Step 2: Run**, expected FAIL.
- [ ] **Step 3: Implement**, reusing the file's `requireGlobs`, `requireText`
      and `isMap` helpers.
- [ ] **Step 4: Run** this file and
      `tests/core/adapters/filesystem/project-config-dir.test.ts`, expected
      PASS. Commit
      `feat(config): read declared boundaries from .tea-rags/boundaries.yml`.

### Task 4: File edges say whether they are type-only

**Files:**

- Modify: `src/core/contracts/types/codegraph-graph.ts` (`FileDependencyEdge`)
- Modify: `src/core/adapters/duckdb/graph-analytics-store.ts`
  (`readFileDependencyGraph`)
- Modify: `src/core/api/internal/ops/review-edge-overlay.ts`
  (`resolveReviewFileEdges`, `reviewEdgesOfFile`) and the `ReviewFileEdge` type
- Test: the existing `readFileDependencyGraph` store tests (add a case),
  `tests/core/api/internal/ops/review-edge-overlay.test.ts`

**Interfaces:**

- Produces: `typeOnly?: true` on `FileDependencyEdge` and `ReviewFileEdge`.
  Absent = a runtime reference exists.

- [ ] **Step 1: Write the failing tests.** A row in both `cg_symbols_edges_file`
      and `cg_symbols_edges_file_type_only` reads `typeOnly: true`; a row only
      in the first has no such key. In the overlay, `import type` alone gives
      `typeOnly: true`; the same target also imported at runtime does not.
- [ ] **Step 2: Run**, expected FAIL.
- [ ] **Step 3: Implement** with a `LEFT JOIN` on the type-only table by its
      key. The daemon proxy forwards the row unchanged.
- [ ] **Step 4: Run** both files, expected PASS, then `npx tsc --noEmit`. Commit
      `feat(trajectory): mark type-only edges in the file dependency graph`.

### Task 5: The detector

**Files:**

- Create:
  `src/core/domains/trajectory/codegraph/symbols/boundary-diagnostics/declared-boundaries.ts`
  (its types live here, not in the hub `types.ts`)
- Modify: `boundary-diagnostics/index.ts`, `symbols/index.ts` (exports)
- Test:
  `tests/core/domains/trajectory/codegraph/symbols/boundary-diagnostics/declared-boundaries.test.ts`

**Interfaces:**

- Consumes: `compileBoundaryPolicy` (Task 2), `typeOnly` (Task 4).
- Produces:

```ts
interface DeclaredBoundaryViolation {
  breach: BoundaryBreachKind;
  ruleSource: string;
  sourceLayer: string;
  targetLayer: string;
  fileEdges: readonly FileDependencyEdge[]; // by callWeight, then path
}
interface DeclaredBoundariesSummary {
  layerCount: number;
  judgedEdgeCount: number;
  violationCount: number;
  exceptedEdges: readonly { edge: BoundaryEdge; reason: string }[];
  staleExceptions: readonly (BoundaryException & { ruleSource: string })[];
  unusedPermissions: readonly {
    ruleSource: string;
    layer: string;
    permission: string;
  }[];
  permissionCycles: readonly {
    ruleSource: string;
    layers: readonly string[];
  }[];
  unassigned: {
    fileCount: number;
    directoryCount: number; // all of them; topDirectories is capped
    topDirectories: readonly { directory: string; fileCount: number }[];
  };
  notJudged: {
    withoutImportText: Readonly<Record<string, number>>;
    modelOrigin: number;
  };
  languages: { judged: readonly string[]; notJudged: readonly string[] };
  scope?: DeclaredBoundariesScope;
}
interface DeclaredBoundariesScope {
  sourcePathPattern: string;
  outOfScopeForbiddenEdgeCount: number; // forbidden file edges missing from violations
}
function detectDeclaredBoundaryViolations(
  graph: FileDependencyGraph,
  policy: BoundaryPolicy,
  options?: { sourcePathPattern?: string },
): {
  violations: DeclaredBoundaryViolation[];
  summary: DeclaredBoundariesSummary;
};
```

- [ ] **Step 1: Write the failing tests.** Two edges of one layer pair give one
      violation with two `fileEdges`. An edge without `importText` is counted
      under its source language and never violates. A model edge likewise. A
      language whose every edge lacks import text is in `languages.notJudged`.
      An exception with no matching edge is stale. `sourcePathPattern` filters
      violations but not `staleExceptions` or `unusedPermissions`. `a → b → a`
      permissions give one cycle.
- [ ] **Step 2: Run**, expected FAIL. **Step 3: Implement**; cycles come from
      the existing Tarjan helper in `primitives/graph`.
- [ ] **Step 4: Run**, expected PASS. Commit
      `feat(trajectory): detect edges a declared boundary forbids`.

### Task 6: Report and planned edges

**Files:**

- Create: `src/bootstrap/boundary-policy-lookup.ts`
- Modify: `src/bootstrap/factory.ts` (wiring),
  `api/internal/facades/graph-facade.ts`, `ops/architecture-report-ops.ts`
  (`runDetectors`, `ArchitectureDetectorRuns`), the summary and violation
  mappers under `ops/architecture-report/`,
  `ops/architecture-planned-edge-ops.ts`, `api/public/dto/architecture.ts`, the
  `get_architecture_report` schema and output schema in `src/mcp/tools/`
- Test:
  `tests/core/api/internal/facades/graph-facade-architecture-report.test.ts`
  (add), `tests/core/api/internal/ops/architecture-planned-edge-ops.test.ts`
  (add), `tests/bootstrap/boundary-policy-lookup.test.ts`

**Interfaces:**

- Consumes: Tasks 3 and 5.
- Produces:

```ts
type BoundaryPolicyRead =
  | { state: "absent" }
  | { state: "invalid"; message: string }
  | { state: "declared"; policy: BoundaryPolicy };
type BoundaryPolicyLookup = (root: string) => BoundaryPolicyRead;
```

`GraphFacadeDeps.readBoundaryPolicy?: BoundaryPolicyLookup`; detector name
`"declaredBoundaries"` in `ARCHITECTURE_REPORT_DETECTORS`; planned-edge field
`boundary?: { verdict: "allowed" | "allowedTypeOnly" | "forbidden" | "excepted" | "unassigned"; breach?; sourceLayer?; targetLayer?; ruleSource?; reason? }`.

- [ ] **Step 1: Write the failing tests.** `absent` → the response has no
      `declaredBoundaries` key anywhere. `invalid` →
      `summary.declaredBoundaries = { built: false, reason: message }` and the
      other detectors answer. `declared` → a violation row with a tier and
      maintenance cost. The lookup receives the addressed working tree's root,
      not the registry path. Planned edges for two files that do not exist
      answer `reason: "newFile"` and `boundary.verdict: "forbidden"`.
- [ ] **Step 2: Run**, expected FAIL. **Step 3: Implement.** The report snapshot
      key gains a hash of the policy, so an edited yml is not served from cache.
- [ ] **Step 4: Run** these files and the MCP schema tests, expected PASS.
      Commit
      `feat(api): report declared boundary violations and judge planned edges`.

### Task 7: The linter port

**Files:**

- Create: `src/core/contracts/types/boundary-linter.ts`,
  `src/core/adapters/boundary-linters/index.ts`,
  `src/core/adapters/boundary-linters/registry.ts`
- Test: `tests/core/adapters/boundary-linters/boundary-linter-contract.ts`
  (shared suite), `tests/core/adapters/boundary-linters/registry.test.ts`

**Interfaces:**

- Produces:

```ts
type BoundaryLinterDetection =
  | { state: "absent" }
  | { state: "supported"; configPath: string }
  | { state: "unsupported"; configPath: string; reason: string };
interface BoundaryLinterFile {
  relPath: string;
  content: string;
}
interface BoundaryLinterRenderFacts {
  pathAliases: readonly { pattern: string; targets: readonly string[] }[];
  // files users also edit, as on disk now; [] when the output is a separate file
  configFiles: readonly BoundaryLinterFile[];
}
interface BoundaryLinterRendering {
  files: readonly BoundaryLinterFile[];
  inexpressible: readonly string[];
  wiringHint: string; // the change the user makes so the linter loads the files
}
interface BoundaryLinterImport {
  ruleSet: BoundaryRuleSet;
  untranslated: readonly string[];
}
type BoundaryLinterVerification =
  | { state: "inSync" }
  | { state: "stale" | "notWired" | "overridden"; relPaths: readonly string[] };
interface BoundaryLinterAdapter {
  readonly id: string;
  detect: (root: string) => BoundaryLinterDetection;
  readRenderFacts: (root: string) => BoundaryLinterRenderFacts;
  render: (
    policy: BoundaryPolicy,
    facts: BoundaryLinterRenderFacts,
  ) => BoundaryLinterRendering;
  importRules: (root: string) => Promise<BoundaryLinterImport>; // runs project code
  verify: (
    root: string,
    policy: BoundaryPolicy,
  ) => Promise<BoundaryLinterVerification>; // runs project code
}
class BoundaryLinterRegistry {
  constructor(adapters: readonly BoundaryLinterAdapter[]);
  detected(root: string): readonly {
    adapter: BoundaryLinterAdapter;
    detection: BoundaryLinterDetection;
  }[];
  get(id: string): BoundaryLinterAdapter | undefined;
}
```

`configFiles` exists because packwerk reads its rules only from `package.yml`,
which users also edit, so a pure `render` needs its current content.

`describeBoundaryLinterContract(name, { adapter, createProject })` runs the
suite. `createProject(policy)` returns the root of a temporary project wired to
the linter, with the means to write files into it and to delete it.

- [ ] **Step 1: Write the shared suite** and run it against an in-memory adapter
      in `registry.test.ts`: `render` twice gives equal output; a rendered and
      wired project verifies `inSync`; after a policy change, `stale`; without
      the wiring line, `notWired`; an inexpressible rule is named; a project
      without the linter detects `absent`.
- [ ] **Step 2: Run**, expected FAIL. **Step 3: Implement** the types and the
      registry. **Step 4: Run**, expected PASS. Commit
      `feat(adapters): add the boundary linter port and its contract suite`.

### Task 8: ESLint adapter, `detect` and `render`

**Files:**

- Create: `src/core/adapters/boundary-linters/eslint/adapter.ts`, `render.ts`,
  `rule-template.ts` in the same directory
- Test: `tests/core/adapters/boundary-linters/eslint/render.test.ts`,
  `tests/core/adapters/boundary-linters/eslint/generated-rule.test.ts`

**Interfaces:**

- Consumes: `boundaryGlobPattern` (Task 2), the port (Task 7).
- Produces:
  `class EslintBoundaryLinterAdapter implements BoundaryLinterAdapter`,
  `id = "eslint"`; generated file `.tea-rags/generated/boundaries.eslint.mjs`,
  default export = a flat-config array with the rule `tea-rags/boundaries`.

- [ ] **Step 1: Write the failing render tests.** The content imports only
      `node:` modules, starts with a "generated, do not edit" line naming
      `tea-rags boundaries sync`, and carries a hash of the policy. `detect`:
      `eslint.config.{js,mjs,cjs,ts}` → `supported`; only `.eslintrc*` →
      `unsupported` with the reason; neither → `absent`.
- [ ] **Step 2: Write the failing rule tests**: write the file to a temporary
      project, lint sources with the real ESLint, and assert the report for each
      form: `import`, `import type`, `export … from`, `import()`, `require`.
      Also: `./x.js` naming `x.ts`; a directory with `index.ts`; an alias
      `@core/*`; a file matched by two layers; a Windows-style filename; a bare
      package import, which is ignored. Message:
      `<source layer> may not depend on <target layer>     (.tea-rags/boundaries.yml)`.
- [ ] **Step 3: Write the parity test**: for every row of Task 2's table and
      both rule sets, the generated rule reports exactly when `judge` answers
      `forbidden`.
- [ ] **Step 4: Run**, expected FAIL. **Step 5: Implement.** The template is the
      rule's source as a string; the policy is embedded as JSON with compiled
      patterns. `typeOnly` is true only for the statement forms `import type`
      and `export type … from`; inline `type` specifiers leave a runtime edge.
- [ ] **Step 6: Run**, expected PASS. Commit
      `feat(adapters): render declared boundaries as an ESLint rule`.

### Task 9: ESLint adapter, `verify` and `importRules`

**Files:**

- Create: `src/core/adapters/boundary-linters/eslint/project-eslint.ts` (loads
  ESLint from the project root with `createRequire`), `import-rules.ts`,
  `verify.ts`
- Test: `tests/core/adapters/boundary-linters/eslint/import-rules.test.ts`,
  `tests/core/adapters/boundary-linters/eslint/contract.test.ts`

- [ ] **Step 1: Write the failing tests.** `contract.test.ts` runs the shared
      suite, plus `overridden` when a later config entry turns the rule off for
      one directory. `importRules` on a project where `src/a/**` restricts
      `**/b/**`: layers `a` and `b`, `b` may depend on `a`, `a` may not depend
      on `b`. A restriction on `node:fs` lands in `untranslated`. Both the core
      and the typescript-eslint rule id are read. ESLint missing from the
      project → an error naming the root.
- [ ] **Step 2: Run**, expected FAIL. **Step 3: Implement** through
      `ESLint#calculateConfigForFile` for one file per directory. A restriction
      is tested by matching its pattern against the relative specifier between
      the two sample files, the way ESLint does.
- [ ] **Step 4: Run**, expected PASS. Commit
      `feat(adapters): verify and import ESLint boundary rules`.

### Task 10: `tea-rags boundaries import | sync | check`

**Files:**

- Create: `src/core/api/internal/ops/boundary-linter-ops.ts`,
  `src/cli/commands/boundaries.ts`
- Modify: `src/core/api/index.ts` (export), `src/cli/create-cli.ts`
- Test: `tests/core/api/internal/ops/boundary-linter-ops.test.ts`,
  `tests/cli/commands/boundaries.test.ts`

**Interfaces:**

- Consumes: Tasks 3, 5, 7–9.
- Produces: `class BoundaryLinterOps` with `importDraft(root, linterId?)`,
  `sync(root)`, `checkLinters(root)`, `staleGeneratedFiles(root, policy)`. The
  last one compares bytes and runs no project code; Task 11 uses it.

- [ ] **Step 1: Write the failing tests.** `import` writes
      `.tea-rags/boundaries.draft.yml` with one comment per permission
      (`used by N     edges` or `not forbidden, unused`; without an index,
      `usage unknown`) and leaves an existing `boundaries.yml` alone. `sync`
      writes only changed files and prints the wiring line when `notWired`.
      `check` exits 1 on a violation or on any state but `inSync`, and 0
      otherwise. `check` without an index exits 2 and names `--linters-only`.
      `--linters-only` opens neither Qdrant nor DuckDB. No `boundaries.yml` →
      `sync` and `check` exit 0 and say so.
- [ ] **Step 2: Run**, expected FAIL. **Step 3: Implement**; the command is
      thin, as `init.ts` is. **Step 4: Run**, expected PASS. Commit
      `feat(cli): add boundaries import, sync and check`.

### Task 11: `review_changes`

**Files:**

- Create: `src/core/api/internal/ops/diff-families/declared-boundaries.ts`
- Modify: `diff-families/index.ts`, `diff-families/diff-family-detector.ts`,
  `ops/diff-detector-run.ts`, `ops/review-sections/architecture-section.ts`,
  `contracts/types/diff-detector-finding.ts`, `src/bootstrap/factory.ts`
- Test: `tests/core/api/internal/ops/diff-families/declared-boundaries.test.ts`,
  `diff-family-registry.test.ts` (add the entry)

**Interfaces:**

- Consumes: Tasks 2, 4, 6, 10. Follows `layering-back-edge.ts`.
- Produces: `declaredBoundariesDetector`, family `"declaredBoundaries"`, context
  field
  `boundaries: { read: BoundaryPolicyRead; staleGeneratedFiles: readonly string[] } | undefined`.
  Evidence is `{ kind: "forbiddenEdge" } & BoundaryLayerPair & { breach }` with
  `fileEdge` endpoints, or `{ kind: "staleLinterFile" }` with `file` endpoints.

- [ ] **Step 1: Write the failing tests.** An added forbidden edge gives one
      finding; the same edge held before the change gives none; a diff that
      turns `import type` into a runtime import where only `typeOnly` is allowed
      gives a `typeOnlyBreach`; a stale generated file gives one finding;
      `absent` → no status row; `invalid` → `built: false` with the message.
- [ ] **Step 2: Run**, expected FAIL. **Step 3: Implement**; the family judges
      `addedEdges`, plus kept edges whose `typeOnly` flag went away.
- [ ] **Step 4: Run** the directory, expected PASS. Commit
      `feat(api): report declared boundary breaches in review_changes`.

### Task 12: `api/public` becomes a pure contract

**Files:**

- Modify: `src/core/api/public/index.ts`, `src/core/api/public/app.ts`,
  `src/core/api/public/dto/review.ts`, `src/core/api/index.ts`,
  `src/cli/commands/doctor.ts`, and every `cli` / `bootstrap` import of a moved
  name
- Create: `src/core/contracts/types/temporal-cohesion.ts` (the report type moves
  from the temporal trajectory, which re-exports it)
- Test: `tests/core/api/public/sdp-runtime-import-direction.test.ts` (add)

- [ ] **Step 1: Write the failing test**: no file under `src/core/api/public`
      imports or re-exports from `adapters/` or `domains/`, `import type`
      included; no file under `src/cli` holds a literal `import()` of
      `core/adapters/`.
- [ ] **Step 2: Run**, expected FAIL, listing `index.ts`, `app.ts`, `review.ts`
      and `doctor.ts`.
- [ ] **Step 3: Move** the adapter re-exports to `core/api/index.ts` and repoint
      the imports. `doctor.ts` takes `EmbeddingProviderFactory` from that
      barrel. `app.ts` needs `QdrantPointReader` as a port type in
      `contracts/types/`. Keep the lazy imports lazy: `tea-rags prime` must not
      start loading the assembly barrel.
- [ ] **Step 4: Run** the test, the CLI and bootstrap suites, and
      `npx tsc --noEmit`; expected PASS. Compare `time tea-rags prime .` before
      and after. Commit
      `refactor(api): move adapter re-exports from api/public to the assembly barrel`.

### Task 13: This repository adopts it

**Files:**

- Create: `.tea-rags/boundaries.yml`,
  `.tea-rags/generated/boundaries.eslint.mjs`
- Modify: `eslint.config.js`, `.husky/pre-commit`, `.github/workflows/ci.yml`,
  `.claude/rules/domain-boundaries.md`, `tests/eslint-layer-guard.test.ts`

- [ ] **Step 1: Write `boundaries.yml`** from `domain-boundaries.md`. Its lean
      startup entries under `core/api/entry-points/` become their own layer that
      only `bootstrap` may use. `api-public` may depend on `contracts` and
      `primitives`.
- [ ] **Step 2: Run** `tea-rags boundaries sync`, add the printed line to
      `eslint.config.js`, and delete the layer patterns. The package bans for
      `primitives` stay.
- [ ] **Step 3: Update the layer guard test**: rule id and messages only. Add
      fixtures `bootstrap → domains` and `cli → adapters` through `import()`.
      Expected PASS.
- [ ] **Step 4: Run** `npm run lint`, expected no error. A new violation is
      fixed in code. If a rule turns out to be wrong, stop and ask the owner.
- [ ] **Step 5: Automate**: pre-commit runs `sync` when `.tea-rags/boundaries*`
      is staged and stages `.tea-rags/generated/`; CI runs
      `node build/cli/index.js boundaries check --linters-only` after the build.
- [ ] **Step 6:** Point `domain-boundaries.md` at the yml as the source of the
      matrix, keeping its prose. Commit
      `chore(config): generate the layer guard from declared boundaries`.

### Task 14: Per-domain files

**Files:**

- Modify: `src/core/adapters/filesystem/project-boundaries-config.ts`,
  `project-config-dir.ts`
- Test: `tests/core/adapters/filesystem/project-config-boundaries.test.ts`
  (add), `generated-rule.test.ts` (add)

- [ ] **Step 1: Write the failing tests.** `.tea-rags/boundaries/explore.yml`
      with `root: src/core/domains/explore` becomes the second rule set, files
      in name order. Its globs are repo-relative. Each of these throws: a
      missing `root`, a glob outside `root`, a domain file without
      `boundaries.yml`. The generated rule reports an edge only the domain file
      forbids.
- [ ] **Step 2: Run**, expected FAIL. **Step 3: Implement**; the policy, the
      detector and the port need no change. **Step 4: Run**, expected PASS.
      Commit `feat(config): declare boundaries inside one domain`.

### Task 15: Documentation, guidance and acceptance

**Files:**

- Create: `website/docs/usage/advanced/boundaries.md`,
  `tests/core/api/declared-boundaries-languages.test.ts`
- Modify: `website/docs/config/project-config-dir.md`, the
  `tea-rags://guide/architecture` source, the `get_architecture_report` tool
  description, `.claude/CLAUDE.md` navigator table if a navigator is added

- [ ] **Step 1: Write the language test**: three small fixture projects, Python,
      Ruby and Go, walked by the real extractors. Each reports its one forbidden
      edge. A Swift fixture reports none and lists `swift` as not judged.
- [ ] **Step 2: Run**, fix what fails, expected PASS.
- [ ] **Step 3: Write the docs**: the format, the three commands, the hook line,
      the limits (Swift, CI without an index), and how to add an adapter.
- [ ] **Step 4: Commit** `docs(api): document declared boundaries`.
- [ ] **Step 5: Live validation, owner-gated.** Build the worktree. Through
      `tea-rags call`: the eight reference edges of r8hme.52.10 as planned edges
      all answer `forbidden`. At the commit before Task 12, the report lists
      `api/public/dto/review.ts`. After Task 13, the detector's findings equal a
      list computed separately from the raw file edges. Record commands and
      numbers in the bead, then close it.
