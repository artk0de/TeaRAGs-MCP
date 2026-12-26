---
when:
  - compute an extra table from the finished code graph, such as pairs of files
    changed together
  - the enrichment worker runs out of memory at the end of a run
  - indexing an unchanged project still spends time recomputing which files are
    related
  - precompute which tests or files relate to each other once the graph is ready
  - memory peaks at the end of indexing when extra statistics run over
    everything
when_on_review:
  - the diff adds a cg_* table computed from the finished graph or git history
  - the diff adds a whole-graph computation that runs after all files are walked
  - the diff adds or changes a CodegraphCollectionCompletionHook
what:
  Build a table computed from the finished graph in a
  CodegraphCollectionCompletionHook, which runs after the worker has released
  its memory; add neither work to finalizeSignals nor an enrichment provider
tags: [call_graph, enrichment, memory]
paths:
  - "src/core/domains/trajectory/codegraph/**"
---

# An extra table derived from the graph

Models: `TemporalCochangeBuilder` in `temporal/cochange/builder.ts` and
`DocReferenceBuilder` in `doc-references/builder.ts`.

```ts
export class TemporalCochangeBuilder implements CodegraphCollectionCompletionHook {
```

1. Implement the hook and add it to the list the codegraph factory composes. It
   runs from `CodegraphEnrichmentProvider#completeCollection` on the main
   thread.
2. Start with a freshness check: a stored fingerprint of everything the table
   depends on, uncommitted deletions included. Same fingerprint, no work. The
   hook also runs when no file changed.
3. Store only live paths: tracked by HEAD and not deleted in the working tree.
   "Exists on disk" also matches ignored build output.
4. Let an error escape the hook. The provider reports it by the hook's name and
   the run ends as `degraded`; swallowing it hides the loss (n6n3c).

`finalizeSignals` is the wrong place because the worker still holds the
compiler's whole-project program there. History loading on top of that ran it
out of memory on a repository with 17,000 TypeScript files, and the run lost
every graph signal (vtuu4).

A second provider is wrong too: it would stamp its marker on every search point
and join the recovery scan, for data that no point carries.

Verify: a second run without changes reports the table as fresh, and a hook that
throws shows up in `outcome.degraded` of `index-codebase --json`.
