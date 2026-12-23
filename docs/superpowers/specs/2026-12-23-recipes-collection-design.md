# Recipes: a sub-collection type for in-context rules

- **Bead:** `tea-rags-mcp-hyp8y`
- **Date:** 2026-12-23
- **Status:** design approved section by section; awaiting review of this file

## Problem

An agent writing code in a project does not know the project's own rules for the
task in front of it: which helper is canonical for retries, what a new migration
must never do, which wrapper goes around an outbound HTTP call. Code search
returns examples of how things were done, good and bad alike. It does not return
the rule.

A recipe is the missing unit: a short document that says, for a situation
described in task words, which helper to use, the steps, what not to do, and how
to check the result. The agent states what it is about to do, and the tool
answers with the recipe or says plainly that the project has none.

Three properties of the existing search make it the wrong carrier as it is:

1. Semantic search always returns something. A rule delivered for the wrong
   situation is worse than no rule.
2. Recipes mixed into general search would compete with code and documentation
   for the same result slots.
3. A rule delivered in fragments is not a rule. Chunked markdown returns
   sections.

## Scope

In this spec:

- a collection content type `recipes` that general search never reads;
- the recipe file format and its validation;
- one vector per recipe, a dedicated chunker, a default embedding model with a
  manual override;
- the `find_recipe` tool with a calibrated no-match threshold;
- two deterministic delivery channels: a tag line on `find_symbol` read
  responses and a `recipeTriggers` section in `review_changes`;
- the `write-recipe` skill, one routing row, the behavioral eval cases.

Deferred to later specs, each named so that nothing here blocks it:

- pushing `what` lines by file location on read responses;
- an `always` flag for rules delivered unconditionally;
- a `source` link from a recipe to the document or commit it came from, and
  drift detection over it;
- mining candidate recipes from fix commits;
- usage statistics and promotion of candidates.

Decided against, with measurements in the bead:

- a cross-encoder reranker. On the fixture it did not beat a good embedding
  model (top-1 of 60: 41 and 35 for two rerankers against 37 for an embedding
  baseline) and costs 2.6–3.2 GB of resident memory;
- a CPU-only target. TeaRAGs requires a GPU for embeddings already;
- a closed tag vocabulary kept in a separate file. Tags are collected from the
  recipes themselves.

## Recipe file

One recipe is one markdown file under the `recipes/` directory. The frontmatter
is what gets indexed and what the agent sees first; the body is what the agent
reads when the recipe applies.

```markdown
---
when:
  - retry a request that timed out
  - call an external service that may be slow
what:
  Wrap outbound calls in withRetry from primitives/retry, never a hand-written
  loop
triggers:
  - "fetch("
  - "setTimeout("
check: withRetry(
tags: [retry, timeout, http]
strength: must
paths:
  - "src/core/adapters/**"
---

# Retrying outbound calls

...steps, the canonical helper, don'ts, how to verify...
```

| Field      | Required                 | Shape                                | Meaning                                                               |
| ---------- | ------------------------ | ------------------------------------ | --------------------------------------------------------------------- |
| `when`     | yes                      | 1–5 lines                            | The situation in the words of a task, not of the solution             |
| `what`     | yes                      | one line                             | The rule in one sentence                                              |
| `triggers` | no                       | list of literals, each ≥ 3 chars     | Code fragments whose appearance in a diff suggests the recipe applies |
| `check`    | no, only with `triggers` | one literal                          | Code fragment proving the recipe was followed                         |
| `tags`     | no                       | list                                 | Concepts the recipe belongs to                                        |
| `strength` | no                       | `must` or `should`, default `should` | How binding the rule is                                               |
| `paths`    | no                       | list of picomatch globs              | Area override, same convention as Claude Code rule files              |

Rules of the format:

- The whole file is at most 150 lines and 9000 characters. That is the limit
  under which `find_symbol` returns a file as full text, so a recipe is always
  read whole in one call.
