# Project terms: owner-declared vocabulary for naming

- **Bead:** `tea-rags-mcp-in1yu` (related: `tea-rags-mcp-89k7k.42.4`)
- **Date:** 2026-12-23, rewritten 2026-12-27 after the measurements
- **Status:** approved

## Problem

A project uses words in a particular sense: a mapper here turns one identifier
into another, a store keeps state on disk. `get_naming_lexicon` learns names
from code, so it knows which words are frequent, not what the owner means by
them. A rejected but frequent word comes back like any other, and nothing tells
a reviewer that a `FooMapper` which writes files is really a store.

## Scope

In scope:

- the file `.tea-rags/terms.yml`, its validator and `tea-rags terms validate`;
- declared terms in the answers of `get_naming_lexicon`;
- the same in the `naming` section of `review_changes`;
- a draft of the file made by the `install` skill of `tea-rags-setup`.

Out of scope:

- `find_recipe` and recipes, see "Rejected by measurement";
- search for a term by meaning, see the same section;
- proposing terms or aliases automatically after the install;
- treating a declared word as known vocabulary in the `NEW_TERM` verdict;
- value drafts (`param`, `local`, `field`, `return`).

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
    means: values measured about a chunk or file and stored in the index
    avoid: [metadata]
    paths: ["src/core/domains/trajectory/**"]
  - term: mapper
    means: translates one kind of identifier into another
misc:
  - term: DDG
    means: data-driven generation, the code writing skill
```

| Field     | Required | Shape                            | Meaning                                               |
| --------- | -------- | -------------------------------- | ----------------------------------------------------- |
| `term`    | yes      | 1–4 words                        | The word the project uses                             |
| `means`   | yes      | one line, at most 160 characters | What it denotes and what tells it from its neighbours |
| `aliases` | no       | list of phrases, 1–4 words each  | Other ways people and models say it; fine in speech   |
| `avoid`   | no       | list of phrases, 1–4 words each  | Names the owner rejected for this meaning             |
| `paths`   | no       | list of picomatch globs          | Where `avoid` applies; absent means the whole project |

An alias is understood and never criticised. An `avoid` word in a new type name
brings up the declared term. `paths` exists because a rejected word can be right
elsewhere: `metadata` is rejected for git signals, while `FileMetadata` in
`ingest/sync` is a correct name for hash and mtime.

### Categories

| Section     | Holds                                                 | Naming                                          |
| ----------- | ----------------------------------------------------- | ----------------------------------------------- |
| `business`  | things of the domain the product serves               | offered as the subject: `VendorEnvelope`Builder |
| `technical` | roles, mechanisms and data shapes of the codebase     | offered as the role or object: Import`Mapper`   |
| `misc`      | abbreviations, product and tool names, internal slang | never offered                                   |

Role words belong in the table when the project uses them for one particular
job. Their `means` comes from the code that carries the word. Library concepts
the project gives no meaning of its own stay out.

### Validation

`tea-rags terms validate` prints the field and the reason, by the same parser
the readers use. A file is refused when:

- a top-level key is not one of the three sections;
- a required field is missing, or a length or word limit is exceeded;
- one phrase is a `term` or an alias of two entries, or both an alias and an
  `avoid` of one entry;
- an `avoid` phrase equals the `term` of any entry;
- `avoid` appears in `misc`, or `paths` appears without `avoid`.

Unknown keys of an entry are ignored. At run time an invalid file counts as no
file, and naming answers with a notice that carries the reason.

## Matching

One pure function finds declared phrases in a text.

- Text and phrases are split into words on spaces, punctuation, snake, kebab and
  camel boundaries, then lowercased. The last word matches in singular or
  plural.
- A phrase matches as a run of whole words. The longest match wins and matches
  do not overlap.
- No fuzzy matching and no embeddings, so an answer can always be explained by
  the line of the file that produced it.

## Answers

The server matches phrases and hands over `means`. The LLM, which has the code
in front of it, decides whether the name fits.

`get_naming_lexicon`:

- `declaredTerms`: `{ term, means }` once for each business or technical entry
  whose `term` occurs in a type draft's name. A word covered by a longer term is
  not listed separately;
- `alternatives` of a type draft: the declared term, with `replaces` set to the
  rejected word, `source: "declared"` and `means`, when the name holds an
  `avoid` phrase at a path the entry's `paths` cover. It applies to `CONFORMS`
  and `NEW_TERM`, the verdicts that carry alternatives, and never changes the
  verdict: the match is lexical and cannot tell whether the draft means the same
  thing;
- `concept.declared`: entries whose `term`, alias or `avoid` phrase occurs in
  the concept text, three at most, `misc` left out. When none does and the
  project has a table, a notice names `.tea-rags/terms.yml` as the place to
  look.

The `naming` section of `review_changes` judges names through the same code. It
reports `avoid` alternatives and carries `declaredTerms` for the type names the
diff declares, so a reviewer can compare each new type with the meaning of its
role.

## Infrastructure

Terms are not indexed and have no collection. They are read on each request from
the tree the request addresses, so an edit applies at once, in a linked worktree
too. A collection would add an index run, a model and staleness to a list of
some fifty lines.

Terms and collections share one infrastructure:

| Concern                      | Single owner                                 | Collections             | Terms         |
| ---------------------------- | -------------------------------------------- | ----------------------- | ------------- |
| files under `.tea-rags/`     | `ProjectConfigDir`, `ProjectConfigError`     | `readCollections()`     | `readTerms()` |
| handing a declaration to ops | the bootstrap declarations module            | declarations by root    | terms by root |
| choice of the text model     | `collectionTypeEmbeddingModel`               | default of `recipes`    | none today    |
| embedding in that model      | `CollectionEmbeddingsResolver#forCollection` | indexing, `find_recipe` | none today    |

