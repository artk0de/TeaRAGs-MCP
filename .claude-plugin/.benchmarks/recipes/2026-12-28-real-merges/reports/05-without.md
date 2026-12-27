## Review of the current branch against `main`

I found one major and two minor issues. The major one is about how the change is
described; I found no major code defect. No tests or builds ran, because this
checkout has no `node_modules`.

### Findings

**[major] The commit message describes only a small part of the change**
(`f286d66`)

- **Now:** the subject is
  `fix(language): shell loops and command prefixes no longer hide env variable reads`.
  The diff also adds Go import-to-file edges, reworks `boundaries check`,
  tightens which globs are accepted and replaces the hand-written layer rules in
  `eslint.config.js`.
- **Why it matters:** history and release notes will show a shell patch. People
  whose `boundaries.yml` now fails to load, or whose check now exits 2, get no
  notice.
- **Suggestion:** split it into commits by area, and state the new rejections
  and the minimum ESLint version (8.57.0) in their messages.

**[minor, older than this branch] A prefixed `read` still produces false env
variable reads**
(`src/core/domains/language/bash/walker/passes/env-variable-reads.ts:171`)

- **Now:** `read`, `mapfile` and `printf -v` are recognised only when the
  command name comes first. In `IFS= read -r LINE` the assignment comes first,
  so `LINE` is not counted as set by the script.
- **Why it matters:** a later `$LINE` is reported as an environment variable,
  and `while IFS= read -r` is a very common idiom. This is from reading the
  code; I did not run it.
- **Suggestion:** find the `command_name` child instead of taking the first
  child, take the words after it, and add this case to
  `env-variable-reads.test.ts`.

**[minor] New graph logic sits in the facade**
(`src/core/api/internal/facades/graph-facade.ts:1007`)

- **Now:** `listLayerFilesMissingFromGraph` reads the graph, filters files,
  matches layer ownership and routes sub-collections inside `GraphFacade`.
- **Why it matters:** the facade is already about 1,200 lines, and the project
  rule is that facades validate and delegate.
- **Suggestion:** move it to an Ops class in `api/internal/ops/`, as
  `recipes/api/add-facade-method.md` describes.

### Check before merging

- **Parser versions:** Bash and Go output changed and their pinned digests were
  updated, but the versions stay at 3 and 7. If either version has already been
  released, existing indexes will not recompute. This checkout has no release
  tags, so I could not tell.
- **Stricter globs:** character classes such as `src/[ab]/**` are now rejected
  in `boundaries.yml`. This looks intended.
- **Duplicate type:** `LayerFileMissingFromGraph` is declared in both
  `graph-facade.ts` and `boundaries-check.ts`.

### Naming

MISFIT

- src/cli/commands/boundaries.ts:203 — [minor] `BoundariesExit` describes
  arguments passed to a function but lacks the suffix its neighbours use; harder
  to recognise; rename to `BoundariesExitArgs`, as in `CallArgs`

NEW_TERM

- src/cli/commands/boundaries-check.ts:50 — `LayerFileMissingFromGraph`
  introduces a new term
- src/core/api/internal/facades/graph-facade.ts:431 —
  `LayerFileMissingFromGraph` introduces a new term
- src/core/api/internal/ops/boundary-project-root.ts:16 — `start` is new here;
  `realFile` is the existing term
- src/core/domains/ingest/operations/indexing.ts:119 — `file` holds a resolved
  path; `absolutePath` is the usual name

conforming: 339; novel: 146

### Project recipes

- RECIPE `recipes/api/add-facade-method.md` → violated: `graph-facade.ts:1007`
- RECIPE `recipes/ingest/enrichment/*` (five) → not applicable: the only
  coordinator change is a read-only file filter
- RECIPE `recipes/trajectory/codegraph/add-run-wide-map.md` → not applicable: no
  run-wide map is added
- RECIPE `recipes/ingest/operations/*` (two) → not applicable: the reindex flow
  is unchanged
- RECIPE `recipes/ingest/pipeline/isolate-embedding-failure.md` → not
  applicable: no embedding code changed

I judged all but the first from their summaries, without opening them.

### Coverage

- **Size:** 71 files changed, above the review's 15-file limit. Since you asked
  for no questions, I read the non-generated source and config diffs instead of
  narrowing. I did not read most test diffs or the generated ESLint rule.
- **Structure:** the change report shows no new dependency cycles or
  architecture violations. Its graph lagged the branch, and the answer was
  trimmed to fit.
- **Not assessed:** callers of changed symbols, similar code that should have
  changed too (the lookup failed), and most of the 960 doc references to changed
  code.

Nothing was posted or modified.
