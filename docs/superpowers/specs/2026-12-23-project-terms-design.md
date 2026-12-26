# Project terms: owner-declared vocabulary for recipes and naming

- **Bead:** `tea-rags-mcp-in1yu` (related: `tea-rags-mcp-hyp8y`,
  `tea-rags-mcp-89k7k.42.4`)
- **Date:** 2026-12-23
- **Status:** approved 2026-12-27, amended the same day

## Amendment, 2026-12-27

This section overrides the text below where they differ.

**`find_recipe` is not wired. Its gate failed.** Measured on the 175 distinct
intents agents had really sent in this project, with the production scoring and
the collection's own model (vectors match the stored ones, median cosine
0.9999):

| Measure                           | Without expansion | With expansion |
| --------------------------------- | ----------------- | -------------- |
| intents holding a declared phrase | 37 (21%)          | 37             |
| `confident` answers               | 8                 | 0              |
| first recipe changed, of the 37   | —                 | 7              |

- Phrases shared by many `when` lines pull unrelated recipes together, so the
  thresholds rise and nothing reaches `confident`.
- Changed first places got worse where the right recipe is plain:
  `return-distinct-results` gave way to `count-chunks`.
- The jargon the feature was meant for did not occur. Hits were `chunk`,
  `recipe` and `codegraph`; no intent held a compound term such as "derived
  signal".
- Every intent named a file, and since 2026-12-24 such a lookup lists the rules
  of the area whatever their score.

The labelled run over four models is therefore not made. The sections
"`find_recipe`", "Calibration" and "Recipes" (gate) stay as a record of what was
tried. `RecipeOps` and `RecipeStatsBuilder` do not change.

**Role words belong in the table.** A role such as resolver, mapper, provider or
store qualifies when the project uses it for one particular job. Its `means`
says what tells it from its neighbours, taken from the code that carries the
word. This replaces the rule that a word known to every model does not qualify.
Library concepts the project gives no meaning of its own stay out.

**Terms are not indexed.** They are read from the file on each request. Phrases
match without vectors. A system collection would add an index run, a model and
staleness to a list of some sixty lines, and an edit would stop applying at
once.

**Review of names.** The `naming` section of `review_changes` reports the
declared term for a type name that holds an `avoid` phrase. It reads the
`terms.yml` of the tree under review. Diff mode has its own test.

**Matching a concept by meaning is not wired either. Its gate failed.** Corpus:
126 doc comments of the project's own types, first sentence, role word absent
from the text; the last word of the type name is the right term. 176 more
comments belong to roles the table does not declare. 48 business and technical
entries:

| Model        | Right term first | Right in top-3 | Right in top-3 above the floor |
| ------------ | ---------------- | -------------- | ------------------------------ |
| granite-en   | 21 of 126        | 36 of 126      | 1 of 126                       |
| Muninn-small | 14 of 126        | 35 of 126      | 1 of 126                       |

The rows embed `term: means`; `means` alone does no better on top-3. No vectors
are computed for terms at all.

**The reader judges the meaning.** The server matches phrases and hands over
`means`; the LLM, which has the code in front of it, decides whether the name
fits. `get_naming_lexicon` therefore answers:

- `concept.declared`: entries whose `term`, alias or `avoid` phrase occurs in
  the concept text, three at most, `misc` left out. When none does and the
  project has a table, a notice names `.tea-rags/terms.yml` as the place to
  look;
- `declaredTerms` on the answer: `{ term, means }` once for each business or
  technical entry whose `term` occurs in a type draft's name. A word covered by
  a longer term is not listed separately;
- `alternatives` with `source: "declared"` for an `avoid` phrase, as below.

The `naming` section of `review_changes` carries the same `declaredTerms` for
the type names the diff declares. A reviewer compares each new type with the
meaning of its role: a `FooMapper` that keeps state on disk is a store.

**One infrastructure for terms and collections.** Terms get no reader, resolver
or model setting of their own:

| Concern                      | Single owner                                 | Collections use it for          | Terms use it for       |
| ---------------------------- | -------------------------------------------- | ------------------------------- | ---------------------- |
| files under `.tea-rags/`     | `ProjectConfigDir`, `ProjectConfigError`     | `readCollections()`             | `readTerms()`          |
| handing a declaration to ops | the bootstrap declarations module            | declarations by tree root       | terms by tree root     |
| choice of the text model     | `collectionTypeEmbeddingModel`               | default model of type `recipes` | nothing yet, see below |
| embedding in that model      | `CollectionEmbeddingsResolver#forCollection` | indexing and `find_recipe`      | nothing yet, see below |