- Unknown frontmatter keys are ignored, which leaves room for the deferred
  fields.
- Tags are normalized at read time to lower snake case (`Rate Limit`,
  `rate-limit` and `rateLimit` all become `rate_limit`). The set of tags of a
  collection is whatever its recipes carry.
- The area of a recipe is its `paths`, and nothing else. A recipe without
  `paths` applies to the whole project. Where the file lies never decides what
  it applies to.

### One directory

All recipes of a collection live in one directory, `recipes/` at the project
root by default, and not beside the code they describe.

An earlier draft of this design put a `recipes/` directory next to each module
and derived the area from that location. It was dropped for these reasons:

- it gave two ways to state one fact, the location and `paths`, with nothing to
  say which wins when they disagree;
- moving a directory silently changed the area of the recipes inside it, while a
  stale glob in `paths` is detectable;
- there was no single place to read the rules, so duplicates and contradictions
  showed up only through a tool;
- many rules cut across modules and belong to no directory;
- markdown scattered through the source tree is picked up by everything that
  walks it.

Inside `recipes/` the layout is free and may nest to any depth: by domain
(`recipes/ingest/pipeline/batching.md`), by type (`recipes/pitfall/…`), or by a
mix. The layout is for the people who maintain the recipes. It carries no
meaning for the tool: a subdirectory is not a tag, not a type and not an area.
The recipe's `relativePath` is returned with every answer, so a tidy layout
still reads as a hint.

A glob in `paths` that matches no file of the project is reported as a warning
by `tea-rags recipes validate` and by the index run. It does not reject the
recipe: the rule may be written before the code it governs.

### Invalid recipes

A recipe that breaks the format (missing `when` or `what`, more than five `when`
lines, `check` without `triggers`, a trigger shorter than three characters, an
unknown `strength`, a file over the size limit) raises `RecipeFormatError`
naming the field and the reason.

The error is a deterministic content verdict, so it goes to the skip store of
the recipe's own collection, not to the quarantine, and is not retried until the
file changes. The point previously indexed for that file is removed: a recipe
that no longer validates must not keep answering. The run continues with the
remaining files and the remaining collections. Both the index result and
`get_index_status` list, per collection, the rejected files with their reasons.

## Collection type and indexing

`CollectionContentType` gains `"recipes"`. A declaration looks like any other:

```yaml
collections:
  - name: recipes
    description: Project rules for code generation
    type: recipes
    include: ["recipes/**/*.md"]
```

`include` defaults to `recipes/**/*.md` for this type, anchored at the project
root. Codegraph is off for it. A project may declare several collections of type
`recipes`, each with its own `include`: one per team, or one per package of a
monorepo (`packages/billing/recipes/**/*.md`). Each is still one directory.

### Out of general search

`projectSearchTargets` in `api/internal/collection-resolver.ts` gets two
changes:

- the all-collections selector `"*"` skips children of type `recipes`, the way
  it already skips orphans;
- an explicit collection name still resolves, so a recipes collection stays
  reachable by name through every search tool.

A call without `collection` reads `main` only, as today. No change to
`pruneTargetsByType` or to `mergedResponse` in `federated-explore-ops.ts`.

### Preparatory split of the resolver

`collection-resolver.ts` is 912 lines with a fan-in of 19, 33 commits and a
bug-fix rate of 48, and holds three responsibilities: resolving one collection,
resolving search targets, resolving the working tree. Both changes of this spec
land in the second.

The first task of the plan moves the search-target block (`SearchTargetInput`
through `searchTargetOf`, about 350 lines and 16 functions) into its own module
by a verbatim move, with its tests moved and not rewritten. The same task
switches the `CollectionNotFoundError` import to the `explore` facade, which the
architecture report flags as a facade bypass. The report found no structural
violation in `federated-explore-ops.ts`, and this spec does not touch it.

### One chunk per recipe