Ops receive terms as an injected lookup by tree root and never construct
`ProjectConfigDir`. The last two rows are a constraint, not code to write now.
Should search by meaning return, it embeds with the model of the recipes
collections through these two owners, never through `NamingLexiconEmbeddings`,
which is bound to the code model of the main index.

## Setup

The `install` skill drafts `terms.yml` after the first index run when the
project has none: domain words from the project's own docs, role words from its
type names. It never overwrites an existing file, runs `tea-rags terms validate`
and tells the owner to review the draft.

## Rejected by measurement

**Expanding `find_recipe` intents.** The idea was to append `means` to an intent
that holds a declared term, for models that write in project jargon. On the 175
distinct intents agents had really sent in this project:

- 37 held a declared phrase, mostly `chunk`, `recipe` and `codegraph`. None held
  a compound term such as "derived signal";
- expanding the intents alone left the number of confident answers as it was, 15
  before the area filter;
- expanding the `when` lines as well, which calibration requires, gave 69 of 615
  lines the same few suffixes. Unrelated recipes came closer, the `confident`
  threshold rose from 0.848 to 0.866, and 4 of 15 were left.

No benefit was seen, so recipes do not read the table.

**Finding a term by meaning.** 126 doc comments of the project's own types,
first sentence, role word absent from the text; the last word of the type name
is the right term among 48. Texts embedded as `term: means`:

| Model                        | First     | In top-3  | In top-3 above the floor |
| ---------------------------- | --------- | --------- | ------------------------ |
| granite-en, model of recipes | 21 of 126 | 36 of 126 | 1 of 126                 |
| Muninn-small, main index     | 14 of 126 | 35 of 126 | 1 of 126                 |

The comments are more specific than a typical `concept`, so shorter queries may
do better. That is the thing to measure before trying again.

## Acceptance

- On the 40 never-renamed control types of `scripts/naming-rename-eval.ts` the
  table adds no alternative.
- Live: `get_naming_lexicon` offers `signals` for `GitFileMetadata` in the git
  trajectory and nothing for `FileMetadata` in `ingest/sync`; `review_changes`
  does the same for a diff.

The 17 real renames of that script are no gate: the table was written by the
person who made them.

## Testing

- validator: each refusal rule, unknown keys, an empty section;
- matching: case styles, plural, longest match, overlap, no match inside a word;
- naming: declared terms in a name and in a concept, `misc` never offered,
  `avoid` inside and outside `paths`, verdict unchanged, invalid file;
- diff mode of `review_changes`, on its own;
- every answer without `terms.yml` stays as it was.
