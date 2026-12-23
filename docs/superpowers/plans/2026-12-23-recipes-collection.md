# Recipes Collection Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use
> superpowers:subagent-driven-development through the
> `dinopowers:executing-plans` wrapper. Steps use checkbox (`- [ ]`) syntax for
> tracking.

**Goal:** Give an agent the project's own rule for the task in front of it, or a
plain "no rule", through a `recipes` sub-collection and a `find_recipe` tool.

**Architecture:** A recipe file is parsed and validated at ingest into one chunk
whose payload carries the frontmatter. Each index run of a recipes collection
computes two similarity thresholds and an area-to-tags map into the stats cache.
`find_recipe`, the `find_symbol` tag line and the `recipeTriggers` review
section read those, and none of them touches general search.

**Tech Stack:** TypeScript, Qdrant, transformers.js 4.3.2, llama-server,
picomatch, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-23-recipes-collection-design.md`

## Global Constraints

- One recipe file: at most 150 lines and 9000 characters; 1–5 `when` lines;
  triggers of at least 3 characters.
- `include` defaults to `**/recipes/**/*.md`; codegraph is off for the type.
- `"*"` never reaches a recipes collection; an explicit name always does.
- Fewer than 8 recipes: `possible` at best and `calibrated: false`.
- Default model `ibm-granite/granite-embedding-english-r2`, 768 dimensions,
  8192-token window, CLS pooling, no prefixes.
- Values a user wrote by hand in `env` are never overwritten.
- Plugin edits go to `plugins/**` only, with a version bump.
- Existing tests are moved, never rewritten. No eslint-disable, no
  `--no-verify`.
- No reindex, no llama-server call, no `npm link`, no `npm run test:coverage` on
  the branch.

## Impact signals

| File                                           | commits | fanIn    | transitive impact | owner        |
| ---------------------------------------------- | ------- | -------- | ----------------- | ------------ |
| `src/core/types.ts`                            | 134     | 54 (hub) | 261               | artk0de 89%  |
| `src/core/contracts/types/project-config.ts`   | 5       | 30 (hub) | 375               | artk0de 100% |
| `src/core/api/internal/collection-resolver.ts` | 33      | 19 (hub) | 90                | artk0de 100% |
| `src/bootstrap/factory.ts`                     | 300     | 8        | 16                | artk0de 97%  |

The three hubs change in Tasks 1 and 2 only, plus one optional field on
`ChunkerConfig` in Task 6. `factory.ts` is touched by several tasks, so those
tasks merge one at a time.

## Threshold calibration (measured 2026-12-23)

Computed from the saved bake-off vectors (granite-english, cpu+fp32; webgpu+fp16
agrees within one intent). The null distribution is every `when` line against
every other recipe: 80 lines by 39 recipes, 3120 scores. A threshold for
family-wise rate α over n recipes is the null quantile at `(1 - α)^(1/n)`.

| α    | threshold | right recipe kept, of 71 | wrong recipe above | no-match above, of 20 |
| ---- | --------- | ------------------------ | ------------------ | --------------------- |
| 0.99 | 0.767     | 71                       | 28                 | 8                     |
| 0.50 | 0.805     | 50                       | 11                 | 0                     |
| 0.40 | 0.815     | 38                       | 2                  | 0                     |
| 0.25 | 0.824     | 21                       | 0                  | 0                     |

`T1` uses α = 0.99 and `T2` uses α = 0.25. Both spec targets also pass at α =
0.50, but there 11 of 61 confident answers for matched intents name the wrong
recipe, and the spec ranks a wrong rule below no rule. The cost is one extra
`find_symbol` read for the 50 right answers that land in `possible`. The fixture
is synthetic, so these values stay provisional until a real collection is
measured.

## Shared contract

Committed before any other task as `src/core/contracts/types/recipe.ts`. Every
later task imports these names.

- `RecipePayload { when, what, triggers, check?, tags, strength, paths }` is the
  payload key `recipe`; `paths` is already resolved (declared globs or derived
  area).
- `RecipeCalibration { possible, confident, recipeCount }`; absent means
  uncalibrated.
- `RecipeAreaTags { paths, tags }`; one row per recipe with tags.
- `RecipeCollectionStats { calibration?, areaTags }` is stored in the stats
  cache as the optional `recipes` field.

### Task 1: Move the search-target block out of `collection-resolver.ts`

**Files:** Create `src/core/api/internal/search-target-resolver.ts`. Modify
`collection-resolver.ts` and its importers. Move the matching tests
(`collection-resolver-targets`, `-target-lists`, `-orphans`).

**Produces:** `resolveSearchTargets`, `SearchTargetInput`,
`SearchTargetResolution`, `DeclaredCollectionsReader` from the new module.

- [ ] Run the resolver tests green as the baseline.
- [ ] Move `SearchTargetInput` through `searchTargetOf` verbatim; retarget
      importers; `CollectionNotFoundError` keeps its import from
      `explore/errors`: the `explore` facade grows the `prime` startup closure
      from 113 to 223 modules and adds a `stableDependencies` finding (measured
      in this task).
- [ ] Move the tests with only import paths changed; run them green.
- [ ] Review gate, commit.

### Task 2: Register the content type

**Files:** `project-config-dir.ts`, `collections-yaml-editor.ts`,
`collection-suggest-ops.ts`, `cli/commands/collections.ts`,
`search-target-resolver.ts`.

**Consumes:** Task 1's module and the `"recipes"` member of
`CollectionContentType`.

- [ ] Failing tests: `type: recipes` parses; a missing `include` becomes
      `["**/recipes/**/*.md"]` for this type and stays an error for others;
      `CODEGRAPH_ENABLED` defaults to `"false"`; `"*"` skips a recipes child; an
      explicit name resolves it; `collections suggest` proposes the type when a
      `recipes/` directory exists.