`ChunkerConfig` carries the content type of the collection across the worker
boundary. In the one place where `TreeSitterChunker` hands markdown to
`MarkdownChunker`, a collection of type `recipes` gets `RecipeChunker` instead.

`RecipeChunker` parses the frontmatter, validates it, and emits exactly one
chunk per file:

- chunk content, which is also the embedded text: the `when` lines followed by
  `what`, one per line;
- payload key `recipe`: `when`, `what`, `triggers`, `check`, `tags`
  (normalized), `strength`, `paths` (the declared globs, or `**`).

The body is not embedded and not stored in the payload. It is read from the file
by path.

Measured on a fixture of 40 recipes and 120 intents (100 with a matching recipe,
20 with none), one vector per recipe against one vector per `when` line:

| Layout                             | top-1 of 100 | no-match AUC | kept at zero false accepts |
| ---------------------------------- | ------------ | ------------ | -------------------------- |
| `when` + `what` joined, one vector | 71           | 0.959        | 78                         |
| one vector per `when` line         | 72           | 0.913        | 57                         |
| `what` alone                       | 37           | —            | —                          |

The joined layout loses one top-1 hit and separates no-match intents much
better, which is the property the threshold depends on.

## Embedding model

The default for type `recipes` is `ibm-granite/granite-embedding-english-r2`:
768 dimensions, an 8192-token window, CLS pooling, no query or document
prefixes. On the same fixture it scored 72 (per-line) and 71 (joined) top-1,
level with Qwen3-Embedding-0.6B and ahead of the multilingual granite model the
docs collections use (63) and of bge-m3 (51). Its ONNX fp16 build is 303 MB,
cold start 0.4 s, 13 ms per intent on the GPU.

**Known limitation:** the default model is English-only. Recipes are written in
English. A project that needs another language overrides the model.

### Catalog

`model-catalog.ts` gets an entry for the model with a pinned GGUF (Q8, about 160
MB) and two new optional fields on `EmbeddingModelCatalogEntry`: `pooling` and
`onnx` (the ONNX repository and file). `collectionTypeEmbeddingModel("recipes")`
returns this entry.

### Runtime choice

The runtime is decided once, when the collection is declared, and written into
the declaration's `env` block:

- project provider is `llama-server`: `EMBEDDING_MODEL` is set to the granite
  English model and the managed dispatcher serves it. This is the base path;
- any other provider (Ollama, OpenAI, Voyage, Cohere): `EMBEDDING_PROVIDER=onnx`
  with the ONNX build of the same model. This is the fallback, so that a recipes
  collection does not depend on what the project's provider happens to host.

Values a user wrote by hand are never overwritten.

### Manual settings

The existing `env` block of a collection declaration, with
`collections.local.yml` overriding it, is the manual configuration surface.
Three keys are new:

| Key                         | Meaning                                            |
| --------------------------- | -------------------------------------------------- |
| `EMBEDDING_POOLING`         | `mean` or `cls`                                    |
| `EMBEDDING_QUERY_PREFIX`    | text prepended to an intent before embedding       |
| `EMBEDDING_DOCUMENT_PREFIX` | text prepended to a recipe's text before embedding |

A model from the catalog needs none of them. They exist for a model the catalog
does not know.

### ONNX worker changes

`onnx/worker.ts` hard-codes `pooling: "mean"` in three places. It reads pooling
from the catalog entry instead, then from `EMBEDDING_POOLING`, and keeps `mean`
for a model with neither.

The ONNX daemon serves one model and rejects a second with a model-mismatch
error. A project whose main collection already uses ONNX needs a second daemon
instance for the recipes model; the daemon is keyed by model identity.

### Verification owed before the default ships

The measurements above come from the ONNX arm. The GGUF build under llama-server
has not been measured. The plan includes a script that embeds the fixture
through both runtimes and compares vectors and scores; it is run by the owner,
and the llama-server path becomes the default only when the two agree.

## `find_recipe`

A dedicated tool, not a mode of `semantic_search`: its response shape, its
thresholds and its merge differ from general search in every part.

