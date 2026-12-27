---
when:
  - add a named ranking for search results
  - a new ranking returns the same order as plain similarity
  - offer an existing ranking in one more search tool
  - change what an existing ranking weighs, for example add churn to it
  - a ranking starts to return tests or other code it used to leave out once the
    call graph is switched on
when_on_review:
  - the diff adds a class that implements RerankPreset
  - the diff changes the tools, weights, requires or filter of a rerank preset
  - the diff renames or removes a derived signal
what:
  List "semantic_search" in the preset's tools and use exact derived signal
  names as weight keys; a miss on either ranks by similarity without an error
triggers:
  - "implements RerankPreset"
check: '"semantic_search"'
tags: [rerank, search]
paths:
  - "src/core/domains/trajectory/**"
  - "src/core/api/internal/composite-presets/**"
---

# A preset that really ranks

```ts
export class MyPreset implements RerankPreset {
  readonly name = "myPreset";
  readonly description = "What it puts first";
  readonly tools = ["semantic_search", "hybrid_search", "find_similar"];
  readonly weights: ScoringWeights = {
    similarity: 0.3,
    churn: 0.4,
    bugFix: 0.3,
  };
  readonly overlayMask: OverlayMask = { file: ["commitCount", "bugFixRate"] };
}
```

- Every vector search reranks under the literal `"semantic_search"`, whichever
  tool was called. `tools: ["find_similar"]` passes the schema, is offered to
  the agent and does nothing. `rank_chunks` and `trace_path` look up their own
  name.
- An unknown weight key is skipped. If all miss, the score is similarity, yet
  the overlay still shows the preset's name.
- A composite preset lists trajectory KEYS in `requires`. The graph one is
  `"codegraph.symbols"`, not `"codegraph"`.
- A composite replaces the provider preset of the same name. Repeat that
  preset's `filter`, or the scope changes with the codegraph flag;
  `decomposition` lost `coreLogic` this way.
- Never put a `filter` on `relevance`: it would narrow every plain search.

Register the class in the `presets/index.ts` beside it.

Verify: rerank a fixture whose similarity order is wrong and assert the new
order, not just that the preset exists. The tools rule is checked in
`tests/core/domains/trajectory/presets-rank-chunks.test.ts`.