- [ ] Implement, run green, review gate, commit.

### Task 3: Recipe format

**Files:** Create
`src/core/domains/ingest/pipeline/chunker/recipe/recipe-format.ts` and its error
class beside the ingest errors.

**Produces:**
`parseRecipe(source: string, relativePath: string): { payload: RecipePayload; embeddingText: string }`,
throwing `RecipeFormatError` with `field` and `reason`;
`normalizeRecipeTag(tag: string): string`.

- [ ] Failing tests, one per rule and one near-miss per rule: 5 and 6 `when`
      lines, 150 and 151 lines, 9000 and 9001 characters, triggers of 3 and 2
      characters, `check` with and without `triggers`, each `strength`, unknown
      keys ignored.
- [ ] Failing tests for tags (`Rate Limit`, `rate-limit`, `rateLimit` give
      `rate_limit`) and area (`src/a/recipes/x.md` gives `src/a/**`,
      `recipes/x.md` gives `**`, nested `recipes/` uses the nearest, `paths`
      overrides).
- [ ] Implement, run green, review gate, commit.

### Task 4: Catalog and default model

**Files:** `model-catalog.ts`, `model-choice.ts`, `env-resolution.ts`,
`collection-suggest-ops.ts`.

**Produces:** optional `pooling?: "mean" | "cls"` and
`onnx?: { repo: string; file: string }` on `EmbeddingModelCatalogEntry`;
`collectionTypeEmbeddingModel("recipes")`.

- [ ] Failing tests: the catalog entry with a pinned Q8 GGUF whose revision,
      size and sha256 come from the published repository; the type default; at
      declaration a llama-server project gets `EMBEDDING_MODEL`, any other gets
      `EMBEDDING_PROVIDER=onnx` and the ONNX model; a hand-written value
      survives.
- [ ] Implement, run green, review gate, commit.

### Task 5: Pooling, prefixes, one ONNX daemon per model

**Files:** `adapters/embeddings/onnx/{worker,daemon,constants}.ts`, the ONNX
provider, embedding config parsing.

**Consumes:** `pooling` from Task 4.

- [ ] Failing tests: pooling resolves catalog, then `EMBEDDING_POOLING`, then
      `mean`, in all three worker calls; query and document prefixes reach the
      right side only; two models use two daemon sockets while the same model
      shares one; the three keys are accepted in a collection's `env`.
- [ ] Implement, run green, review gate, commit.

### Task 6: `RecipeChunker` and rejected files

**Files:** Create `chunker/recipe/recipe-chunker.ts`. Modify `types.ts`
(`ChunkerConfig.collectionContentType?`), `tree-sitter.ts`, `file-ingestor.ts`,
`skipped-file-store.ts`, payload builder, index result and status formatting.

**Consumes:** `parseRecipe` from Task 3.

