# Declared Boundaries — Design

Date: 2026-12-26. Beads: `tea-rags-mcp-r8hme.29` (detector),
`tea-rags-mcp-7sxz6` (per-domain files). Status: approved by the owner on
2026-12-26.

## Intent

Every architecture detector shipped so far infers architecture from the code.
None knows what the owner intended, so a forbidden dependency is invisible
unless it also happens to look unstable, hub-like or cyclic. The only guard in
this repository is a set of hand-written ESLint `no-restricted-imports` zones.
They are not part of the product, they cover TypeScript only, and they have
holes: the resolved config for `src/bootstrap/**` forbids `cli` and nothing
else, while `.claude/rules/domain-boundaries.md` also forbids `domains`.

The owner declares the target architecture once, in `.tea-rags/boundaries.yml`.
TeaRAGs judges code in any indexed language against it, and keeps the project's
own linter in step with it.

## Goals

- One declaration format for every language whose codegraph file edges come from
  written references (imports, requires, constants).
- A forbidden edge is reported in `get_architecture_report`, in its
  `plannedEdges` mode (before the code exists), and in `review_changes`.
- Linter support is a substrate: a port, a registry and a shared contract test
  suite. ESLint is the first adapter. Adding a linter touches no detector code.
- Generated linter rules cannot drift from the declaration unnoticed.

## Non-goals

- Inferring or proposing an architecture. No `boundaries.yml`, no findings.
- Adapters other than ESLint in this work.
- Package-level bans (`node:fs` in `primitives`). They stay hand-written.
- Judging calls that have no file edge behind them (see Evidence).

## Anti-goals

- A baseline of forgiven violations. An exception states a reason and is
  reported as stale once nothing uses it.
- Running a project's linter config from an MCP call. ESLint configs are code.
- An indexing run writing into the user's repository.

## Decisions made by the owner

- `boundaries.yml` is hand-authored, has priority over inferred layering, and is
  never required (2026-10-11).
- Rules are an allowlist: an undeclared dependency between two layers is a
  violation (2026-12-26).
- It works for all languages, and linter sync is built as a pluggable substrate
  from the start, ESLint first (2026-12-26). This replaces the 2026-10-11
  deferral of harvesters.
- `boundaries.yml` is the source of truth. Linter rules are generated from it;
  existing linter rules are imported once, as a draft (2026-12-26).

Everything below is the author's proposal unless it restates one of these.

## Approaches

**Rule form.** (1) Allowlist per layer: complete, a new dependency cannot slip
in, but the whole matrix has to be written. (2) Denylist: easy to start, a
forgotten ban is silent, which is how the `bootstrap` hole appeared. (3) Ordered
layer list: shortest, but cannot say "domains do not see each other" or "`mcp`
only through `api/public`". **Picked: 1.**

**Sync direction.** (1) `boundaries.yml` → linter: one source, hand-written
linter zones move into the yml. (2) Linter → yml: no change to the linter
config, but its holes become the architecture. (3) Both ways: no answer to which
side is right after a conflict. **Picked: 1**, plus a one-time import.

## Declaration format

```yaml
# .tea-rags/boundaries.yml
version: 1
layers:
  mcp:
    paths: ["src/mcp/**"]
    mayDependOn: [api-public]
  api-public: # listed before api: the first matching layer owns the file
    paths: ["src/core/api/public/**"]
    mayDependOn: [contracts, primitives]
  api:
    paths: ["src/core/api/**"]
    mayDependOn: [api-public, domains, contracts, primitives, adapters]
  domains:
    paths: ["src/core/domains/*/**"]
    isolated: true
    mayDependOn: [contracts, primitives, adapters]
  primitives:
    paths: ["src/core/primitives/**"]
    mayDependOn: [{ layer: contracts, typeOnly: true }]
  contracts:
    paths: ["src/core/contracts/**"]
    mayDependOn: []
exceptions:
  - from: "src/core/<source glob>"
    to: "src/core/<target glob>"
    reason: "why this deviation is accepted"
```

The block shows the format. The matrix this repository adopts is settled in
delivery step 4.

Semantics:

- **Ownership.** Layers are tried in declaration order; the first match owns the
  file. Globs are repo-relative picomatch globs.
- **Same layer.** Edges inside one layer are allowed, unless `isolated: true`.
- **`isolated`.** Each value of the first single-`*` path segment is a slice,
  and slices must not depend on each other. `isolated` on a layer where any glob
  lacks such a segment is a config error.
- **`mayDependOn`.** A layer name, or `{ layer, typeOnly: true }`. It is not
  transitive. An unknown layer name is a config error.
- **Unassigned files.** An edge with an endpoint in no layer is not judged. The
  summary counts such files and lists their top directories, so partial adoption
  works and gaps stay visible.