### Request

| Param             | Meaning                                                                                         |
| ----------------- | ----------------------------------------------------------------------------------------------- |
| `intent`          | What the agent is about to do, in task words. Required unless `tag` is given                    |
| `relativePath`    | The file or directory the agent is about to change                                              |
| `tag`             | List recipes carrying this tag, no embedding involved                                           |
| `limit`           | Default 3                                                                                       |
| `collection`      | A recipes collection name or a list. Default: every collection of type `recipes` in the project |
| `project`, `path` | Addressing, as in every other tool                                                              |

### Response

```json
{
  "match": "confident",
  "recipes": [
    {
      "relativePath": "src/core/adapters/recipes/retry.md",
      "collection": "recipes",
      "what": "Wrap outbound calls in withRetry from primitives/retry, never a hand-written loop",
      "strength": "must",
      "tags": ["retry", "timeout", "http"],
      "paths": ["src/core/adapters/**"],
      "body": "# Retrying outbound calls\n..."
    }
  ]
}
```

- `match` is `confident`, `possible` or `none`.
- A single confident recipe carries its `body`, so the common case costs one
  call. Several confident recipes, or any `possible` ones, come without bodies;
  the agent reads the one it picks with `find_symbol(relativePath:)`.
- When the answer is not confident, the response also carries `tags`: the tags
  available in the searched collections for the given `relativePath`, so the
  agent can see what concepts exist and retry with `tag`.
- `match: none` carries a `reason`: `noRecipeCollections`, `belowThreshold` or
  `outOfArea`.

### Area filter

When `relativePath` is given, a recipe is a candidate only if its `paths` cover
that path. `paths` is a filter, not a ranking boost: a rule for the adapters
does not apply to a file in the CLI however similar the wording. Between two
candidates in the same zone, the one with the narrower area ranks first.

### Thresholds

Two per-collection thresholds split the similarity scale into three zones:

```text
 similarity
 1.0 ┬───────────────────────────────
     │  confident   — the recipe is delivered
  T2 ┼───────────────────────────────
     │  possible    — offered with its `what` line, agent decides
  T1 ┼───────────────────────────────
     │  none        — not returned
 0.0 ┴───────────────────────────────
```

The thresholds come from the collection itself, with no labelled data. At index
time every `when` line is embedded as a query and scored against every other
recipe of the collection. Those scores are the null distribution: what a
well-formed intent scores against a recipe that is not its own. `T1` and `T2`
are upper quantiles of it, corrected for the number of recipes an intent is
compared with.

The quantiles are tuned on the fixture as the first measurement task of the
plan, against two targets taken from the measurements above with a margin for
noise: at least 68 of 100 matched intents answered at top-1, and no confident
answer for any of the 20 no-match intents.

The thresholds are stored in the collection's stats cache and recomputed on
every index run of the collection and on a model change. A collection with fewer
than 8 recipes has no usable null distribution: it answers `possible` at best
and marks the response `calibrated: false`.

**Amendment, 2026-12-23** (`tea-rags-mcp-hyp8y.2`). `T2` alone no longer decides
`confident`. Measured over 120 recipes on blind set C: 240 matched intents and
40 unrelated ones, written after the rule, its constants and the recipes were
frozen, and run once.

| Set C, confident answers                   | Right | Wrong | On unrelated intents |
| ------------------------------------------ | ----- | ----- | -------------------- |
| rule above, no path (computed)             | 56    | 22    | 0                    |
| rule below, no path (live)                 | 57    | 5     | 0                    |
| rule above, with `relativePath` (computed) | 56    | 12    | 0                    |
| rule below, with `relativePath` (live)     | 57    | 3     | 0                    |

The constants were chosen after sets A and B had both been scored, so B (58 and
21 before, 66 and 6 after, no path) is not held-out evidence.

- The score is the mean of the intent's cosine with the document vector and its
  largest cosine with one of the recipe's own `when` lines, embedded as queries.
  The null distribution uses the same score.