- [ ] Failing tests: one chunk per file with `when` + `what` as content and
      `recipe` in the payload; other collection types still use
      `MarkdownChunker`; the type survives the worker boundary.
- [ ] Failing tests: a `RecipeFormatError` is recorded as the deterministic skip
      reason `recipeFormat` with its detail, the old point is deleted, the run
      continues, and both the index result and status list the file with its
      reason.
- [ ] Implement, run green, review gate, commit.

### Task 7: Calibration

**Files:** Create `src/core/domains/ingest/infra/recipe-calibration.ts`. Move
the fixture to `tests/fixtures/recipes/` with Int16 vectors. Modify
`stats-cache.ts` and the stats refresh after an index run.

**Produces:**
`computeRecipeCalibration(nullScores: readonly number[], recipeCount: number): RecipeCalibration | undefined`;
`RecipeCollectionStats` persisted per collection.

- [ ] Failing tests: quantiles on a known distribution; `undefined` below 8
      recipes; on the fixture at least 68 right top-1 answers at or above
      `possible`, no no-match intent and no wrong recipe at or above
      `confident`.
- [ ] Implement the pure function, run green, commit.
- [ ] After Task 6: embed every `when` line as a query, score it against the
      other recipes, persist the stats on every run and on a model change; test
      with a fake embedder.
- [ ] Review gate, commit.

### Task 8: `find_recipe`

**Files:** Create
`src/core/domains/explore/recipes/{recipe-area,recipe-zones,recipe-merge}.ts`,
`api/internal/ops/recipe-ops.ts`, `api/tools/find-recipe.ts`, DTO. Wire `app.ts`
and `factory.ts`.

**Consumes:** `RecipeCalibration`, `resolveSearchTargets`.

**Produces:**
`recipeCoversPath(paths: readonly string[], relativePath: string): boolean`;
`App.findRecipe(request)`.

- [ ] Failing tests: zones; merge by zone, then position between thresholds;
      narrower area first; area filter for a file and a directory; one embed per
      model identity; body only for a single confident recipe; `tag` without an
      embedder; every `reason`; the not-indexed error names the collection.
- [ ] Implement, run green, review gate, commit.

### Task 9: Tag line on `find_symbol`

**Consumes:** `RecipeAreaTags`, `recipeCoversPath`.

- [ ] Failing tests: covering and project-wide tags, deduplicated, at most 12,
      most frequent first; no field without a recipes collection; no Qdrant or
      embedding call; `semantic_search` and `hybrid_search` unchanged.
- [ ] Implement, run green, review gate, commit.

### Task 10: `recipeTriggers` in `review_changes`

**Consumes:** `RecipePayload`, `recipeCoversPath`.

- [ ] Failing tests: `unchecked`, `unverifiable`, satisfied, trigger only on
      added lines, area filter, `must` first, section absent from the default
      set without a recipes collection.
- [ ] Implement, run green.
- [ ] In `plugins/**`, replace the hard-coded six-section list with a call that
      omits `sections`; bump the version.
- [ ] Review gate, commit.

### Task 11: `tea-rags recipes validate <path>`

**Consumes:** `parseRecipe`.

- [ ] Failing tests: a valid file exits 0; an invalid one prints path, field and
      reason and exits 1; a directory validates every recipe under it.
- [ ] Implement, run green, review gate, commit.

### Task 12: Plugin surface and eval cases

- [ ] Write the four spec cases plus a control under
      `.claude-plugin/.benchmarks/recipes/` and run the baseline.
- [ ] Add the `write-recipe` skill, one routing row in `core.md`, the DDG step
      before TEMPLATE and the type in the `collections` skill; bump the version.
- [ ] Run the cases, record transcripts and verdicts, commit.

### Task 13: Website documentation

- [ ] Document the type, the file format, the tool, manual embedding settings
      and the English-only limitation; build the site; commit.

### Task 14: GGUF against ONNX comparison script

- [ ] Add a script that embeds the fixture through both runtimes and reports
      vector cosine, top-1 and both thresholds. The owner runs it. Commit.

## Execution order

Five implementation slots:

1. Shared contract, by the orchestrator.
2. Tasks 1, 3, 4, 13, and the pure half of 7.
3. Tasks 2, 5, 6, 8, 11.
4. Tasks 9, 10, 12, 14, and the wiring half of 7.
5. Whole-branch review gate and handoff.
