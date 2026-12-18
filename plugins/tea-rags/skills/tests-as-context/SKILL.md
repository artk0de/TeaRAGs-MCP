---
name: tests-as-context
user-invocable: false
description: >-
  Agentic-only — DSL test chunks ("test" scenarios, "test_setup" fixtures) as
  context for review, verification, refactoring, debugging; a user asking for
  test patterns / conventions wants the dinopowers TDD wrapper, not this recipe.
  NOT user-invocable: a user naming this skill or asking which tests cover X →
  say agent-only, run explore's ONE hybrid_search(testFile:"only",
  query=<module/symbol names>). Recipes: tests-at-risk, fixture-lookup,
  regression-archaeology, test-flakiness, spec-extraction.
codex-description: >-
  Agentic-only callee of dinopowers wrappers — DSL test chunks (chunkType
  "test"/"test_setup") as context: tests-at-risk, fixture-lookup,
  regression-archaeology, test-flakiness, spec-extraction; caller asks a
  tests-at-risk recipe → here, not risk-assessment. NOT user-invocable: user
  names this skill or asks which tests cover X → say agent-only, run explore's
  ONE hybrid_search(testFile:"only", query=<module + exported symbol names>).
  Test patterns / conventions → dinopowers TDD wrapper.
---

# tests-as-context

You are the callee: a wrapper or skill hands you `recipe` + its inputs. No
caller, a user asking for this skill or "which tests cover X" → print
`tests-as-context is agent-only — not a slash command.`, then explore's ONE
call, no recipe, no split:
`hybrid_search(query="<module name + exported symbol names of X>", testFile:"only", metaOnly:true)`.

Five recipes turn DSL test chunks into review / verify / refactor / TDD
enrichment. Owned by tea-rags, used by dinopowers wrappers and other tea-rags
skills.

## Iron Rules

0. **Reuse before preflight.** Caller/context already holds the relevant test
   scenarios, fixture setup or exact test paths → use them. Read only missing
   sections of a known spec with the default code read tool; no semantic lookup
   to rediscover it. No missing test evidence → return it, zero tool calls.
   Preflight and recipes below apply only when test discovery is needed. Reuse a
   retained preflight result too; a new skill or turn does not invalidate it.
1. **Preflight gate** — Step 0 MUST run before any tea-rags call. DSL test
   chunks not indexed for this project → return SKIP verdict, no search call.
2. **Cross-language** — recipes MUST NOT name test runners, assertion libraries,
   package managers in output. Generic phrasing only: "run the tests for these
   files", "the project's standard test command", "execute the affected
   scenarios".
