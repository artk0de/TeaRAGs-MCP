---
when:
  - save a project-wide number that the index run itself counted
  - numbers for a language collapse after indexing one changed file
  - remove stored rows for files that the current run did not mention
  - store project-wide counts or shares per language after each indexing run
  - recomputing a few files wipes the stored data of all the other files
when_on_review:
  - the diff writes counts or shares for the whole project or for a language
  - the diff deletes stored rows of files that are missing from a list
  - the diff changes a check of runCoverage, runCoversCorpus or mapComplete
what:
  Replace project-wide numbers or delete by absence only when the run states
  that it covered everything; otherwise store per file and add up when reading
tags: [call_graph, incremental, storage]
paths:
  - "src/core/domains/trajectory/codegraph/**"
---

# A partial run must not speak for the project

Most runs see a few files. "Not in this run" does not mean "not in the project".

For numbers, `persistRunResolveStats` in
`src/core/domains/trajectory/codegraph/symbols/run-finalize.ts` is the model:

```ts
const wholeCorpus = runCoverage === "wholeCorpus";
```

1. Write per-file rows on every run and sum them when reading.
2. Write a table that is replaced as a whole only under `wholeCorpus`.
3. Decide per language, not per run. A language without calls must not erase its
   previous measurement (sgo8v).
4. A file whose calls are all gone replaces its rows with none. Skipping it
   keeps counting removed calls.

For deletions, `doc-references/builder.ts` is the model:

```ts
const mapComplete =
  runCoversCorpus === true || fileContentHashesComplete === true;
```

Delete a stored file that is missing from the list only when `mapComplete`
holds. A recompute of a selected scope passes a short list too, and it would
wipe everything else. Without a list, do nothing.

An incremental run over one `.tsx` file replaced 175,773 measured TypeScript
calls with a handful, and the language disappeared from the report (xpmwg).

Verify: full run, then a one-file run; the untouched files keep their rows and
the totals move only by that file.