- `T1` keeps the family-wise rate 0.99, `T2` takes 0.50.
- `margin` is the 0.80 quantile, over all `when` lines, of the gap between a
  line's best and second best score. A recipe is `confident` when it reaches
  `T2` and leads every other recipe of its collection by `margin`, counted
  before the area and `tag` filters. A collection has at most one confident
  recipe.
- The vectors of the `when` lines are stored beside the thresholds in the stats
  cache. Stats without them or without `margin` read as uncalibrated, and a
  recipe without stored lines is `possible` at best.

**Amendment 2, 2026-12-23.** A request with `intent` and `relativePath` is
answered with a list, not by the thresholds: the 10 best recipes of the area,
one `what` line each, best first. The agent keeps one or none. The thresholds
keep deciding `match` and the order across collections, and still gate a request
without a path.

Measured on blind set D (240 matched intents and 60 unrelated ones, each with a
file), criterion written down before the set existed:

| Set D, with a file                    | Right recipe       | Unrelated tasks given a rule |
| ------------------------------------- | ------------------ | ---------------------------- |
| thresholds, three lines offered       | 198 of 240 offered | 5 of 60                      |
| softer lower threshold (rate 0.9999)  | 207 of 240 offered | 12 of 60                     |
| list of 10, a model keeps at most one | 237 of 240 kept    | 0 of 60                      |

The judges were four fresh Sonnet sessions that only chose rules. How carefully
an agent in the middle of a task reads the list is a separate measurement.

### Several collections

By default the intent goes to every recipes collection of the project. It is
embedded once per model identity key, as federated search already does.

Scores from different collections are not comparable, so they are never merged
directly. Each collection classifies its own candidates with its own thresholds;
the merged list is ordered by zone first, then by the candidate's position
between its collection's thresholds. `find_recipe` reuses target resolution only
and has its own merge.

`collection` narrows the search when the agent knows where to look.

## Delivery without a query

An agent cannot ask about a concept it does not know exists. Two channels
deliver recipes with no intent query.

### Tag line on read responses

When `find_symbol` reads a file or a symbol, the response envelope gains one
field per response:

```json
"recipes": { "tags": ["retry", "timeout", "migration"], "tool": "find_recipe" }
```

- The tags are those of the recipes whose area covers the files read, plus the
  project-wide ones, deduplicated, at most 12, most frequent first.
- They come from an area-to-tags map written into the collection's stats cache
  at index time. The read path makes no Qdrant query and no embedding call for
  it.
- The server is stateless, so there is no per-session throttle: the line is
  short and rides on every read. A project without a recipes collection gets no
  field.
- `semantic_search` and `hybrid_search` do not carry it. A search is not yet the
  moment before generation; a read is.

### `recipeTriggers` in `review_changes`

A new section, in the default set only for a project that has a recipes
collection. For each changed file it takes the recipes whose area covers the
file and that declare `triggers`, and reports a row when a trigger literal
occurs in the added lines of the diff:

| `kind`         | Condition                                                                        |
| -------------- | -------------------------------------------------------------------------------- |
| `unchecked`    | the recipe has `check`, and its literal is absent from the file after the change |
| `unverifiable` | the recipe has no `check`                                                        |

A trigger whose `check` literal is present produces no row.

Row shape: `{ relativePath, line, trigger, kind, recipe, what, strength }`,
`must` before `should`. The section reads recipe payloads by scroll and needs no
embedding.

## Agent-facing surface

### `write-recipe` skill

`plugins/tea-rags/skills/write-recipe/`. It writes one recipe per pass, new or
revised:

1. Find the canonical helper and a proven example through tea-rags.
2. Draft the frontmatter, reusing tags that the collection already carries.
3. Validate the file with the indexer's own validator through
   `tea-rags recipes validate <path>`, which prints the field and the reason.
4. Check for overlap: run `find_recipe` on each `when` line. A confident hit on
   another recipe means that recipe is revised instead of a second one being
   added.