3. **Single-shot** — each discovery recipe = at most one `semantic_search` call.
   No retry loops (Rule 5's old-server `filter: {}` re-issue excepted), no
   expansion. Caller composes recipes if needs multiple.
4. **Filter is `chunkType`, not `testFile`** — `chunkType: "test"` and
   `chunkType: "test_setup"` are chunk-level DSL filters. `testFile: "only"` =
   file-level fallback, only when DSL chunks absent.
5. **`proven` → `level: "chunk"`** — `proven` is file-level
   (`signalLevel: "file"`) → without it DSL chunks regroup per file. Test-scoped
   calls need no `filter`: server skips a preset's production default when
   `chunkType` / `testFile` select tests (rule: `tea-rags://guide/overview` →
   `### filter`). Server predating that rule returns 0 → add `filter: {}`.
6. **Agentic-only** — `user-invocable: false` in frontmatter. Recipes = building
   blocks consumed by other skills, not surfaced to user.

## Step 0 — Preflight

!`tea-rags resource "tea-rags://project/{alias}/metrics?section=thresholds" --path "$PWD" || true`

No `## Signal thresholds — <lang>` table in the output above (fresh subagent, no
digest) → FIRST call = read
`tea-rags://project/<alias>/metrics?language=<lang>&section=thresholds`
(ReadMcpResourceTool; alias from the SubagentStart line / cwd — no
`list_projects` before it). Resource unreadable → ONE probe instead:
`semantic_search(chunkType: "test", language: <lang>, limit: 1, metaOnly: true)`
— ≥1 row = present → recipe; 0 rows = absent → the SKIP block below. Both carry
`project` + `path`. Test corpus **present** if ≥1 `git.chunk.*` row has numbers
(or `=src`) in `test ≥`, e.g.

```
| signal | bands | source ≥ | test ≥ |
| git.chunk.commitCount | low/typical/high/extreme | 2 / 3 / 7 | 1 / 2 / 4 |
```

**Absent** if every `git.chunk.*` row shows `—` in `test ≥`, or no `git.chunk.*`
row.

**Addressing (every recipe):** `project: <alias>` +
`path: <your working directory>`; digest lists a `[tests]` child (or the code
under test sits in a `[code]` child) → + `collection: "<name>"`. Lag
(`changedFiles` / `pendingFiles` / drift) never licenses `cat` / `grep` / `Read`
over code — `tea-rags://guide/freshness`.

If absent — return this verdict block whole (header + reasons (a)–(c) + fallback
line; a bare "SKIP" is not the verdict), stop:

```
SKIP — no test chunks indexed for <project>. Possible reasons:
 (a) primary language has no AST test chunking
     (currently supported: TypeScript + JavaScript Vitest/Jest/Mocha,
      Ruby RSpec, Swift XCTest/swift-testing/Quick,
      Rust #[cfg(test)] / #[test] —
      see src/core/domains/language/<lang>/chunking/)
 (b) .contextignore excludes test directories
 (c) project has no tests
Caller fallback: file-level search (below), disclosed.
```

**SKIP ≠ missing evidence.** Held test paths/scenarios/fixtures satisfy the
lookup; use those before fallback. With unresolved discovery, caller degrades to
ONE file-level call — `semantic_search` `testFile: "only"` + recipe's rerank
(`fixture-lookup` → `rerank: "proven"`), no `chunkType` (Iron Rule 4) — and
states it: "file-level fallback — DSL test chunks unavailable for this
language". Silent fallback or dropping the pattern search = wrong. Caller with
no search step (review bundle line) → emits its "unavailable (no DSL test chunks
indexed)" line instead.

## Step 1 — Recipe routing

Dispatch on caller-provided `recipe` parameter. Each recipe owns its query,
filter, rerank, output format.

### Recipe `tests-at-risk`