Ops receive terms as an injected lookup by tree root, the way `RecipeOps`
receives `declarationsOf`. They never construct `ProjectConfigDir`.

The last two rows are a constraint, not code to write now, because terms compute
no vectors. Should search by meaning return, it embeds with the model of the
recipes collections through these two owners, never through
`NamingLexiconEmbeddings`, which is bound to the code model of the main index.

**Setup.** The `install` skill of `tea-rags-setup` drafts `terms.yml` after the
first index run when the project has none: domain words from the project's own
docs, role words from its type names. It never overwrites an existing file, runs
`tea-rags terms validate` and tells the owner to review the draft.

## Problem

A project uses words whose meaning cannot be guessed from the words themselves:
"derived signal", "overlay mask", "DDG". Two tools run into this from opposite
sides.

`find_recipe` receives an intent written by whatever LLM drives the agent. One
model writes "add a derived signal", another "add a ranking metric". Recipes
describe situations in plain words, and a general embedding model has no reason
to know what this project means by its own jargon.

`get_naming_lexicon` answers `concept` with words mined from the names of code
found by meaning. That shows how the project names things today, not how its
owner wants them named: a rejected but frequent word comes back like any other.

Both need the same data, a list of the project's terms with their meanings.
`find_recipe` reads it from term to meaning, naming from meaning to term.

## Scope

In scope:

- the file `.tea-rags/terms.yml`, its validator and `tea-rags terms validate`;
- intent expansion in `find_recipe`, with matching calibration;
- declared terms in the `concept` answer of `get_naming_lexicon`;
- rejected words (`avoid`) as alternatives on type-name drafts;
- a measurement gate for each consumer.

Out of scope:

- a table per LLM. `find_recipe` does not know which model calls it, and a
  phrasing one model stumbles on helps the others too;
- rewriting recipes for a model or for the table;
- expansion of `semantic_search` and `hybrid_search` queries;
- proposing terms or aliases automatically;
- treating a declared word as known vocabulary in the `NEW_TERM` verdict;
- value drafts (`param`, `local`, `field`, `return`), which carry no
  alternatives today.

## File

`.tea-rags/terms.yml`, committed, next to `collections.yml`. There is no
`terms.local.yml`: a vocabulary that differs per machine is not a vocabulary.

```yaml
business:
  - term: vendor envelope
    means: package of documents sent to a vendor for signing
    aliases: [signing package]
technical:
  - term: signals
    means: raw values stored in the payload of a chunk
    aliases: [chunk metrics]
    avoid: [metadata]
    paths: ["src/core/domains/trajectory/**"]
  - term: overlay mask
    means: list of raw values shown next to a search result
misc:
  - term: DDG
    means: data-driven generation, the code writing skill
```

| Field     | Required | Shape                            | Meaning                                                       |
| --------- | -------- | -------------------------------- | ------------------------------------------------------------- |
| `term`    | yes      | 1–4 words                        | The word the project uses                                     |
| `means`   | yes      | one line, at most 160 characters | What it denotes, in plain words, without other declared terms |
| `aliases` | no       | list of phrases, 1–4 words each  | Other ways people and models say it; fine in speech           |
| `avoid`   | no       | list of phrases, 1–4 words each  | Names the owner rejected for this meaning                     |
| `paths`   | no       | list of picomatch globs          | Where `avoid` applies; absent means the whole project         |

`aliases` and `avoid` are separate because they lead to different answers. An
alias in an intent is understood and never criticised. An `avoid` word in a new
type name brings up the declared term.

`paths` exists because a rejected word can be right elsewhere: `metadata` is
rejected for git signals, while `FileMetadata` in `ingest/sync` is a correct
name for hash and mtime.

### Categories

The section decides what naming does with a term. `find_recipe` treats all three
alike.

| Section     | Holds                                                 | `find_recipe`   | Naming                                          |
| ----------- | ----------------------------------------------------- | --------------- | ----------------------------------------------- |
| `business`  | things of the domain the product serves               | appends `means` | offered as the subject: `VendorEnvelope`Builder |
| `technical` | roles, mechanisms and data shapes of the codebase     | appends `means` | offered as the role or object: GitFile`Signals` |
| `misc`      | abbreviations, product and tool names, internal slang | appends `means` | never offered                                   |

A term belongs in the file only when the project means something specific by it.
"Retry" and "semaphore" do not qualify, since every model knows them. The first
version is seeded by hand from the Terminology section of `.claude/CLAUDE.md`.

### Validation

`tea-rags terms validate` prints the field and the reason, by the same function
the readers use. A file is refused when:

- a required field is missing, or a length or word limit is exceeded;
- one phrase is a `term` or an alias of two entries, or both an alias and an
  `avoid` of one entry;
- an `avoid` phrase equals the `term` of any entry;
- `avoid` appears in `misc`, or `paths` appears without `avoid`.

Unknown keys are ignored. An invalid file counts as no file at run time: reads
and index runs go on without terms, and the reason reaches the caller as a
notice in naming and as a log line in the index run.

## Matching

One pure function finds declared phrases in a text. Both consumers use it.

- Text and phrases are split into words on spaces, punctuation, snake, kebab and
  camel boundaries, then lowercased. The last word matches in singular or
  plural.
- A phrase matches as a run of whole words. The longest match wins and matches
  do not overlap.
- No fuzzy matching and no embeddings at this step, so an answer can always be
  explained by the line of the file that produced it.

## `find_recipe`

`RecipeOps#findRecipe` expands the intent before embedding it. The original text
stays first, and each matched entry is appended once:

```text
show chunk metrics in the search answer
→ show chunk metrics in the search answer. signals: raw values stored in the payload of a chunk
```

At most three entries are appended, in order of appearance. An intent with no
match is embedded exactly as today.

The response gains `terms`, the list of entries that were appended, absent when
there were none. It makes a surprising answer traceable. The request does not
change.

### Calibration

The thresholds and the margin come from `when` lines embedded as queries, and
those line vectors also take part in the score (`recipeScore`). Queries are now
expanded, so the lines must be too, otherwise the thresholds describe a
different kind of query than the one they judge.

- `RecipeStatsBuilder` expands every `when` line before embedding it.
- The entries it used join the inputs of `digestOf`, so an edited table leads to
  a new calibration on the next index run.
- `RecipeCollectionStats` stores those entries, and `find_recipe` expands
  intents with the stored entries, not with the file. Expansion and thresholds
  therefore always come from the same table, in a linked worktree as well.

An edit of `terms.yml` reaches `find_recipe` with the next index run of the
recipes collection, the same as an edit of a recipe. Only the `when` lines are
embedded again. Recipe vectors in Qdrant are not touched, so no reindex is
needed.

Stats written before this change hold no entries, which reads as an empty table.

## `get_naming_lexicon`

Naming reads the file of the tree the request addresses, on every call. It needs
no index run.

### `concept`

The `concept` answer gains `declared` before the mined `terms`:

```ts
concept?: {
  declared?: { term: string; category: "business" | "technical"; means: string }[];
  terms: ConceptTerm[];
}
```

The lists stay separate because their scores are not comparable. A declared term
is returned, three at most, in this order:

1. its `term`, an alias or an `avoid` phrase occurs in the concept text;
2. its `means` is close enough to the concept by embedding similarity.

The second step uses the embeddings `NamingLexiconOps` already has. Its floor
comes from the table: each `means` scored against every other one gives the
similarity of unrelated meanings, and `correctedSimilarityFloor` takes the
quantile corrected for the number of entries. Under 8 entries that distribution
is too thin, and only the first step runs. Vectors of `means` are kept in memory
under a digest of the entries and the embedding identity.

When embeddings fail, the first step still answers and a notice says the second
was skipped.

### Names

A type draft containing an `avoid` phrase, at a path the entry's `paths` cover,
gets the declared term in `alternatives`, with `replaces` set to the rejected
word and a new optional field `source: "declared"`. This applies to `CONFORMS`
and `NEW_TERM`, the verdicts that carry alternatives. The verdict itself does
not change.

It stays an alternative, not a `MISFIT`, because the match is lexical and cannot
tell whether the draft means the same thing. `review_changes` judges its names
through the same code and reports the alternative without extra work.

## Measurement gates

The two consumers are measured and shipped independently. A consumer that fails
its gate is not wired. The targets below are fixed before the first run.

The table for both runs is seeded from the Terminology section and committed
before any intent is generated. Aliases learned from the misses of one half of
the intents are scored on the other half only.

### Recipes

Corpus: the project's own 120 recipes. Two groups of 60 tasks each, labelled
with the right recipe: tasks that touch project jargon, and tasks that do not. A
further 20 tasks have no recipe. Opus, Sonnet, Qwen 4 and a GPT model each turn
every task into an `intent`, given only the tool description. That is one call
per task, without an agent session.

Each intent is scored with and without expansion, thresholds recomputed for each
arm. Per model:

| Measure                                         | Gate                                             |
| ----------------------------------------------- | ------------------------------------------------ |
| right recipe in top-3, jargon tasks             | at least 5 more fixed than broken, over 60 tasks |
| right recipe in top-3, other tasks              | no more than 1 net loss                          |
| wrong `confident`, including the 20 empty tasks | not higher than without expansion                |

The gate must hold for the sum over models with no single model losing on the
first row. The run also reports how many intents contain any declared phrase. If
that share is near zero, the table has nothing to do and the result is "do not
ship", whatever the other rows say.

The same run answers a question open since the recipes design: whether `top-3`
and the thresholds hold for intents written by models other than Sonnet.

### Naming

| Corpus                                                 | Measure                             | Gate                |
| ------------------------------------------------------ | ----------------------------------- | ------------------- |
| 40 never-renamed types of `scripts/naming-rename-eval` | flagged by a declared alternative   | 0 new flags         |
| 17 real renames of the same script                     | old name brings up the declared new | reported, not gated |
| 20 concept texts that have a declared term             | right term among `declared`         | at least 15         |
| 20 concept texts that have none                        | anything in `declared`              | at most 2           |

The renames are not a gate because the Terminology section was written by the
person who did the renames: its "NOT GitFileMetadata" lines are the answers. An
earlier measurement (`tea-rags-mcp-tun7x`) also limits what to expect. The
lexicon caught 0 of 17 renames, and only one replaced word, `search → explore`,
occurred more than once. A table can stop a rejected word from coming back. It
does not predict the next bad name.

## What this does not fix

- An LLM that never calls `find_recipe`, or picks the wrong one of several
  `possible` answers.
- Misses without jargon. On the 40-recipe fixture all 29 top-1 misses under the
  first scoring were of this kind, for example "At exactly noon Postgres CPU
  jumps to 100%" for `cache-stampede`. Those are fixed in the `when` lines.

## Error handling

| Situation                              | Behaviour                                                      |
| -------------------------------------- | -------------------------------------------------------------- |
| No `terms.yml`                         | Both tools answer as today                                     |
| Invalid file                           | As no file, plus a notice (naming) or a log line (index run)   |
| Table edited, collection not reindexed | `find_recipe` uses the previous table until the next index run |
| Embeddings unavailable in naming       | Declared terms by phrase only, plus a notice                   |
| Recipes collection without calibration | Intents are still expanded with the stored entries             |

## Affected areas

| Area                                               | Change                                                           |
| -------------------------------------------------- | ---------------------------------------------------------------- |
| `contracts/types/project-terms.ts` (new)           | `ProjectTerm`, `ProjectTermCategory`                             |
| `primitives/` (new `terms/` category)              | phrase matching and text expansion, shared by explore and ingest |
| `ProjectConfigDir`                                 | reads and validates `terms.yml`                                  |
| `RecipeStatsBuilder`, `RecipeCollectionStats`      | expanded `when` lines, stored entries, digest input              |
| `RecipeOps`, `FindRecipeResult`                    | intent expansion, `terms` in the response                        |
| `NamingLexiconOps`, `TermAlternative`, lexicon DTO | `concept.declared`, `source: "declared"`                         |
| `src/cli/commands/`                                | `terms validate`                                                 |
| `write-recipe` skill                               | `when` lines stay in plain words; jargon goes to `terms.yml`     |
| `website/docs`                                     | the file format and both effects                                 |
| `scripts/`                                         | the two measurement runs                                         |

`splitIdentifierWords` lives in `domains/explore/naming-lexicon/casing.ts`,
where ingest cannot import it. Matching needs the same split, so the function
moves to `primitives/` instead of being copied.

## Testing

- validator: each refusal rule, unknown keys, an empty section;
- matching: case styles, plural, longest match, overlap, no match inside a word;
- expansion: the limit of three, one append per entry, unchanged text without a
  match;
- stats builder: a changed table changes the digest and the stored entries, an
  unchanged one does not embed again;
- `find_recipe`: stored entries win over the file, `terms` in the response,
  stats without entries;
- naming: declared terms by phrase and by meaning, fewer than 8 entries, `misc`
  never offered, `avoid` inside and outside `paths`, verdict unchanged.

## Order of work

1. File format, validator, matching and the seeded table.
2. Both measurement runs, with the consumers behind script-level wiring only.
3. Each consumer whose gate passed, then its documentation.

## Open question

The recipes spec on branch `worktree-recipes-spec` gives a recipe a `type` field
with eight values, and main does not have it yet. The categories here describe
terms and do not depend on it. If recipes also need a business / technical /
misc mark, that is a separate field of the recipe format and belongs in that
spec.