- **Exceptions.** `reason` is mandatory. An excepted edge is not a violation;
  the summary still lists it with its reason. An exception matching no edge is
  reported as stale.
- **No `.local` override.** Architecture is shared. A `boundaries.local.yml` is
  a config error, not a silent no-op.
- Any config error throws `ProjectConfigError` naming the file and key. In the
  report and in review the detector then answers `built: false` with that
  message; other detectors are unaffected.

## Evidence

The detector reads the production file graph the other detectors use
(`readProductionArchitectureGraph`), so tests and tooling are already excluded.
It knows paths and edges, and nothing about languages.

- Type-only edges are already in that graph since `89k7k.31`. The dedicated
  type-only table tells which edges are type-only; one new read exposes it as a
  flag. A target also reached by a runtime import counts as runtime.
- Edges with `origin: "model"` are probabilistic and are not judged.
- **Calls without a file edge are not judged.** A call through an interface can
  resolve to an implementation in a forbidden layer. That is dependency
  inversion working as intended, and reporting it would punish correct code.
- **File edges derived from calls are not judged either**, for the same reason.
  Swift has no per-file imports, so its file edges come from resolved calls
  (`fileEdgesFromResolvedCalls`). Such an edge records no import text, and that
  function is the only producer of edges without one. The detector therefore
  skips every edge without import text and needs no language names. The summary
  counts them per language and lists a language with no judged edge as not
  judged. Swift gets no findings in this work; the follow-up is
  `tea-rags-mcp-3zojm`.
- The report states the languages judged. A language with incomplete import
  resolution makes the result a lower bound. The summary carries no such mark
  (not built); the boundaries page says that every result is a lower bound.

## Output

`get_architecture_report` gains the detector `declaredBoundaries`. Violations
are grouped by layer pair: kind (`forbidden`, `isolation`, `typeOnlyBreach`),
source and target layer, file edges with import text, the usual impact tier and
maintenance cost. The summary carries layer and judged-edge counts, files no
rule set owns, stale exceptions, permissions no edge uses, and cycles inside the
declared permissions. The last three name the yml they come from, and are
informational and never violations. A run scoped to a path pattern also says how
many forbidden edges the pattern left out.

`plannedEdges` verdicts gain a `boundary` field: `allowed`, `allowedTypeOnly`
(legal as `import type`, forbidden at runtime), `forbidden` with the rule that
forbids it, or `unassigned`. The input schema does not change. It needs only
paths, so it also answers for files that do not exist yet, where the norms
verdict is `UNJUDGED`.

`review_changes` gains a `declaredBoundaries` diff family over the added edges,
plus a finding when a generated linter file no longer matches the declaration.

## Linter substrate

```
.tea-rags/boundaries.yml ─► BoundaryPolicy (compiled, linter-neutral)
                              ├─► declaredBoundaries detector, review, planned edges
                              └─► BoundaryLinterAdapter
                                    └─ eslint │ import-linter │ packwerk │ …
```

`BoundaryLinterAdapter` has four operations:

| Operation | Input → output                                                      | Runs project code |
| --------- | ------------------------------------------------------------------- | ----------------- |
| `detect`  | project root → is this linter configured, and in a supported form   | no                |
| `import`  | project root → draft policy, plus rules it could not translate      | yes, CLI only     |
| `render`  | policy + facts → files with content, plus inexpressible rules       | no                |
| `verify`  | project root + policy → `inSync`, `stale`, `notWired`, `overridden` | yes, CLI only     |

`BoundaryPolicy` holds a list of rule sets from the start: the project's, and
later one per domain. An edge must pass every rule set that covers it, in the
detector and in the generated linter file alike, so step 5 changes neither the
port nor the generated format.

`render` is pure and deterministic over the policy and its render facts (for
ESLint, the `tsconfig` aliases), which the caller reads and passes in. The facts
also carry `configFiles`, the current content of linter files users edit too,
because packwerk reads its rules only from `package.yml`; `render` keeps what it
does not own there and removes its own part when no rule is left. That lets
`review_changes` detect a stale file by comparing bytes, without running any
project code. The shared contract suite runs against every registered adapter:
render is deterministic, a rendered policy verifies as `inSync`, a changed
policy as `stale`, and each inexpressible rule is named rather than dropped.

### ESLint adapter

- **Output:** `.tea-rags/generated/boundaries.eslint.mjs`, committed and
  self-contained. It holds one inline rule, `tea-rags/boundaries`, and the
  compiled policy. CI does not need TeaRAGs. The project adds one import to its
  flat config; `sync` prints that line and never edits `eslint.config.*`.
- **Matching:** the rule resolves the specifier to a repo path and matches that,
  never the specifier text. Two zones in this repository were dead for months
  because text globs never matched relative imports. Layer globs are compiled to
  regular expressions at render time, so the file imports only `node:` modules.