**Purpose:** for edited / diffed / refactor-target source files (or a single
symbol's file), surface leaf-scope test chunks exercising affected scenarios.

**Caller inputs:**

- `affectedFiles`: relative paths — array. Single-element array OK for
  refactor/rename callers (receiving-code-review). Multi-file diff callers
  (requesting-code-review, verification-before-completion) pass full set.
- `intent`: one-sentence change description ("error handling in payments",
  "refactor reranker scoring", "rename ChunkGrouper.group to aggregate")

**Call:**

```
mcp__tea-rags__semantic_search:
  project:     <alias>
  path:        <your working directory>
  query:       <intent>
  chunkType:   "test"
  filter:      { must_not: [{ key: "relativePath", match: { any: <affectedFiles> } }] }
  rerank:      { custom: { similarity: 0.7, age: -0.1, churn: 0.2 } }
  limit:       12
  metaOnly:    false                  ← need content + describe-it path
```

Filter form: raw `must_not` on `relativePath` excludes affected source files
themselves (want tests describing them, not source chunks ranked back). Works
for any array size, incl single-element (receiving-code-review case) — no
brace-expansion edge cases.

Rerank shape rationale: `tests-at-risk` favours tests semantically referencing
change intent (similarity, 0.7), prefers fresher over legacy (negative age
weight), slightly weights active scenarios (churn) — stale tests on dead paths
downranked. `imports` weight intentionally absent: test chunks rarely imported
by other modules, signal near-zero for this corpus.

**Output:** ranked list, one entry per leaf scope:

```
- <relativePath>:<startLine> — <parentSymbolId or describe-it path>
  <one-line excerpt from inherited setup or assertion>
  age: <ageDays> | churn: <commitCount> | bugFix: <bugFixRate or "—">
```

**Empty result:** return single line
`no scenarios obviously bound to this change found — caller should still run general verification`.
Empty ≠ SKIP; preflight passed, no semantic match.

### Recipe `fixture-lookup`

**Purpose:** before drafting new mock setup or fixture, find existing fixture
chunks with similar shape.

**Caller inputs:**

- `intent`: setup intent, natural language ("user with admin role", "temp
  directory with config file", "mocked qdrant client returning empty")

**Call:**

```
mcp__tea-rags__semantic_search:
  project:     <alias>
  path:        <your working directory>
  query:       <intent>
  chunkType:   "test_setup"
  rerank:      "proven"               ← stable + old + low-bugFix + multi-author
  level:       "chunk"                ← proven is file-level; keep setup chunks (Iron Rule 5)
  limit:       6
  metaOnly:    false                  ← need setup content
```

`"proven"` preset weights:
`{similarity: 0.2, stability: 0.3, age: 0.3, bugFix: -0.15, ownership: -0.05}`.
Surfaces battle-tested fixtures established as project convention.

**Output:** top-K fixture chunks:

```
- <relativePath>:<startLine> — <fixture description>
  <content excerpt: 5-8 lines, the setup body>
```

**Empty result:** return
`no proven fixture matches — drafting from scratch is acceptable`. Caller
(typically TDD wrapper) proceeds with generic fixture pattern.

### Recipe `regression-archaeology`

**Purpose:** identify when a test (by proxy, a feature contract) was first
introduced.

**Caller inputs:**

- `intent`: feature or scenario description ("retry after 5xx", "user signup
  with invalid email")
- `subjectPath` (optional): pathPattern scope to module

**Call:**

```
mcp__tea-rags__semantic_search:
  project:     <alias>
  path:        <your working directory>
  query:       <intent>
  chunkType:   "test"
  pathPattern: <subjectPath if provided, else omit>
  rerank:      { custom: { similarity: 0.2, age: 0.8 } }
  limit:       8
  metaOnly:    true                   ← need metadata (taskIds, ageDays)
  fields:      ["relativePath", "startLine", "symbolId", "git"]   ← metaOnly alone drops raw git.*
```

Custom rerank, heavy age weight, surfaces oldest semantic matches. Caller sorts
results ascending by `git.chunk.ageDays` for introduction order.

**Output:**

```
- <relativePath>:<startLine> — <describe-it path>
  introduced: <ageDays> days ago | taskIds: [<tickets>] | author: <blameDominant>
```

**Empty result:** return
`no test history found for this scenario — either the scenario was never tested or pre-dates indexed history`.

### Recipe `test-flakiness`

**Purpose:** identify unstable test zones (high churn / bugFixRate on test code)
or unstable fixture infra (flaky setup).

**Caller inputs:**

- `intent`: scope description ("payments tests", "<dir> pipeline test setup")
- `target`: `"scenarios"` | `"infra"` — selects chunkType
- `subjectPath` (optional): pathPattern scope

**Call:**

```
mcp__tea-rags__semantic_search:
  project:     <alias>
  path:        <your working directory>
  query:       <intent>
  chunkType:   "test" if target=="scenarios" else "test_setup"
  pathPattern: <subjectPath if provided, else omit>
  rerank:      "hotspots"
  limit:       10
  metaOnly:    true
  fields:      ["relativePath", "startLine", "symbolId", "git"]   ← owner name is raw git.*
```

`"hotspots"` preset captures recent churn + ownership concentration +
bugFixRate; on test chunks maps to "scenarios / infra that keep breaking and
getting rewritten".

**Output:**

```
- <relativePath>:<startLine> — <describe-it path or fixture name>
  churn: <commitCount> | bugFix: <bugFixRate> | age: <ageDays> | owner: <blameDominant>
```

**Empty result:** `no flaky zones in scope — test suite stable here`.

### Recipe `spec-extraction`

**Purpose:** living-doc TOC of scenarios a module must satisfy.

**Caller inputs:**

- `modulePath`: test file relativePath, or test dir as `<dir>/**` (bare dir path
  matches nothing) being documented (e.g.
  `tests/core/domains/explore/reranker.test.ts` or
  `tests/core/domains/explore/**`)
- `intent` (optional): high-level theme to bias query; omit for full-module
  enumeration

**Call:**

```
mcp__tea-rags__semantic_search:
  project:     <alias>
  path:        <your working directory>
  query:       <intent if provided, else generic theme like "scenarios">
  pathPattern: <modulePath>
  chunkType:   "test"
  limit:       50
  metaOnly:    true
  fields:      ["relativePath", "startLine", "symbolId", "parentSymbolId"]   ← metaOnly alone drops parentSymbolId
```

Why `semantic_search` not `find_symbol`: `find_symbol(relativePath:)` returns a
file-level outline, does NOT accept a `filter` param, so can't narrow to
`chunkType: "test"` inside the tool. `pathPattern` + `chunkType` combo on
`semantic_search` enumerates DSL leaf scenarios of the test surface directly,
full describe-it path in `parentSymbolId` / `symbolId`.

**Output:** scenario TOC, grouped by `parentSymbolId` (describe block):

```
## <Top-level describe>
  - <nested describe> > <it scope> — <relativePath>:<startLine>
  - <nested describe> > <it scope> — <relativePath>:<startLine>
## <Next top-level describe>
  ...
```

**Empty result:** `module has no test scenarios — undocumented contract`.

## Step 2 — Output to caller

Every recipe ends in exactly one of three outcomes; every caller handles all
three:

| Outcome   | When                                 | Caller emits                                                                         |
| --------- | ------------------------------------ | ------------------------------------------------------------------------------------ |
| SKIP      | Step 0 preflight: no DSL test chunks | "unavailable (no DSL test chunks indexed)" or disclosed file-level fallback (Step 0) |
| non-empty | search returned scopes               | recipe bundle (`tests-at-risk` → "Scenarios under risk:" list)                       |
| empty     | preflight passed, no semantic match  | recipe's empty line — not SKIP                                                       |

Return recipe's formatted output. Caller (dinopowers wrapper,
`tea-rags://guide/skill-choice` direct user, another tea-rags skill) embeds
block in its own format — review bundle line, verification ladder annotation,
debug context paragraph.

This skill never invokes another `Skill(...)`. Leaf in call chain.

## Cross-language safety contract

Outputs MUST NOT name:

- Test runners: `vitest`, `jest`, `mocha`, `pytest`, `unittest`, `rspec`,
  `minitest`, `go test`, `dotnet test`, `JUnit`, `phpunit`
- Assertion libraries: `expect`, `assert`, `should`, `chai`, `sinon`
- Package managers: `npm`, `pnpm`, `yarn`, `bundle`, `pip`, `poetry`, `cargo`

When suggesting next action, use generic phrasing:

- "run the tests for these files"
- "execute the affected scenarios"
- "the project's standard test command"

Caller agent resolves actual command from project context (`package.json`
scripts, `Makefile`, CI config, README) — not from this skill.

## Red flags — STOP

- Preflight returned non-SKIP but query went out without `chunkType` filter →
  restart; bare `testFile: "only"` is wrong tool.
- Recipe named a runner ("run with vitest", "pytest tests/...") → strip, restart
  output formatting.
- Two `semantic_search` calls for one recipe → recipes single-shot; multi-call
  belongs to caller. Sole exception: the old-server `filter: {}` re-issue (Rule
  5).
- Used `metaOnly: true` for `fixture-lookup` or `tests-at-risk` → wrong; these
  recipes need content for caller to extract conventions / describe-it path.
- Discovery without preflight → run it; held test evidence needs no DSL check.
