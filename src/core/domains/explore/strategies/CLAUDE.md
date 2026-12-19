# domains/explore/strategies — one class per search shape on the applyDefaults → executeExplore → postProcess spine

## Invariants

- **Pagination is client-side: `offset` is sliced AFTER rerank, never sent to
  Qdrant.** `BaseExploreStrategy#applyDefaults` inflates the fetch to
  `(requestedLimit + offset) * multiplier` (floor 20); `#postProcess` slices
  `offset` then `limit` after the rerank call. The caller thus sees a page of
  the RERANKED order. `SimilarSearchStrategy` forwards `offset: ctx.offset` to
  `qdrant.query` (`SimilarSearchStrategy#executeExplore`) AND inherits the base
  slice, so find_similar applies it twice — that is the standing
  counter-example, not the pattern to copy. Under the working-tree dense floor,
  or with an exact `pathPattern`, it sends no `offset` (the page merges with the
  tree's rows, or is narrowed client-side, before the base slice). Why:
  server-side paging would page Qdrant's pre-rerank order, making page 2 of a
  reranked search meaningless. Pushing `offset` down is the instinct a new
  strategy must resist.
- **`postProcess` receives the ORIGINAL context, not what `applyDefaults`
  returned.** `BaseExploreStrategy#execute` does
  `applyDefaults(ctx) → executeExplore(prepared) → postProcess(rawResults, ctx)`.
  Everything `applyDefaults` computed is invisible downstream and must be
  re-derived: the base calls `requestedPageSize(limit)` in both halves
  (`BaseExploreStrategy#applyDefaults` and `#postProcess`), `ScrollRankStrategy`
  repeats `metaOnly !== false` in both halves
  (`ScrollRankStrategy#applyDefaults` and `#postProcess`). So `ctx.limit` means
  the inflated fetch limit inside `executeExplore` and the user's requested
  limit inside `postProcess`. Why: a default added to `applyDefaults` and read
  in `postProcess` arrives `undefined`, and the bug presents as a defaulting
  error rather than a plumbing one. Strategies overriding `applyDefaults` to
  identity (`SymbolSearchStrategy#applyDefaults`,
  `FileOutlineStrategy#applyDefaults`) invert the meaning of `ctx.limit` again.

## Boundaries

- **find_symbol reads one fixed-size scroll page per filter and truncates
  silently.** It overrides `applyDefaults` to identity (no overfetch) and issues
  two scrolls (symbolId + parentSymbolId,
  `SymbolSearchStrategy#executeExplore`), each capped at `SCROLL_LIMIT` (200)
  for a bare name or `QUALIFIED_SCROLL_LIMIT` (2000) for a fully-qualified id,
  and unions them (a fully-qualified id no chunk answers as its own adds one
  more, for a member of a packed test chunk —
  `SymbolSearchStrategy#scrollPackMembers`). Its `postProcess` emits no cursor
  or truncation flag. Why: a class with more member chunks than the cap yields a
  silently incomplete outline, and raising the request `limit` changes nothing —
  it only trims an already-truncated set. A file outline no longer shares the
  ceiling: `FILE_SCROLL_LIMIT` (`file-outline.ts`) bounds a pathological file
  rather than paging (bd tea-rags-mcp-hditp), and a directory answer marks its
  listing `truncated` at `DIRECTORY_SCROLL_LIMIT`.

## See also

- `../CLAUDE.md` — rerank/overlay/confidence contracts these strategies feed
  into.
- `.claude/rules/facade-discipline.md`, `.claude/rules/domain-boundaries.md`