5. Place the file under `recipes/` and run an incremental index.
6. If the project has no collection of type `recipes`, declare one through the
   `tea-rags:collections` skill.

### Routing

One row in `plugins/tea-rags/rules/core.md`: before writing code for a task the
project may have rules for, call `find_recipe(intent, relativePath)`; on
`match: none` write as usual and do not search again. The
`data-driven-generation` skill makes the same call as one step before it picks a
template.

Edits go to `plugins/**` only; generated packages are not edited by hand.

### Configuration

`.tea-rags/collections.yml` accepts `type: recipes`. The `tea-rags:collections`
skill offers the type when it finds a `recipes/` directory. A new CLI command
`tea-rags recipes validate <path>` validates one file or a directory.

### Behavioral eval cases

Per the eval gate in `AGENTS.md`, new cases under
`.claude-plugin/.benchmarks/recipes/`:

- given a task about retrying on timeout, the agent calls `find_recipe` before
  generating and applies the body;
- on `match: none` it does not loop on repeated searches;
- on a task no recipe covers, it calls `find_recipe` at most once;
- `write-recipe` runs validation and the overlap check before it writes the
  file.

They run through the shipped plugin path. A case that fails or was not run stays
open.

## Error handling

| Situation                                    | Behaviour                                                                                            |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Invalid recipe                               | `RecipeFormatError`, deterministic skip in its own collection, previous point removed, run continues |
| No recipes collection                        | `find_recipe` answers `match: none`, `reason: noRecipeCollections`; not an error                     |
| Fewer than 8 recipes                         | `possible` at best, `calibrated: false`                                                              |
| Embedding provider unavailable               | the typed error general search raises; a `tag` request still works                                   |
| Recipes collection declared, not indexed yet | the not-indexed error the other tools raise, naming the collection                                   |

## Testing

Unit:

- frontmatter validation, one case per rule and a near-miss per rule;
- tag normalization;
- area derivation from the file location, and the `paths` override;
- `RecipeChunker`: one chunk per file, content and payload;
- threshold computation from a null distribution, and the fewer-than-8 case;
- zone merge across collections with different thresholds;
- `"*"` skips recipes collections, an explicit name still resolves;
- the tag line on `find_symbol`, present and absent;
- `recipeTriggers`: `unchecked`, `unverifiable`, and the satisfied case.

Regression measurement: the fixture of 40 recipes and 120 intents moves from the
benchmark branch into `tests/`, with precomputed vectors so the suite needs no
embedding runtime, and pins the two threshold targets.

Live validation, run on the owner's word:

- the GGUF-against-ONNX comparison script on the fixture;
- declaring and indexing a recipes collection on the tea-rags self-index, then
  `find_recipe` through `tea-rags call`;
- the existing collections of the self-index queried with `"*"` before and
  after, to confirm recipes never appear in general search.

## Affected areas

| Area                                                      | Change                                                                                     |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `contracts/types/project-config.ts`                       | `"recipes"` in `CollectionContentType`                                                     |
| `api/internal/collection-resolver.ts`                     | search-target block moved out; `"*"` skips recipes                                         |
| `domains/ingest/pipeline/chunker/`                        | `RecipeChunker`, selected by collection type                                               |
| `types.ts` (`ChunkerConfig`)                              | carries the collection content type                                                        |
| `domains/ingest/` skip store                              | `RecipeFormatError` recorded per collection, surfaced in results and status                |
| `adapters/embeddings/model-catalog.ts`, `model-choice.ts` | catalog entry, `pooling` and `onnx` fields, default for the type                           |
| `adapters/embeddings/onnx/`                               | pooling from catalog or env; a daemon per model                                            |
| `domains/explore/`                                        | recipe search, threshold computation, zone merge                                           |
| stats cache                                               | thresholds and the area-to-tags map per recipes collection                                 |
| `api/` and `mcp/`                                         | `find_recipe` tool; `recipes` field on `find_symbol`; `recipeTriggers` in `review_changes` |
| `cli/`                                                    | `recipes validate`                                                                         |
| `plugins/tea-rags/`                                       | `write-recipe` skill, routing row, `data-driven-generation` step, `collections` skill      |
| `.claude-plugin/.benchmarks/recipes/`                     | eval cases                                                                                 |
| `website/docs`                                            | the type, the file format, the tool, the known limitation                                  |