- **Coverage:** static import and export-from (including `import type`), dynamic
  `import()` and `require` with a literal.
- **Aliases:** `tsconfig` `paths` are read at render time and embedded. This
  repository has none, so a fixture project covers them. An alias form that
  cannot be mapped is listed as inexpressible.
- **`import`:** asks the project's own ESLint for the resolved config of every
  file, as `verify` does for every file a layer owns, and reads
  `no-restricted-imports` in both core and typescript-eslint form. It writes
  `.tea-rags/boundaries.draft.yml` and never touches `boundaries.yml`. A
  denylist cannot prove a permission was meant, so each permission is commented
  as `used by N edges` or `not forbidden, unused`.
- **Unsupported:** legacy `.eslintrc`. `detect` reports it with the reason.

## CLI and automation

- `tea-rags boundaries import [--linter eslint]` writes the draft.
- `tea-rags boundaries sync` renders every detected linter's files.
- `tea-rags boundaries check [--linters-only] [--json]` exits non-zero on
  violations or drift. `--linters-only` needs no index and suits plain CI. The
  full check needs an indexed project.

Automation in this repository: pre-commit runs `sync` when `boundaries.yml` is
staged and stages the result; CI runs `check --linters-only`. For other projects
the docs show the same hook line. TeaRAGs does not install hooks.

**Known limit.** In a language without an adapter, enforcement in CI needs an
index. An index-free check is a separate task, `tea-rags-mcp-9uug7`.

## Placement

| Piece                                        | Location                                                    |
| -------------------------------------------- | ----------------------------------------------------------- |
| `BoundaryPolicy`, `BoundaryLinterAdapter`    | `core/contracts/types/`                                     |
| Policy compilation and edge judgement (pure) | `core/primitives/boundaries/`                               |
| Reading and validating the yml               | `ProjectConfigDir#readBoundaries`                           |
| Detector                                     | `boundary-diagnostics/declared-boundaries.ts`               |
| Diff family                                  | `api/internal/ops/diff-families/`                           |
| Adapters and `BoundaryLinterRegistry`        | `core/adapters/boundary-linters/<linter>/`                  |
| Import, sync, check use cases                | one ops class in `api/internal/ops/`; CLI is a thin command |

Detector types get their own file. `boundary-diagnostics/types.ts` is a hub
(fanIn 15, 50 commits, 44% bug-fix rate) and should not grow. Project ESLint is
loaded from the project root, never from TeaRAGs' own dependencies.

## Delivery order

1. Policy, yml reader, detector, report and planned edges.
2. Linter port, registry, contract suite, ESLint adapter, CLI.
3. `review_changes` family and drift finding.
4. This repository adopts it: `boundaries.yml` written from
   `domain-boundaries.md`, layer zones in `eslint.config.js` replaced by the
   generated file. `tests/eslint-layer-guard.test.ts` keeps its fixtures and
   expected verdicts; only the rule id and message change. Package bans stay.
   Violations that already exist are fixed before the switch, not excepted. Two
   are known: the type import in `api/public/dto/review.ts`, and the dynamic
   import of `adapters/embeddings/factory.js` in `cli/commands/doctor.ts`, which
   today's ESLint zone does not report. **Decided by the owner:** `api-public`
   may depend on `contracts` and `primitives` only. `api/public/index.ts`
   re-exports about a dozen adapter modules today, mostly runtime values; they
   move to the assembly barrel `core/api/index.ts`. No file in `src/mcp` names
   any of them; the users are `cli` and `bootstrap`, which may already import
   that barrel.
5. Per-domain files (`7sxz6`): `.tea-rags/boundaries/<domain>.yml`, same format
   plus a `root`. It judges only edges with both ends under `root`, so it can
   tighten the project file and never loosen it. A project-level exception does
   not silence a domain rule. Domain files require a `boundaries.yml`.

## Acceptance

- The eight reference edges from `r8hme.52.10` are judged `forbidden` as planned
  edges. Only one still appears in the code in a direct search:
  `api/public/dto/review.ts` → `domains/trajectory/codegraph/temporal`. The
  report must find it on the live index in step 1, before step 4 fixes it.
- On this repository the detector's findings equal an independently computed
  list of forbidden edges, with no extra and no missing ones.
- The generated ESLint rule and the detector agree on every edge between
  assigned TypeScript files. Any disagreement is explained by a listed limit.
- Fixture projects in Python, Ruby and Go each report a forbidden edge.
- A project without `boundaries.yml` gets the same report as today.

Live validation and any reindex stay owner-gated. The design adds no payload
field. It did need a walker change: Go file edges are new, so a Go project
indexed earlier needs `--force-enrichments codegraph --languages go`, which also
moves its file-level graph signals.

## Left to the builder

Exact DTO field names, evidence caps, message wording, and the internal split of
the ops class. New symbol names go through `get_naming_lexicon` first.
