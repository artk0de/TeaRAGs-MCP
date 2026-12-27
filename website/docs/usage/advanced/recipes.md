---
title: Recipes
sidebar_position: 6.3
---

# Recipes

A **recipe** is one short markdown file that states a project rule for one
situation: which helper to use, the steps, what not to do, and how to check the
result. The agent says what it is about to do, and `find_recipe` answers with the
rule or says that the project has none.

Code search returns examples of how something was done, good and bad alike. It
does not return the rule.

## When to write one

Write a recipe when a task has a right way in your project that the code alone
does not tell:

- a canonical helper that new code must use instead of writing its own (retries,
  outbound HTTP, pagination);
- something a particular kind of change must never do (a migration, a public API
  change);
- a sequence of steps that is easy to leave half done.

Keep one situation per file. All recipes live in one directory, `recipes/` at the
project root, not next to the code they govern. Inside it the layout is yours: by
domain (`recipes/ingest/pipeline/batching.md`), by kind of rule, nested to any
depth. A subdirectory has no meaning for the tool.

## File format

The frontmatter is what gets indexed and what the agent sees first. The body is
what the agent reads when the recipe applies.

```markdown
---
when:
  - retry a request that timed out
  - call an external service that may be slow
when_on_review:
  - the diff adds or changes a call to an external service
what:
  Wrap outbound calls in withRetry from primitives/retry, never a hand-written
  loop
triggers:
  - "fetch("
  - "setTimeout("
check: withRetry(
tags: [retry, timeout, http]
paths:
  - "src/core/adapters/**"
---

# Retrying outbound calls

Use `withRetry` from `primitives/retry`.

1. Wrap the call itself, not the function that builds the request.
2. Pass the timeout of the service as the per-attempt limit.

Do not write a `for` loop with `setTimeout`, and do not retry a request that is
not idempotent.

Verify: the call site contains `withRetry(`, and a test covers the timeout.
```

| Field      | Required                 | Shape                                      | Meaning                                                               |
| ---------- | ------------------------ | ------------------------------------------ | --------------------------------------------------------------------- |
| `when`     | one of `when` and `when_on_review` | 1–5 lines                        | The circumstances in which the rule must be applied, known before any code is written |
| `when_on_review` | one of `when` and `when_on_review` | 1–5 lines                  | The circumstances, visible in a diff, in which [a reviewer must check the rule](#conditions-for-a-reviewer) |
| `what`     | yes                      | one line                                   | The rule in one sentence                                              |
| `triggers` | no                       | list of literals of 3 characters or more, or [patterns](#a-trigger-as-a-pattern) | Code fragments whose appearance in a diff suggests the recipe applies |
| `check`    | no, only with `triggers` | one literal                                | Code fragment proving the recipe was followed                         |
| `tags`     | no                       | list                                       | Concepts the recipe belongs to                                        |
| `mode`     | no                       | `create`, `edit` or `all` (default `all`)  | The kind of change the rule is for: a new file, an existing one, or both |
| `paths`    | no                       | list of picomatch globs                    | Area override, same convention as Claude Code rule files              |

Limits and rules of the format:

- The whole file is at most **150 lines and 9000 characters**. That is the size
  up to which `find_symbol` returns a file as full text, so a recipe is always
  read whole in one call.
- Unknown frontmatter keys are ignored.
- Tags are normalized to lower snake case: `Rate Limit`, `rate-limit` and
  `rateLimit` all become `rate_limit`. There is no tag list to maintain; the
  tags of a collection are the ones its recipes carry.

The embedded text of a recipe is its `when` lines followed by `what`, one per
line. The body is not embedded. It is read from the file when needed.
`when_on_review` is not embedded either, so adding it does not change which tasks
find the recipe. A recipe that has no `when` is embedded by its `what`.

### Writing lines that are found and picked

The format accepts one to five `when` lines. Write five. On this project's own
120 recipes, going from three lines to five moved the right recipe to the first
place in 80 % of 240 unseen tasks instead of 70 %.

`when` says when the rule must be applied, never how. A line belongs there if the
author of the task could have said it, without having seen the code and without
knowing that the rule exists. Steps of the solution, the helper's name, the
architecture you want and descriptions of bad code go into `what` and the body.

There are two kinds of rule, and their lines differ.

**A rule of a component** binds every service, controller or migration, whatever
the change is about: its structure, its naming, its error handling. All of its
lines are events in the life of the component:

```yaml
when:
  - a new service is created
  - the behaviour of an existing service is extended
  - business rules of a service change or a bug in its behaviour is fixed
  - an operation step or a scenario branch is removed from a service
  - a service is restructured inside without changing its behaviour
```

Take the events in which this rule is obligatory, not the whole list by habit: a
naming rule does not care about a bug fix, but does care about a move. Creating
and extending the component belong there unless you can say why not. Name the
component as its folder does. Write the event plainly when the rule holds at every such event: with "a service gets a new input" instead of "the behaviour of a service is extended", agents drop the rule for any other extension. Several rules with the same lines are right: a new
service needs all of them.

**A rule of a situation** tells how to do one technical thing: retry a request,
store a file per collection. At least two lines name a change to make, at least
two name a defect seen from outside, such as "customers are charged twice". Such a
defect is often the whole text of a ticket. On this project's 123 recipes, which
are of this kind, dropping the defect lines moved the right recipe from the first
place in 81 % of 480 unseen tasks to 66 %.

- Wording from real tickets works better than invented wording.
- `what` is the line the agent chooses by, among about twenty rules of the same
  area. It names the helper and the main thing not to do.
- `what`, the title and the body are written in formal technical English:
  imperatives or "must", every condition stated, no slang, idiom or hedging. The
  `when` lines are the exception. They keep the wording of a task, because
  lookups are matched against them.
- The body stays short: the rule, one example, what not to do, one sentence of
  reason, how to verify. When the rule needs something a project may lack, such
  as tests, say what to do then.
- One rule per file, also when several rules are needed at once. Let each `what`
  name its own aspect. Merge two files only when they state the same rule.
- Give all recipes of a collection the same number of lines. A recipe is scored
  by its best line, so a recipe with more lines gets more chances.

### Conditions for a reviewer

A reviewer sees a diff, not a ticket, so `when` cannot tell them which rules to
check: many of its lines describe a defect that no diff shows. `when_on_review`
states the same circumstance as the diff shows it.

| Field | Read by | Known at that moment | Write there |
| ----- | ------- | -------------------- | ----------- |
| `when` | the author, before coding | the ticket | the circumstance in ticket words |
| `when_on_review` | the reviewer | the diff | the circumstance as the diff shows it |
| `triggers` | a program, on added lines | the text of the code | the mistake's own spelling, if it has one |

For a rule that every new graph table needs a way to delete its rows:

```yaml
when_on_review:
  - the diff adds a table with a file path column
  - the diff adds a new source of rows to an existing table
```

- A line can be decided from the diff alone, without running anything or reading
  the history.
- It says when to check the rule, not what the mistake looks like. "The diff adds
  a table that keeps rows of deleted files" is a verdict. The line has to be true
  of code that follows the rule as well.
- It names a concrete thing that is added, changed or removed.
- It is narrower than `paths`. "The diff changes a resolver" adds nothing to a
  recipe whose area is the resolvers.

Most recipes need both `when` and `when_on_review`. A recipe with
`when_on_review` alone is for review only. Write one when the author cannot act
on the rule while coding and only the finished change can be judged. Lookups
before an edit and by `tag` do not return it, and the
[tag line](#tag-line-on-find_symbol) leaves its tags out.

## The area of a recipe

Every recipe covers part of the tree:

- with `paths`, the area is those globs;
- without `paths`, it is the whole project.

Where the recipe file lies never decides what it applies to.

A glob in `paths` that names no file of the project is reported as a warning by
`tea-rags recipes validate` and by the index run. The recipe is still indexed:
the rule may be written before the code it governs.

The area is a filter, not a ranking boost. When the agent names the file it is
about to change, a recipe whose area does not cover it is not a candidate,
however similar the wording. When two candidates rank [equally](#thresholds), the
one with the narrower area comes first.

A directory is covered when the area holds files at or below it, so a task on
`src/core` also sees the recipes of `src/core/adapters/**`. A path counts as a
directory when it ends in `/` or its last segment has no extension.

## The kind of change

Most rules hold whether the agent adds a file or changes one. When a rule makes
sense for one of the two only, say so with `mode`:

- `create`: the change adds a new file;
- `edit`: the change modifies a file that already exists. A new function in an
  existing file and a renamed file are both edits.

Leave `mode` out when in doubt. A recipe with the wrong `mode` stays hidden from
half the tasks it was written for.

`find_recipe` reads the kind of change off `relativePath`: a file that exists in
the working tree is an edit, a missing one is a new file, and a directory leaves
the kind open, so nothing is filtered. The `mode` parameter overrides this.

## A trigger as a pattern

A plain trigger is a fixed string, whatever characters it holds. It misses the
same code with another variable name: `process.kill(pid, 0)` does not find
`process.kill(record.pid, 0)`. Where a name varies, write the trigger as a
mapping with the single key `regex`:

```yaml
triggers:
  - "fetch("
  - regex: 'process\.kill\([^,]+, 0\)'
```

Prefer a plain string where one is enough. Quote a pattern with single quotes, so
that YAML keeps the backslashes. `check` is always a fixed string.

A pattern is a JavaScript regular expression. It is tested on each added line
separately, case-sensitive and without flags, and sees the first 200 characters
of the line. Its form is limited so that no line can make it slow:

- at most 200 characters long;
- every match holds at least 3 literal characters, white space not counted;
- no lookaround, no backreference, groups only as `(...)` and `(?:...)`;
- escapes: `\d`, `\w`, `\s`, their upper-case forms, `\b`, `\B`, `\t`, and a
  backslash before a punctuation mark. Write `\$` for a dollar sign; the end of a
  line cannot be matched;
- a group with a quantifier after it holds no quantifier and no `|` inside:
  `(?:Ms)?` is fine, `(\w+\.)+` is not;
- at most 2 unbounded repeats (`*`, `+`, `{n,}`);
- at most 4 ways to branch. The numbers multiply: `a|b` counts 2, `x?` counts 2,
  `x{3}` counts 3. Give further alternatives as separate triggers.

## Invalid files

A file breaks the format when the frontmatter block is missing or is not a YAML
map, `what` is missing, both `when` and `when_on_review` are missing, either of
them has more than five lines, `what` or a line of the two spans several lines, `check` appears without `triggers`, a trigger is
shorter than three characters, a trigger mapping has a key other than `regex` or a
pattern outside the [limits](#a-trigger-as-a-pattern), `mode` is not `create`, `edit` or `all`, `paths` is
an empty list, a tag has no letter or digit, a field has the wrong type or an
empty value, or the file is over the size limit.

Such a file is rejected with `RecipeFormatError`, which names the field and the
reason:

- the file is recorded as skipped for its collection and is not retried until it
  changes;
- the previously indexed recipe for that file is removed, so a recipe that no
  longer validates stops answering;
- the run continues with the other files and collections;
- the index result and `get_index_status` list the rejected files per collection,
  with their reasons.

Check a file or a whole directory before indexing:

```bash
tea-rags recipes validate recipes/retry.md
tea-rags recipes validate recipes/ingest
```

It runs the indexer's own validator and needs no index, Qdrant, embedding server
or config, so it also checks a draft outside any project.

- A file is validated wherever it lies. A directory validates every `*.md` under
  a `recipes/` directory at or below it (every `*.md` when the directory is
  itself named `recipes` or inside one), skipping `node_modules` and dot
  directories. It does not read the collection's `include` globs.
- A valid file prints `ok <path>` with the area and tags the indexer will store.
- A `paths` glob that names no file prints a `warning:` line under it and does
  not change the exit code. The globs are read against the file's git repository,
  or against the current project for a draft outside any repository.
- An invalid file prints `<path>: <field>: <reason>`. A summary line counts both.
- Exit code `0` when everything is valid; `1` when a file is invalid, the path
  does not exist or a directory holds no recipe.
- `--json` prints `{ valid, results: [{ path, ok, field?, reason?, recipe?,
  unmatchedPaths? }] }`.

Every markdown file matched by the collection is parsed as a recipe, so a
`README.md` inside `recipes/` is rejected like any other file without `what` and
a condition.

## Declaring the collection

Recipes are a [sub-collection](./collections) of type `recipes`, declared in
[`.tea-rags/collections.yml`](/config/project-config-dir#collectionsyml-sub-collections):

```yaml
collections:
  recipes:
    description: Project rules for code generation
    type: recipes
```

- `include` defaults to `recipes/**/*.md` for this type, anchored at the project
  root. Set it to keep the recipes elsewhere.
- Codegraph is off for a recipes collection.
- `main` cannot have this type: `type: recipes` under `main` is a configuration
  error.
- A project may declare several of them, for example one per team or per
  package (`include: [packages/billing/recipes/**/*.md]`).

Then index:

```bash
tea-rags index-codebase --project <alias>
```

`tea-rags collections suggest <alias>` proposes a recipes collection when the
project has a `recipes/` directory at its root.

### Recipes and general search

General search does not return recipes:

- a call without `collection` reads `main` only, and files of a sub-collection
  are not part of `main`;
- `collection: "*"` skips collections of type `recipes`;
- `find_symbol` with `contains` skips them too. An exact path or symbol id
  still finds a recipe.

Naming the collection still works: `collection: "recipes"` searches it with any
search tool.

:::note Overlapping globs
A file can belong to several sub-collections, but a recipe file belongs only to
its recipes collection. If another collection includes all markdown
(`**/*.md`), it leaves your recipe files out; you do not need to add them to its
`exclude`. When you add a recipes collection to a project that is already
indexed, `get_index_status` reports `routingChanged` for the other collections.
Run `tea-rags index-codebase` without `--collection` once to remove the copies
they hold.
:::

## `find_recipe`

The agent calls it for each folder it changes, right before the first edit there.
`intent` says what changes in that folder, not what the whole task is: the text
of the other steps pushes the right rule down the list.

```json
{
  "project": "tea-rags",
  "intent": "retry a request to an embedding server that timed out",
  "relativePath": "src/core/adapters/embeddings"
}
```

| Parameter         | Meaning                                                                                                |
| ----------------- | ------------------------------------------------------------------------------------------------------ |
| `intent`          | What the agent changes at `relativePath`, in task words. Required unless `tag` is given                |
| `relativePath`    | The file or directory the agent is about to change. With it, the answer lists the rules of that file. In [review mode](#rules-to-check-on-review) also a list of paths |
| `tag`             | Only recipes carrying this tag. Without `intent` it lists them and no embedding is involved            |
| `mode`            | `create` or `edit`: leaves out the rules for the other kind of change. Default: read off `relativePath`. `review` lists the [rules a reviewer must check](#rules-to-check-on-review) |
| `limit`           | Default 3; with both `intent` and `relativePath` 10 and the component's own rules. An explicit limit is the size of the whole list and leaves the component's rules out |
| `collection`      | A recipes collection name or a list of names. Default: every collection of type `recipes` in the project. `*` and collections of another type are refused |
| `project`, `path` | Project addressing, as in every other tool                                                             |

### Response

```json
{
  "match": "confident",
  "recipes": [
    {
      "relativePath": "recipes/http/retry.md",
      "collection": "recipes",
      "what": "Wrap outbound calls in withRetry from primitives/retry, never a hand-written loop",
      "when": ["retry a request that timed out", "call an external service that may be slow"],
      "body": "# Retrying outbound calls\n..."
    },
    {
      "relativePath": "recipes/http/connection-failure.md",
      "collection": "recipes",
      "what": "Turn a refused connection into a typed error that names the server",
      "when": ["tell the user why a server cannot be reached"]
    }
  ]
}
```

With `intent` and `relativePath` the answer is a list of rules whose area covers
the file, whatever their score. Up to 40 rules are listed whole, nearest to the
intent first. The list of a more crowded area is cut and has two parts:

1. 28 rules nearest to the intent, best first;
2. up to 12 rules of the changed component itself, without those already listed.

An area is listed whole because some rules come up only while the code is
written, so the intent does not name them. On 30 tasks from the history of this
project a model kept 31 of 32 obligatory rules from the whole list and 28 of 32
from a list cut to 10 rules by intent and 12 of the component. It also kept about
one and a half rules per task that were not marked obligatory.

The second part of a crowded list exists because an intent names the subject of a task ("refund
part of an order") and not what happens to the component. The server adds that
itself: for each folder of the path it asks for "a new service" or "change an
existing service", by the [kind of change](#the-kind-of-change), and takes the
rules whose `when` lines are closest to it on average. The folder names have to
name the component for this to work. On 80 unseen tasks over 128 rules, written by
separate authors, the first part alone held every obligatory rule in 23 % of the
tasks, both parts together in all 80.

Each row carries the `when` lines. A rule with one line true of the change is
obligatory, even if the task never mentions the subject of the rule. The agent
keeps every such rule, or none, and reads the kept ones in one
`find_symbol(symbols:)` call.

Similarity is good at finding the topic and poor at telling which rule of that
topic applies. On 240 unseen task descriptions the right recipe was among the
first ten in 99% and came first in 71%. A model choosing from the ten lines
picked it in 98.8%, and picked nothing on all 60 unrelated tasks.

Without `relativePath` only recipes that pass the [thresholds](#thresholds) are
returned, with their `tags` and `paths`.

| `match`     | Meaning                                                              |
| ----------- | -------------------------------------------------------------------- |
| `confident` | The first recipe most likely applies and is delivered                |
| `possible`  | Candidates offered by their `what` lines; the agent decides          |
| `none`      | No recipe for this task. Write the code as usual, do not search again |

- A single confident recipe carries its `body`, so the common case costs one
  call. A collection has at most one confident recipe, so several of them come
  from several collections. Those, and `possible` ones, come without bodies; the
  agent reads the ones it picks with `find_symbol(symbols:)`.
- Without `relativePath` a confident answer holds confident recipes only;
  `possible` ones are not mixed in.
- A `tag` request without `intent` scores nothing, so its `match` is `possible`,
  narrower areas first. `limit` applies to it too: raise it to list every recipe
  of a tag.
- The body is read from the working tree the request names. If the file is not
  there, the recipe comes without `body`.
- When the answer is not confident and the project has a recipes collection, the
  response also carries `tags`: the tags
  available for the given `relativePath`, so the agent can retry with `tag`.
- `appliedMode` is present only when rules covering `relativePath` were left out
  because they are for the other [kind of change](#the-kind-of-change). It names
  the kind the answer is for.
- `match: none` carries a `reason`:

| `reason`              | Meaning                                                   |
| --------------------- | --------------------------------------------------------- |
| `noRecipeCollections` | The project declares no recipes collection (not an error) |
| `belowThreshold`      | Without `relativePath`: nothing is similar enough to the intent, or no recipe carries the `tag` |
| `outOfArea`           | No recipe covers `relativePath`                           |
| `noReviewCondition` | Review mode: recipes cover the files, none has `when_on_review` |
| `otherMode`           | Recipes cover `relativePath`, all of them for the other kind of change |

### Rules to check on review

With `mode: "review"` the tool answers a different question: which rules have to
be checked against these changed files. It is meant for a merge request whose
code is not in your working tree. For a local change,
[`recipeReview`](#recipereview-in-review_changes) gives the same list.

```json
{
  "project": "tea-rags",
  "mode": "review",
  "relativePath": ["src/core/adapters/duckdb/route-store.ts", "src/core/adapters/duckdb/schema.ts"]
}
```

```json
{
  "match": "possible",
  "recipes": [
    {
      "relativePath": "recipes/trajectory/codegraph/remove-rows-of-deleted-code.md",
      "whenOnReview": ["the diff adds a table with a file path column"],
      "fileCount": 1,
      "files": ["src/core/adapters/duckdb/route-store.ts"]
    }
  ],
  "withoutReviewCondition": 12
}
```

- `relativePath` is required, one path or a list. The files need not exist in the
  working tree. `intent` is not used, `tag` narrows the answer.
- The answer holds every recipe that covers at least one of the paths and has
  `when_on_review`, the narrowest area first. There is no default `limit`.
- Rules for new files and for existing files are both listed, because the state
  of a file is unknown here. A row carries the `mode` of its recipe.
- `withoutReviewCondition` counts the covering recipes that declare no
  `when_on_review`. They are not listed, so an empty list with a count above zero
  does not mean there is nothing to check.
- The server does not judge the code. The agent keeps the recipes with a line
  true of the diff, reads them and decides whether the change follows them.

### Lookups without a sure rule

A lookup with an `intent` that ends in `none` or `possible` may point at a rule
nobody has written down. TeaRAGs keeps such lookups, so you can see where rules
are missing:

```bash
tea-rags recipes misses --project my-app
tea-rags recipes misses --path . --limit 20 --json
```

- The list starts with the newest entry. An entry holds the intent, the
  `relativePath` and the kind of change when they are known, the `match`, the
  date and, for `possible`, the first recipe that was listed.
- Not kept: `confident` answers, `tag` requests without an intent, and lookups
  in a project without a recipes collection.
- `possible` does not mean the agent found nothing. It may have taken a rule
  from the list, and the server cannot tell.
- The same intent for the same path replaces its older entry. The newest 500
  entries stay.
- The list is one file on your machine,
  `~/.tea-rags/snapshots/<collection>.recipe-misses.jsonl`. It holds no code and
  is not sent anywhere. Lookups from a linked worktree go to the list of its
  main project. Removing the project's index removes the file.
- `--json` prints `{ project, total, misses: [{ intent, relativePath?, mode?,
  match, recordedAt, firstRecipe? }] }`.

The skill `harvest-recipes` reads this list as one of its
[sources](#writing-recipes-with-the-agent).

### Score

The score of a recipe is the mean of two similarities with the intent: that of
the whole recipe (its `when` lines and `what` together), and that of the closest
single `when` line. One line that names the task well therefore counts, even when
the other lines describe different situations.

### Thresholds

Each recipes collection gets two similarity thresholds and a margin, computed on
every index run from the collection itself, with no labelled data. Every `when`
line is scored against every *other* recipe, which gives the scores a
well-formed intent reaches on a recipe that is not its own. The lower threshold
separates `none` from `possible`. The margin comes from the same scores: it is
the gap between the best and the second best that four lines out of five stay
under.

A recipe is `confident` when both hold:

- its score reaches the upper threshold;
- it leads every other recipe of its collection by at least the margin.

The second condition looks at the whole collection, before `relativePath` and
`tag` are applied. When two recipes fit an intent almost equally well, the answer
is `possible` even if one of them is outside the area: the intent does not say
clearly enough which rule it is about.

A recipe added to the index after the thresholds were computed is `possible` at
best until the next index run computes them again.

A collection with **fewer than 8 recipes** has too little data for this. It
answers `possible` at best and marks the response `calibrated: false`. Nothing
separates `possible` from `none` there: every recipe whose area fits is a
candidate, ordered by similarity and cut by `limit`. A fixed similarity floor
would fit one embedding model only.

A run that changed neither the recipes nor the embedding settings keeps the
thresholds it has. Thresholds stored by a version that computes them differently
count as missing until the next index run. If the embedding provider is unavailable when they have to be
computed again, the old ones are dropped and the collection answers as one
without thresholds until the next index run.

The constants behind the thresholds were measured on one set of 120 recipes, so
expect to judge the behaviour on your own.

With several recipes collections, each one classifies its own candidates with its
own thresholds. The merged list is ordered by zone first, then by the position of
a candidate on its collection's thresholds, then by the narrower area; raw
scores of different collections are never compared. Recipes of an uncalibrated
collection come after the calibrated `possible` ones.

### Errors

A collection that is declared but not indexed yet raises the not-indexed error
and names the collection. If the embedding provider is unavailable, an `intent`
request fails with the same error general search raises, while a `tag` request
still works.

## Rules delivered without a query

An agent cannot ask about a concept it does not know exists, so two channels need
no intent.

### Tag line on `find_symbol`

When [`find_symbol`](./mcp-tools#find_symbol) reads a file or a symbol in a
project with a recipes collection, the response gains one field:

```json
"recipes": { "tags": ["retry", "timeout", "migration"], "tool": "find_recipe" }
```

The tags are those of the recipes whose area covers the files read, including
project-wide recipes: at most 12, most frequent first. The line comes from data
stored at index time, with no vector query and no embedding call.
The field is absent when no recipe covers the files read, and when those files
are recipes themselves. `semantic_search` and `hybrid_search` do not carry it.

### `recipeTriggers` in `review_changes`

[`review_changes`](./codegraph-enrichments#reviewing-a-change) has a
`recipeTriggers` section, part of the default set for a project with a recipes
collection. For each changed file it takes the recipes whose area covers the file,
whose `mode` fits (`create` for a file the diff adds, `edit` for any other) and
that declare `triggers`, and reports a row when a trigger occurs in the added
lines of the diff:

| `kind`         | Condition                                                                        |
| -------------- | -------------------------------------------------------------------------------- |
| `unchecked`    | The recipe has `check`, and its literal is absent from the file after the change |
| `unverifiable` | The recipe has no `check`                                                        |

A trigger whose `check` literal is present produces no row. Each row holds
`relativePath`, `line`, `trigger`, `kind`, `recipe` and `what`, ordered by
path and line. A recipe gives one row per
file and trigger, at the first added line that holds it; `line` counts in the
file after the change. `trigger` is the literal, or `regex: <pattern>` for a
pattern. A moved file is judged on the lines the move changed, an
untracked one on all of its lines, and recipe files themselves are skipped.

The section needs no embedding and no codegraph data, and it covers files of
every collection in the project, docs included. A declared recipes collection
that was never indexed answers `built: false` with the reason, while the other
sections still answer. In a project without a recipes collection the default
answer does not list the section; asking for it by name answers `built: false`.

### `recipeReview` in `review_changes`

A trigger finds only a mistake with a spelling of its own. The `recipeReview`
section covers the other rules: it lists the recipes whose area covers a changed
file and that declare [`when_on_review`](#conditions-for-a-reviewer). Each row
holds `recipe`, `whenOnReview`, `fileCount` and, for at most three files,
`files`, the changed files it covers. `total` counts the recipes to check. When
it is larger than the number of rows, the response budget cut the list, and a
call with `sections: ["recipeReview"]` alone returns more of it.
`withoutReviewCondition` counts the covering recipes without the field.

It selects like [`find_recipe` in review mode](#rules-to-check-on-review), with
one difference: the diff tells which files are new, so a recipe for the other
[kind of change](#the-kind-of-change) is left out. Like `recipeTriggers`, the
section is in the default set only for a project with a recipes collection. The
hook at the end of a turn does not read it.

The `mr-review` skill reads the listed conditions, checks the rules that apply
and comments on a violated one, with the recipe's `what` as the suggestion.

## Embedding model

A recipes collection does not follow the
[code model rules](/config/embedding-model-choice). Its default model is
[`ibm-granite/granite-embedding-english-r2`](https://huggingface.co/ibm-granite/granite-embedding-english-r2):
768 dimensions, an 8192-token window, CLS pooling, no query or document prefix.

:::caution Known limitation: English only
The default model is English-only. Write recipes in English, or override the
model for the collection.
:::

The collection needs no `env` for this. When it is first indexed, and on every
`--force`, TeaRAGs picks the runtime from the provider the project uses:

| Project provider                           | Model setting                                   | Served by                        |
| ------------------------------------------ | ----------------------------------------------- | -------------------------------- |
| `llama-server`                             | `EMBEDDING_MODEL`                               | the managed llama-server pool    |
| Any other (Ollama, OpenAI, Voyage, Cohere) | `EMBEDDING_PROVIDER=onnx` and `EMBEDDING_MODEL` | the ONNX build of the same model |

The fallback to ONNX means a recipes collection does not depend on which models
your project's provider hosts. An indexed collection keeps the runtime it was
built with until you rebuild it with `--force`, also when the project changes its
provider.

Values in the collection's `env` win. A declared `EMBEDDING_PROVIDER` decides the
runtime instead of the project's. With a declared `EMBEDDING_MODEL` or
`EMBEDDING_BASE_URL` no default model is added.

### Overriding the model

Set the keys in the collection's `env`, in `collections.yml` or per machine in
[`collections.local.yml`](/config/project-config-dir#collectionslocalyml):

```yaml
collections:
  recipes:
    description: Project rules for code generation
    type: recipes
    env:
      EMBEDDING_MODEL: <model id>
      EMBEDDING_POOLING: cls
      EMBEDDING_QUERY_PREFIX: "query: "
      EMBEDDING_DOCUMENT_PREFIX: "passage: "
```

| Key                         | Meaning                                            |
| --------------------------- | -------------------------------------------------- |
| `EMBEDDING_POOLING`         | `mean` or `cls`                                    |
| `EMBEDDING_QUERY_PREFIX`    | Text prepended to an intent before embedding       |
| `EMBEDDING_DOCUMENT_PREFIX` | Text prepended to a recipe's text before embedding |

A model from the TeaRAGs catalog needs none of the three; they are for a model the
catalog does not know. Only the ONNX provider reads `EMBEDDING_POOLING`:
llama-server and Ollama pool as the served model file says. With ONNX, the
pooling of a catalog model wins over the key, and a model with neither uses
`mean`.

Changing the model of an indexed collection needs a rebuild:

```bash
tea-rags index-codebase --project <alias> --collection recipes --force
```

## Writing recipes with the agent

Three skills of the [`tea-rags-recipes` plugin](#the-tea-rags-recipes-plugin)
cover the life of a collection:

| Skill             | What it does                                                                                                                                                                                                                                   |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `harvest-recipes` | Looks for rules worth recording in written instructions, in code fixed several times for one reason, in hand-made copies of shared helpers and in [lookups without a sure rule](#lookups-without-a-sure-rule). It shows at most 10 candidates with evidence and asks which to write. It writes nothing itself |
| `write-recipe`    | Writes or revises one recipe per pass: finds the canonical helper, drafts the frontmatter reusing existing tags, validates the file, checks with `find_recipe` that no other recipe states the same rule, [measures it on eval cases](#eval-cases), and indexes it              |
| `audit-recipes`   | Checks the recipes you have and gives each one a verdict: `KEEP`, `FIX`, `MERGE` or `RETIRE`, with evidence. It removes a file only after you agree                                                                                           |

Audit a collection from time to time. Agents follow a rule whether or not it is
still true.

### Eval cases

`write-recipe` checks that a recipe works before it lands. It writes 4 to 8
short tasks that cover every point of the rule, one of them a task the rule does
not govern, and gives them to two fresh agents: one without the recipe, one with
it. A failed task shows which line of the recipe to change, and the failed tasks
run again, at most three times.

The tasks and results are kept beside the recipe as `<slug>.evals.json`. When
the recipe changes later, they are its regression tests. The file is never
indexed: JSON is left out of every collection by default. Do not re-include it
in `.contextignore`, or search will return the tasks as if they were project
content.

## The `tea-rags-recipes` plugin

The plugin is optional. `find_recipe`, `tea-rags recipes validate`, the
`recipeTriggers` and `recipeReview` sections and the recipe step of `data-driven-generation` work
without it. The plugin adds the three skills above and two hooks.

### Before an edit

An agent can forget to ask for the rules. This hook checks this before a file
edit: has this agent already called `find_recipe` for the folder of that file?
If not, the edit is denied once, and the reason tells the agent which call to
make. The agent makes the call, keeps every rule that applies or none, and
repeats the edit.

- An edit is denied once per folder and agent. The repeated edit passes even when
  the agent made no call.
- The call named in the reason carries the `mode` of the edit. When the answer
  left out rules for the other kind of change, that kind can be denied once more
  in the same folder. A file the agent created itself stays a new file, however
  often the agent edits it.
- A call with `relativePath` covers the files of its folder. A folder below it
  needs a call of its own, because the answer is ranked by what the agent says
  it changes there. A call without `relativePath` covers nothing.
- The hook is silent in a project whose `.tea-rags/collections.yml` declares no
  collection of type `recipes`.
- It never stops an edit of Markdown or plain text (`.md`, `.mdx`, `.txt`), of a
  file under `recipes/`, `.git` or `node_modules`, or of a file outside the
  project.
- If anything goes wrong inside the hook, the edit goes through.

### At the end of a turn

An agent can also read a rule and still write the code the old way. When the
agent is about to finish, the second hook asks `review_changes` for the section
[`recipeTriggers`](#recipetriggers-in-review_changes) over the uncommitted
change. A row of kind `unchecked` on a file the agent edited sends it back once,
with the file, the line and the rule. The agent follows the rule or says why it
does not apply here, and the turn ends.

- Each recipe is shown once per file and agent.
- No call is made for a turn without edits, or when the agent has already read
  the section in a `review_changes` of its own.
- Recipes without `check` never send the agent back.
- Work committed before the turn ends is not looked at.
- If the call fails, the turn ends as usual.

:::note Clients
Both hooks have been checked in Codex, ZCode and Qwen Code, the first one in
Claude Code too. They ship for Cursor, but have not been seen running in a live
Cursor session yet. ZCode has no event for the end of a subagent, so there only
the main agent is checked at the end.

The first hook watches the edit tools of the client. A file written by a shell command
(`cat > file`, `sed -i`) passes, except a patch that Codex sends through the
shell.
:::

### Installing it

Install `tea-rags` first. The marketplace is the one `tea-rags` came from.

```text
# Claude Code
/plugin install tea-rags-recipes@tea-rags
```

```bash
# Codex CLI (then open /hooks once and trust the hook)
codex plugin add tea-rags-recipes@tea-rags

# Cursor (then Reload Window)
cp -R <path to the clone>/harness/cursor/tea-rags-recipes ~/.cursor/plugins/local/tea-rags-recipes

# ZCode
zcode plugins install tea-rags-recipes@tea-rags

# Qwen Code
qwen extensions link "$(npm root -g)/tea-rags/harness/qwen/tea-rags-recipes"
```

The hook has no switch of its own. To turn it off, disable the plugin; its three
skills go with it.

## See Also

- [Collections](./collections): sub-collections
- [Project config directory](/config/project-config-dir): `collections.yml`
- [MCP Tools Atlas](./mcp-tools): all tools
