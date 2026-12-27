I've finished the checks and have the line numbers, so I'm writing up the review
now.

# Review of `feature` against `main` (commit `0412245`, adds the `contributorSpread` signal)

I found no correctness bugs and nothing major. The signal declares both of its
data sources, passes the search level through to blending, and is registered.
The remaining issues are documentation and test upkeep.

## Findings (all minor)

**1. The agent guide still sends "how many people" elsewhere.**
`plugins/tea-rags/rules/guides/signals.md:8`

- **Now:** `authors / how many people → ownership or knowledgeSilo`
- **Why it matters:** an agent asked about the number of people will pick an
  ownership measure instead of the new key that counts them.
- **Suggestion:** point "how many people" to `contributorSpread`, and keep
  `ownership` for who owns the code. This is a plugin change, so the eval gate
  in `AGENTS.md` applies.

**2. Two public lists of ranking keys omit the new one.**
`website/docs/api/tools.md:206`,
`website/docs/introduction/core-concepts/reranking.md:99`

- **Now:** only `git-enrichments.md` mentions `contributorSpread`.
- **Why it matters:** readers of these two pages won't know the key exists.
- **Suggestion:** add it to both. Also update "14 derived from git" at
  `reranking.md:76` to 16; it was already out of date before this branch.

**3. A test title contradicts its assertion.**
`tests/core/domains/trajectory/git/signals.test.ts:14`

- **Now:** `it("has 15 derived signal descriptors"` expects 16.
- **Why it matters:** a failure would report the wrong expected number.
- **Suggestion:** rename it to "has 16 derived signal descriptors".

**4. The file-and-chunk source check skips the new signal.**
`tests/core/domains/trajectory/git/rerank/derived-signals/sources.test.ts:46`

- **Now:** `BLENDED_SIGNALS` is a hand-kept list without `contributorSpread`.
- **Why it matters:** if one of its two sources were dropped, this check would
  still pass.
- **Suggestion:** add `"contributorSpread"` to the list.

## Observations

- **No preset uses the signal,** so it only works through custom weights. If
  that is intended, say so in the class comment:
  `.claude/rules/derived-signals.md` asks for a "Used in" section, and it has
  none.
- **Single-author repositories:** by my reading of the bound calculation, every
  chunk with history there scores 1.0. This shouldn't change the ordering among
  those chunks, but the score doesn't mean "crowded".

## Project rules

- `recipes/trajectory/declare-signal-sources.md`: **followed**. Both `file.` and
  `chunk.` sources are listed, and they match the bounds the code reads
  (`contributor-spread.ts:20-24`).

## What was not checked

- **Tests were not run:** this checkout has no `node_modules`.
- **Code graph:** it was not available for this checkout. Naming,
  incomplete-change, cohesion, architecture, dependency-norm and doc-reference
  checks were therefore not assessed.
- **Cycles:** not assessed for the new code. The empty result came from an index
  that doesn't include it.
- **Callers:** I found them by name, not through the call graph, so the list may
  be incomplete.

Nothing was posted.
