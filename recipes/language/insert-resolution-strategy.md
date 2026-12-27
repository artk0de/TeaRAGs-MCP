---
when:
  - teach call resolution a new case that it misses today
  - reorder the steps that decide where a call goes
  - the resolve rate went up but some edges that used to be right are gone
  - handle calls through destructured imports or factory return values without
    breaking working ones
  - a call goes to a method of the same file instead of the imported function of
    that name
when_on_review:
  - the diff adds, removes or reorders an element of a
    SymbolResolutionStrategy[] chain
  - the diff changes the condition under which a resolution strategy answers or
    passes the call on
  - the diff changes the name of a resolution strategy
what:
  Add a resolution strategy that answers only where the chain was silent or
  wrong, choose its position on purpose, and judge it by the edges lost, never
  by the rate alone
tags: [language, call_graph, resolver]
paths:
  - "src/core/domains/language/**"
---

# Adding a step to call resolution

The first decisive strategy of a `SymbolResolutionStrategy[]` wins
(`resolveViaChain` in `kernel/resolver-chain.ts`), so the index in the array is
part of the logic. No test fails on a wrong order as such.

1. Write the strategy under `<lang>/resolver/strategies/` and insert it in the
   chain constructor. Say in its docblock which neighbours it must precede and
   why. Example: in TypeScript `importedCallee` runs before `sameFile`, because
   `sameFile` would take an imported function for a method of the same name.
2. Gate it on the evidence it needs (a type, a span, an owner). Without that
   evidence it returns `CONTINUE`, and every other call reads as before.
3. A strategy keeps its `name`: the measuring scripts select by it.
4. Do not convert a sibling language "for symmetry". The same change was
   measured and rejected for several of them; the verdicts stand in the
   docblocks.

A correct edge that disappears is a regression, whatever the total does. Two
Ruby changes with a better rate each lost correct edges; Rust chain typing did
the same (s3i8m.5).

Compare the edges before and after, offline and without reindexing:

```bash
npx tsx scripts/codegraph-chain-tally.ts --lang python --dump-edges <file> …
```

The tally rebuilds a chain only for languages with a chain spec; the others have
their own oracle or parity script under `scripts/`. A result with non-zero chain
drift proves nothing.