## Open measurements

These are numbers the plan produces, not design questions:

- the quantiles behind `T1` and `T2`;
- agreement of the GGUF and ONNX builds of the default model;
- behaviour of the thresholds on a collection of real, hand-written recipes,
  since the fixture is synthetic and agent-written.

**Amendment 3, 2026-12-24.** Recipes get their own plugin, `tea-rags-recipes`,
for all five harnesses: `write-recipe` moves there, `harvest-recipes` finds
rules worth recording, `audit-recipes` finds stale ones, and the hook
`recipe-gate.mjs` denies an agent's first edit in a folder until it has called
`find_recipe` for it. The deny comes once per folder and agent; the repeated
edit passes. The hook asks for the call instead of searching itself, because the
user's prompt is often not English and often says only "continue". A project
turns the behaviour on by installing the plugin and declaring a recipes
collection. `find_symbol` answers a recipe file with its full text; until this
date it answered with the table of contents, so a listed rule without a body
could not be read.

**Amendment 4, 2026-12-24.** Recipes get an optional `mode`: `create`, `edit` or
`all`, default `all`. The unit is the file, so the mode is known without
judgement: a file the change adds is `create`, any other changed file is `edit`,
a renamed one included.

- The payload carries `mode` only for `create` and `edit`. A point without it
  reads as `all`, so collections indexed earlier stay valid. The mode is not
  part of the embedded text.
- `find_recipe` takes `mode`. Without it the kind is read off `relativePath` in
  the addressed tree: present = `edit`, missing = `create`, a directory = no
  filter. Recipes for the other kind are withheld after scoring, like those
  outside the area: they still count as rivals for the lead a confident recipe
  needs. At an equal position and area, a recipe that names its mode comes
  before one for either kind.
- `appliedMode` in the answer names the kind, and only when a recipe of the area
  was withheld. `reason: otherMode` separates an area whose recipes are all for
  the other kind from an area without recipes.
- `recipeTriggers` skips a recipe whose mode does not fit the file.
- The hook puts the mode of the edit into the call it asks for. An answer
  without `appliedMode` covers both kinds, so a project that never uses `mode`
  sees no extra denial. An answer with it covers one kind, and the other can be
  denied once more in that folder. A file the agent created stays `create`.
- The tag line on read responses ignores the mode: a read does not know what
  change will follow.

**Amendment 5, 2026-12-24.** A second hook of the plugin, `recipe-check.mjs`,
runs when an agent ends its turn. It has no verdict of its own: it calls
`review_changes` for the section `recipeTriggers` over the uncommitted change
and sends the agent back once for `unchecked` rows on files the agent edited. An
earlier idea, to look for the `check` of every recipe the agent had been listed,
was dropped: a list holds up to ten recipes, the agent picks one, and the other
nine would raise false reminders. Replayed over the last 800 commits, the pairs
in use then fired in 20, about half of them real breaches.

**Amendment 6, 2026-12-24.** The field `strength` (`must`, `should`) is removed;
the sections above still show it. 111 of the 118 recipes said `must`, so it told
an agent nothing. It never changed what `find_recipe` returns, only the order of
`recipeTriggers` rows. The owner had meant something else by `must`: a rule that
is always listed for its path, whatever the task. That was not built either. A
source file is covered by 23 rules at the median, and the right rule already
stands among the ten listed in 476 of 480 blind tasks. A chosen rule is binding;
an agent that departs from it says why. A `strength` key left in a file is
ignored like any other unknown key.

