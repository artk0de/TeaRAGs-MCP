# Triggers as patterns, replayed over history

Date: 2026-12-24. A trigger may now be `regex: '<pattern>'`. For every trigger
whose text depends on a variable, type or method name, a pattern was replayed
with `../2026-12-24-triggers/repro/scripts/replay.mjs` (it reads both forms; the
method is in the README there) and its `unchecked` rows compared with those of
the plain strings. Each new row was judged on its line, and on the code around
it where the line did not settle it.

| Commits              | Rows before | Rows after | Commits with a row before | After |
| -------------------- | ----------- | ---------- | ------------------------- | ----- |
| last 3000            | 161         | 167        | 132                       | 135   |
| the 1677 before them | 192         | 195        | 125                       | 125   |
| all 4677             | 353         | 362        | 257                       | 260   |

No row was lost.

## Converted

| Recipe                                    | Before | After | New rows                                                                           |
| ----------------------------------------- | ------ | ----- | ---------------------------------------------------------------------------------- |
| `language/look-up-symbol-in-own-language` | 17     | 22    | 5 bare lookups by `boundType`, `head`, `typeName`, `className`, `callee`; all real |
| `testing/test-speed-without-a-stopwatch`  | 13     | 15    | 2 limits on `Date.now() - again`; both real                                        |
| `ingest/enrichment/write-signal-payload`  | 5      | 6     | 1 `batchSetPayload(coll, …)` in the backfiller; real                               |
| `config/apply-project-settings`           | 2      | 3     | 1 `replayRegistryEnv(registryEntry?.env …)` in an early `prime`; real              |

## Tried and left as strings

| Recipe                                        | New rows | Why                                                                             |
| --------------------------------------------- | -------- | ------------------------------------------------------------------------------- |
| `processes/check-process-is-alive`            | 0        | history has `pid` only                                                          |
| `maintenance/suggest-reindex-command`         | 0        | neither form fires                                                              |
| `trajectory/git/count-authors-by-identity`    | 0        | same rows                                                                       |
| `collections/collection-of-a-path`            | 4        | all mint a new name, where the hash is right                                    |
| `storage/write-file-atomically`               | 8        | all already carry a pid or a random part                                        |
| `language/key-record-by-source-identifier`    | 9–28     | mostly keys like `Class#method`, or no source names at all                      |
| `language/attribute-call-to-chunk`            | 1        | compares test ranges, not calls                                                 |
| `collections/read-registered-qdrant-backend`  | 1        | reads the configuration, not a registry entry                                   |
| `config/apply-project-settings`, any argument | 5        | one real row, kept by the narrower pattern above; four are the resolver itself  |
| `ingest/chunking/split-oversized-chunk`       | 1–14     | the engine that owns the cut; one YAML splitter that could be judged either way |
| `adapters/duckdb/group-writes-in-transaction` | 11       | the session's own `BEGIN`                                                       |
| `adapters/qdrant/count-chunks`                | 24       | any `count - 1`                                                                 |
| `trajectory/codegraph/key-by-file-and-symbol` | 1        | the query asks for one path per id on purpose                                   |
| `trajectory/git/read-history-clock`           | 1        | not a history clock                                                             |

A pattern paid off in 4 recipes. For a new trigger the plain string stays the
first choice.