**Amendment 7, 2026-12-24.** A lookup is made per folder, when work on that
folder starts, and `intent` names the change in that folder instead of the whole
task. In 160 tasks put together from three unrelated blind ones, the right rule
was among the ten listed for 99.2% of the steps asked this way, for 91.3% asked
with the text of the whole task, and for 40.6% when one lookup served all three.
The first-edit hook follows: a lookup covers the files of its folder and no
longer the folders below it. Agents already worked this way: in ten such tasks
on Claude the old text and the new one led to the right rule equally often (29
and 28 of 30). The text now says what they do.

**Amendment 8, 2026-12-24.** A lookup that found no sure rule used to leave no
trace, although it may show where a rule is missing. The server now keeps such
lookups on the machine, and `harvest-recipes` reads them as one more source.

- Kept: a lookup with an `intent` answered `none` or `possible` in a project
  that has an indexed recipes collection. Not kept: `confident`, a `tag` request
  without an intent, `noRecipeCollections` and errors.
- `possible` is kept although the agent may have taken a rule from the list. The
  server cannot know. The skill decides by comparing the entry with the current
  rules.
- An entry holds the intent, `relativePath`, the kind of change, `match`, the
  date and, for `possible`, the first recipe listed. No code, no user or host
  data. A path outside the tree is left out, because it would name a place on
  the machine.
- One JSONL file per project collection, `<collection>.recipe-misses.jsonl`,
  lies beside the snapshots. The same intent for the same path replaces the
  older entry, and the newest 500 stay. The file is replaced by a rename, so two
  servers writing at once may lose an entry but cannot tear the file. No lock is
  taken: a lost hint costs less than a lookup that waits.
- Broken lines are skipped. A failed read or write never fails a lookup.
- The file is a footprint artifact with the logical name. `clear_index` and
  `projects unregister --purge` remove it. A worktree clone does not copy it,
  and lookups made in a linked worktree go to the project it was cloned from: a
  worktree is short-lived, its missing rules are the project's.
- Reading: `tea-rags recipes misses`, with `--project` or `--path`, `--limit`
  and `--json`. There is no MCP tool, because an agent needs the list only while
  harvesting, and no environment variable.
- The skill makes a candidate only when a situation comes back and the code
  shows one right way. An entry is a question, not evidence. Overlap checks of
  `harvest-recipes` and `write-recipe` name no `relativePath` and land in the
  same list, so an entry without a path counts only beside one that has it.

**Amendment 9, 2026-12-24.** A trigger may be a pattern: a list item that is a
mapping with the single key `regex`. A plain string stays a fixed string, and
`check` is never a pattern.

- The payload keeps the entry as the file has it, `{ regex }` beside strings.
  Recipes indexed before hold strings only and read as before, so no collection
  needs a new index. A recipe that switches to a pattern is an edited file and
  comes in with the next incremental run.
- A pattern is tested per added line, case-sensitive, without flags. A row shows
  it as `regex: <source>`, the way the recipe writes it. `/source/` was not used
  because it reads like a path.
- JavaScript backtracks, so the parser accepts only patterns whose cost it can
  bound: 200 characters, 3 literal characters in every match, no lookaround and
  no backreference, no quantifier or alternative inside a quantified group, 2
  unbounded repeats, 4 ways through alternatives, optional parts and counted
  repeats. The matcher tests the first 200 characters of a line. The slowest
  accepted pattern found took 0.4 s on a line built against it the first time
  and under 0.1 s after V8 had compiled it.
- An unescaped `$` is refused. The end of a cut line is not its real end, and in
  code the character is nearly always the one of `${name}`, which must be
  escaped.
- Replayed over the whole history, 4 recipes gained 9 true rows and no false one
  (`.claude-plugin/.benchmarks/recipes/2026-12-24-regex-triggers`). For the
  triggers that raised the question, `process.kill(pid, 0)` among them, a
  pattern found nothing the string had not, so they stay strings.
