# Doc drift directory membership noise gate (bwilt.1)

Command (from the repo root): `npx tsx scripts/doc-drift-directory-noise.ts`

- HEAD: `f3788d76f`; replay: last 200 **first-parent** commits of HEAD, each
  diffed against its first parent.
- Docs scanned: 1866 tracked `*.md`/`*.mdx` files of HEAD (git ls-files, not the
  indexed set).
- Cited directories (accepted `link` edges resolving to a directory): 232.
- Entity layer is a **TS/JS-only regex approximation** of the symbol-kind rule
  (other languages contribute no entity moves); `wide` =
  class|interface|enum|type, `tight` = class|interface|enum.
- File and subdir layers are identical in both variants; a move = one (commit,
  directory) pair with any layer firing.

## Summary

| Metric                                          | wide (class/interface/enum/type) | tight (class/interface/enum) |
| ----------------------------------------------- | -------------------------------- | ---------------------------- |
| Median cited dir: moves / 20 commits            | 0                                | 0                            |
| Median of dirs with ≥1 move: moves / 20 commits | 0.20                             | 0.20                         |
| p75 / p90 cited dir: moves / 20 commits         | 0.10 / 0.40                      | 0.10 / 0.30                  |
| Mean cited dir: moves / 20 commits              | 0.13                             | 0.11                         |
| Moves per 100 commits (all cited dirs)          | 148                              | 131                          |
| Total (commit, dir) moves                       | 296                              | 262                          |
| Cited dirs with ≥1 move                         | 71 / 232                         | 67 / 232                     |
| Moves with file layer firing                    | 205                              | 205                          |
| Moves with subdir layer firing                  | 23                               | 23                           |
| Moves with entity layer firing                  | 172                              | 104                          |

## Moves per directory (sorted by wide)

| Directory                                                                             | Citing sections | wide moves | wide / 20 cmt | tight moves | tight / 20 cmt |
| ------------------------------------------------------------------------------------- | --------------- | ---------- | ------------- | ----------- | -------------- |
| `tests/scripts`                                                                       | 5               | 28         | 2.80          | 26          | 2.60           |
| `src/core/contracts/types`                                                            | 3               | 17         | 1.70          | 14          | 1.40           |
| `tests/core/api/internal/ops`                                                         | 2               | 16         | 1.60          | 16          | 1.60           |
| `src/core/api/internal/ops`                                                           | 2               | 15         | 1.50          | 11          | 1.10           |
| `src/core/adapters/llama-server/pools`                                                | 1               | 12         | 1.20          | 9           | 0.90           |
| `tests/bootstrap`                                                                     | 10              | 12         | 1.20          | 12          | 1.20           |
| `src/cli/commands`                                                                    | 5               | 11         | 1.10          | 9           | 0.90           |
| `tests/cli/commands`                                                                  | 6               | 11         | 1.10          | 11          | 1.10           |
| `tests/core/adapters/llama-server/pools`                                              | 2               | 9          | 0.90          | 9           | 0.90           |
| `src/core/api/public/dto`                                                             | 6               | 8          | 0.80          | 7           | 0.70           |
| `docs/superpowers/plans`                                                              | 3               | 6          | 0.60          | 6           | 0.60           |
| `docs/superpowers/specs`                                                              | 5               | 6          | 0.60          | 6           | 0.60           |
| `src/bootstrap`                                                                       | 3               | 6          | 0.60          | 6           | 0.60           |
| `tests/core/api/internal/facades`                                                     | 1               | 6          | 0.60          | 6           | 0.60           |
| `src/core/adapters/filesystem`                                                        | 1               | 5          | 0.50          | 3           | 0.30           |
| `src/core/api`                                                                        | 5               | 5          | 0.50          | 0           | 0              |
| `tests/core/domains/ingest/pipeline`                                                  | 6               | 5          | 0.50          | 5           | 0.50           |
| `tests/mcp/resources/project`                                                         | 1               | 5          | 0.50          | 5           | 0.50           |
| `src/core/api/public`                                                                 | 2               | 4          | 0.40          | 2           | 0.20           |
| `src/core/contracts`                                                                  | 3               | 4          | 0.40          | 4           | 0.40           |
| `src/core/domains/maintenance/migration/database/migrations`                          | 1               | 4          | 0.40          | 4           | 0.40           |
| `tests/core/adapters/embeddings/llama-server`                                         | 1               | 4          | 0.40          | 4           | 0.40           |
| `tests/core/api`                                                                      | 6               | 4          | 0.40          | 4           | 0.40           |
| `tests/core/api/internal`                                                             | 1               | 4          | 0.40          | 4           | 0.40           |
| `tests/core/domains/maintenance/migration/database`                                   | 1               | 4          | 0.40          | 4           | 0.40           |
| `tests/core/domains/maintenance/registry`                                             | 3               | 4          | 0.40          | 4           | 0.40           |
| `harness/qwen/tea-rags/skills`                                                        | 1               | 3          | 0.30          | 3           | 0.30           |
| `src/core/adapters/duckdb`                                                            | 1               | 3          | 0.30          | 2           | 0.20           |
| `src/core/api/tools`                                                                  | 5               | 3          | 0.30          | 2           | 0.20           |
| `src/core/domains/language/ruby/resolver/strategies`                                  | 1               | 3          | 0.30          | 1           | 0.10           |
| `src/core/domains/language/ruby/walker`                                               | 1               | 3          | 0.30          | 3           | 0.30           |
| `src/core/domains/maintenance/registry`                                               | 2               | 3          | 0.30          | 3           | 0.30           |
| `tests/core/adapters/duckdb`                                                          | 5               | 3          | 0.30          | 3           | 0.30           |
| `tests/core/domains/language/ruby/resolver`                                           | 4               | 3          | 0.30          | 3           | 0.30           |
| `tests/core/domains/maintenance`                                                      | 2               | 3          | 0.30          | 3           | 0.30           |
| `.claude-plugin/tea-rags/skills`                                                      | 1               | 2          | 0.20          | 2           | 0.20           |
| `harness/codex/tea-rags/skills`                                                       | 2               | 2          | 0.20          | 2           | 0.20           |
| `harness/cursor/tea-rags/skills`                                                      | 2               | 2          | 0.20          | 2           | 0.20           |
| `harness/zcode/tea-rags/skills`                                                       | 1               | 2          | 0.20          | 2           | 0.20           |
| `plugins/tea-rags/skills`                                                             | 2               | 2          | 0.20          | 2           | 0.20           |
| `src/cli`                                                                             | 10              | 2          | 0.20          | 2           | 0.20           |
| `src/core/adapters/embeddings`                                                        | 1               | 2          | 0.20          | 0           | 0              |
| `src/core/adapters/embeddings/llama-server`                                           | 1               | 2          | 0.20          | 1           | 0.10           |
| `src/core/api/internal/facades`                                                       | 2               | 2          | 0.20          | 0           | 0              |
| `src/core/domains/ingest/pipeline`                                                    | 1               | 2          | 0.20          | 2           | 0.20           |
| `src/core/domains/language/ruby/resolver`                                             | 2               | 2          | 0.20          | 2           | 0.20           |
| `tests/cli`                                                                           | 3               | 2          | 0.20          | 2           | 0.20           |
| `tests/cli/index-progress`                                                            | 1               | 2          | 0.20          | 2           | 0.20           |
| `tests/core/adapters/duckdb/daemon`                                                   | 1               | 2          | 0.20          | 2           | 0.20           |
| `tests/core/adapters/llama-server/install`                                            | 1               | 2          | 0.20          | 2           | 0.20           |
| `tests/core/api/public`                                                               | 1               | 2          | 0.20          | 2           | 0.20           |
| `tests/core/domains/trajectory/codegraph`                                             | 5               | 2          | 0.20          | 2           | 0.20           |
| `website/docs/usage/advanced`                                                         | 1               | 2          | 0.20          | 2           | 0.20           |
| `harness/qwen`                                                                        | 5               | 1          | 0.10          | 1           | 0.10           |
| `harness/qwen/tea-rags/repair`                                                        | 1               | 1          | 0.10          | 1           | 0.10           |
| `harness/qwen/tea-rags/rules`                                                         | 1               | 1          | 0.10          | 1           | 0.10           |
| `plugins/tea-rags/skills/collections`                                                 | 1               | 1          | 0.10          | 1           | 0.10           |
| `src/core/api/internal/ops/diff-families`                                             | 1               | 1          | 0.10          | 0           | 0              |
| `src/core/domains/explore`                                                            | 2               | 1          | 0.10          | 1           | 0.10           |
| `src/core/domains/language/ruby/walker/shared`                                        | 2               | 1          | 0.10          | 1           | 0.10           |
| `src/core/domains/trajectory/codegraph`                                               | 3               | 1          | 0.10          | 1           | 0.10           |
| `tests/core/api/internal/ops/diff-families`                                           | 1               | 1          | 0.10          | 1           | 0.10           |
| `tests/core/api/internal/ops/review-sections`                                         | 1               | 1          | 0.10          | 1           | 0.10           |
| `tests/core/domains/explore`                                                          | 10              | 1          | 0.10          | 1           | 0.10           |
| `tests/core/domains/explore/working-tree`                                             | 1               | 1          | 0.10          | 1           | 0.10           |
| `tests/core/domains/ingest/infra`                                                     | 1               | 1          | 0.10          | 1           | 0.10           |
| `tests/core/domains/ingest/operations`                                                | 2               | 1          | 0.10          | 1           | 0.10           |
| `tests/core/domains/language/ruby/resolver/strategies`                                | 2               | 1          | 0.10          | 1           | 0.10           |
| `tests/core/domains/language/ruby/walker`                                             | 5               | 1          | 0.10          | 1           | 0.10           |
| `tests/mcp/resources`                                                                 | 1               | 1          | 0.10          | 1           | 0.10           |
| `website/docs/config/providers`                                                       | 3               | 1          | 0.10          | 1           | 0.10           |
| `.claude-plugin/dinopowers/skills`                                                    | 2               | 0          | 0             | 0           | 0              |
| `assets/icons`                                                                        | 4               | 0          | 0             | 0           | 0              |
| `benchmarks/lib`                                                                      | 2               | 0          | 0             | 0           | 0              |
| `docs/benchmarks/contextignore`                                                       | 2               | 0          | 0             | 0           | 0              |
| `docs/superpowers`                                                                    | 2               | 0          | 0             | 0           | 0              |
| `evals/swe-bench-lite`                                                                | 2               | 0          | 0             | 0           | 0              |
| `evals/swe-bench-lite/src/swe_lite_ab`                                                | 1               | 0          | 0             | 0           | 0              |
| `harness/codex`                                                                       | 7               | 0          | 0             | 0           | 0              |
| `harness/codex/tea-rags/repair`                                                       | 1               | 0          | 0             | 0           | 0              |
| `harness/codex/tea-rags/rules/references`                                             | 1               | 0          | 0             | 0           | 0              |
| `harness/codex/tea-rags/skills/tea-rags-core`                                         | 1               | 0          | 0             | 0           | 0              |
| `harness/cursor`                                                                      | 5               | 0          | 0             | 0           | 0              |
| `harness/cursor/tea-rags/references`                                                  | 1               | 0          | 0             | 0           | 0              |
| `harness/cursor/tea-rags/repair`                                                      | 1               | 0          | 0             | 0           | 0              |
| `harness/zcode`                                                                       | 4               | 0          | 0             | 0           | 0              |
| `harness/zcode/tea-rags/repair`                                                       | 1               | 0          | 0             | 0           | 0              |
| `harness/zcode/tea-rags/rules`                                                        | 1               | 0          | 0             | 0           | 0              |
| `native/tea-rags-rustc-driver`                                                        | 2               | 0          | 0             | 0           | 0              |
| `native/tea-rags-rustc-driver/vendor/serde-1.0.229/src/core`                          | 1               | 0          | 0             | 0           | 0              |
| `plugins/dinopowers`                                                                  | 14              | 0          | 0             | 0           | 0              |
| `plugins/tea-rags`                                                                    | 5               | 0          | 0             | 0           | 0              |
| `plugins/tea-rags-setup/skills/install`                                               | 1               | 0          | 0             | 0           | 0              |
| `plugins/tea-rags/repair`                                                             | 1               | 0          | 0             | 0           | 0              |
| `plugins/tea-rags/rules`                                                              | 1               | 0          | 0             | 0           | 0              |
| `plugins/tea-rags/rules/guides`                                                       | 3               | 0          | 0             | 0           | 0              |
| `research/gruntworx-full39-codex-2026-10-30/A/answers`                                | 1               | 0          | 0             | 0           | 0              |
| `research/gruntworx-full39-codex-2026-10-30/B/answers`                                | 1               | 0          | 0             | 0           | 0              |
| `research/gruntworx-full39-codex-2026-10-30/proofs`                                   | 1               | 0          | 0             | 0           | 0              |
| `research/gruntworx-full39-codex-2026-10-30/repro`                                    | 1               | 0          | 0             | 0           | 0              |
| `research/gruntworx-full39-codex61-2026-10-30`                                        | 1               | 0          | 0             | 0           | 0              |
| `research/gruntworx-full39-codex61-2026-10-30/A/answers`                              | 1               | 0          | 0             | 0           | 0              |
| `research/gruntworx-full39-codex61-2026-10-30/B/answers`                              | 1               | 0          | 0             | 0           | 0              |
| `research/recovered-swe-rebench-2026-10-30/tree/evals/agent-nav-ab`                   | 1               | 0          | 0             | 0           | 0              |
| `research/recovered-swe-rebench-2026-10-30/tree/evals/swe-bench-lite/src/swe_lite_ab` | 2               | 0          | 0             | 0           | 0              |
| `scripts/harness`                                                                     | 1               | 0          | 0             | 0           | 0              |
| `scripts/py-oracle`                                                                   | 2               | 0          | 0             | 0           | 0              |
| `scripts/spikes`                                                                      | 4               | 0          | 0             | 0           | 0              |
| `src/bootstrap/config`                                                                | 7               | 0          | 0             | 0           | 0              |
| `src/cli/index-progress`                                                              | 4               | 0          | 0             | 0           | 0              |
| `src/cli/prime`                                                                       | 6               | 0          | 0             | 0           | 0              |
| `src/cli/update-check`                                                                | 5               | 0          | 0             | 0           | 0              |
| `src/core`                                                                            | 16              | 0          | 0             | 0           | 0              |
| `src/core/adapters`                                                                   | 3               | 0          | 0             | 0           | 0              |
| `src/core/adapters/duckdb/daemon`                                                     | 1               | 0          | 0             | 0           | 0              |
| `src/core/adapters/kev`                                                               | 2               | 0          | 0             | 0           | 0              |
| `src/core/adapters/native-assets`                                                     | 1               | 0          | 0             | 0           | 0              |
| `src/core/adapters/qdrant`                                                            | 4               | 0          | 0             | 0           | 0              |
| `src/core/adapters/qdrant/embedded`                                                   | 3               | 0          | 0             | 0           | 0              |
| `src/core/adapters/vcs`                                                               | 1               | 0          | 0             | 0           | 0              |
| `src/core/api/internal/composite-presets`                                             | 1               | 0          | 0             | 0           | 0              |
| `src/core/api/internal/infra`                                                         | 1               | 0          | 0             | 0           | 0              |
| `src/core/domains`                                                                    | 3               | 0          | 0             | 0           | 0              |
| `src/core/domains/explore/naming-lexicon`                                             | 1               | 0          | 0             | 0           | 0              |
| `src/core/domains/ingest`                                                             | 18              | 0          | 0             | 0           | 0              |
| `src/core/domains/ingest/pipeline/chunker`                                            | 1               | 0          | 0             | 0           | 0              |
| `src/core/domains/ingest/pipeline/chunker/hooks`                                      | 5               | 0          | 0             | 0           | 0              |
| `src/core/domains/ingest/pipeline/chunker/infra`                                      | 1               | 0          | 0             | 0           | 0              |
| `src/core/domains/ingest/pipeline/enrichment`                                         | 8               | 0          | 0             | 0           | 0              |
| `src/core/domains/ingest/sync`                                                        | 1               | 0          | 0             | 0           | 0              |
| `src/core/domains/language`                                                           | 25              | 0          | 0             | 0           | 0              |
| `src/core/domains/language/capability`                                                | 1               | 0          | 0             | 0           | 0              |
| `src/core/domains/language/javascript/walker`                                         | 1               | 0          | 0             | 0           | 0              |
| `src/core/domains/language/kernel`                                                    | 13              | 0          | 0             | 0           | 0              |
| `src/core/domains/language/python`                                                    | 5               | 0          | 0             | 0           | 0              |
| `src/core/domains/language/python/resolver`                                           | 4               | 0          | 0             | 0           | 0              |
| `src/core/domains/language/python/resolver/dispatch`                                  | 1               | 0          | 0             | 0           | 0              |
| `src/core/domains/language/python/vocabulary`                                         | 4               | 0          | 0             | 0           | 0              |
| `src/core/domains/language/python/vocabulary/frameworks`                              | 2               | 0          | 0             | 0           | 0              |
| `src/core/domains/language/python/walker`                                             | 3               | 0          | 0             | 0           | 0              |
| `src/core/domains/language/python/walker/passes`                                      | 3               | 0          | 0             | 0           | 0              |
| `src/core/domains/language/ruby`                                                      | 4               | 0          | 0             | 0           | 0              |
| `src/core/domains/language/ruby/chunking`                                             | 2               | 0          | 0             | 0           | 0              |
| `src/core/domains/language/ruby/dsl`                                                  | 2               | 0          | 0             | 0           | 0              |
| `src/core/domains/language/ruby/walker/structured`                                    | 3               | 0          | 0             | 0           | 0              |
| `src/core/domains/language/swift/vocabulary`                                          | 1               | 0          | 0             | 0           | 0              |
| `src/core/domains/language/typescript/chunking`                                       | 3               | 0          | 0             | 0           | 0              |
| `src/core/domains/language/typescript/resolver`                                       | 3               | 0          | 0             | 0           | 0              |
| `src/core/domains/language/typescript/walker`                                         | 1               | 0          | 0             | 0           | 0              |
| `src/core/domains/maintenance`                                                        | 1               | 0          | 0             | 0           | 0              |
| `src/core/domains/maintenance/drift`                                                  | 2               | 0          | 0             | 0           | 0              |
| `src/core/domains/maintenance/footprint`                                              | 1               | 0          | 0             | 0           | 0              |
| `src/core/domains/maintenance/freshness`                                              | 1               | 0          | 0             | 0           | 0              |
| `src/core/domains/maintenance/migration`                                              | 3               | 0          | 0             | 0           | 0              |
| `src/core/domains/maintenance/migration/adapters`                                     | 1               | 0          | 0             | 0           | 0              |
| `src/core/domains/trajectory`                                                         | 4               | 0          | 0             | 0           | 0              |
| `src/core/domains/trajectory/codegraph/residual`                                      | 1               | 0          | 0             | 0           | 0              |
| `src/core/domains/trajectory/codegraph/symbols`                                       | 2               | 0          | 0             | 0           | 0              |
| `src/core/domains/trajectory/codegraph/symbols/boundary-diagnostics`                  | 1               | 0          | 0             | 0           | 0              |
| `src/core/domains/trajectory/codegraph/symbols/filter-presets`                        | 2               | 0          | 0             | 0           | 0              |
| `src/core/domains/trajectory/codegraph/symbols/rerank/presets`                        | 1               | 0          | 0             | 0           | 0              |
| `src/core/domains/trajectory/codegraph/symbols/resolvers`                             | 2               | 0          | 0             | 0           | 0              |
| `src/core/domains/trajectory/composite/filter-presets`                                | 2               | 0          | 0             | 0           | 0              |
| `src/core/domains/trajectory/git`                                                     | 3               | 0          | 0             | 0           | 0              |
| `src/core/domains/trajectory/git/filter-presets`                                      | 1               | 0          | 0             | 0           | 0              |
| `src/core/domains/trajectory/git/infra`                                               | 1               | 0          | 0             | 0           | 0              |
| `src/core/domains/trajectory/git/infra/churn-walk`                                    | 1               | 0          | 0             | 0           | 0              |
| `src/core/domains/trajectory/git/infra/metrics`                                       | 2               | 0          | 0             | 0           | 0              |
| `src/core/domains/trajectory/git/rerank/derived-signals`                              | 2               | 0          | 0             | 0           | 0              |
| `src/core/domains/trajectory/git/rerank/presets`                                      | 2               | 0          | 0             | 0           | 0              |
| `src/core/domains/trajectory/static`                                                  | 1               | 0          | 0             | 0           | 0              |
| `src/core/domains/trajectory/static/filter-presets`                                   | 1               | 0          | 0             | 0           | 0              |
| `src/core/domains/trajectory/static/rerank/presets`                                   | 1               | 0          | 0             | 0           | 0              |
| `src/core/primitives`                                                                 | 1               | 0          | 0             | 0           | 0              |
| `src/core/primitives/paths/file-classification`                                       | 2               | 0          | 0             | 0           | 0              |
| `src/mcp`                                                                             | 6               | 0          | 0             | 0           | 0              |
| `src/mcp/prompts`                                                                     | 1               | 0          | 0             | 0           | 0              |
| `src/mcp/resources`                                                                   | 5               | 0          | 0             | 0           | 0              |
| `src/mcp/resources/generated`                                                         | 1               | 0          | 0             | 0           | 0              |
| `src/mcp/resources/project`                                                           | 3               | 0          | 0             | 0           | 0              |
| `tests/cli/plugin-sync`                                                               | 1               | 0          | 0             | 0           | 0              |
| `tests/cli/prime`                                                                     | 1               | 0          | 0             | 0           | 0              |
| `tests/cli/update-check`                                                              | 1               | 0          | 0             | 0           | 0              |
| `tests/core`                                                                          | 4               | 0          | 0             | 0           | 0              |
| `tests/core/adapters/embeddings`                                                      | 1               | 0          | 0             | 0           | 0              |
| `tests/core/adapters/embeddings/onnx`                                                 | 1               | 0          | 0             | 0           | 0              |
| `tests/core/adapters/qdrant`                                                          | 7               | 0          | 0             | 0           | 0              |
| `tests/core/adapters/qdrant/embedded`                                                 | 1               | 0          | 0             | 0           | 0              |
| `tests/core/adapters/vcs/git`                                                         | 1               | 0          | 0             | 0           | 0              |
| `tests/core/adapters/vcs/git/git-cli`                                                 | 2               | 0          | 0             | 0           | 0              |
| `tests/core/contracts`                                                                | 2               | 0          | 0             | 0           | 0              |
| `tests/core/domains/explore/naming-lexicon`                                           | 2               | 0          | 0             | 0           | 0              |
| `tests/core/domains/explore/strategies`                                               | 2               | 0          | 0             | 0           | 0              |
| `tests/core/domains/ingest`                                                           | 10              | 0          | 0             | 0           | 0              |
| `tests/core/domains/ingest/pipeline/chunker`                                          | 5               | 0          | 0             | 0           | 0              |
| `tests/core/domains/ingest/pipeline/chunker/extraction`                               | 2               | 0          | 0             | 0           | 0              |
| `tests/core/domains/ingest/pipeline/chunker/infra`                                    | 1               | 0          | 0             | 0           | 0              |
| `tests/core/domains/ingest/pipeline/enrichment`                                       | 7               | 0          | 0             | 0           | 0              |
| `tests/core/domains/ingest/pipeline/infra`                                            | 2               | 0          | 0             | 0           | 0              |
| `tests/core/domains/language`                                                         | 11              | 0          | 0             | 0           | 0              |
| `tests/core/domains/language/capability`                                              | 2               | 0          | 0             | 0           | 0              |
| `tests/core/domains/language/kernel`                                                  | 1               | 0          | 0             | 0           | 0              |
| `tests/core/domains/language/materialization`                                         | 2               | 0          | 0             | 0           | 0              |
| `tests/core/domains/language/python`                                                  | 1               | 0          | 0             | 0           | 0              |
| `tests/core/domains/language/python/resolver`                                         | 1               | 0          | 0             | 0           | 0              |
| `tests/core/domains/language/python/resolver/dispatch`                                | 1               | 0          | 0             | 0           | 0              |
| `tests/core/domains/language/python/walker`                                           | 1               | 0          | 0             | 0           | 0              |
| `tests/core/domains/language/ruby`                                                    | 1               | 0          | 0             | 0           | 0              |
| `tests/core/domains/language/ruby/dsl`                                                | 2               | 0          | 0             | 0           | 0              |
| `tests/core/domains/language/rust/chunking`                                           | 1               | 0          | 0             | 0           | 0              |
| `tests/core/domains/language/typescript`                                              | 1               | 0          | 0             | 0           | 0              |
| `tests/core/domains/language/typescript/resolver`                                     | 3               | 0          | 0             | 0           | 0              |
| `tests/core/domains/maintenance/drift`                                                | 2               | 0          | 0             | 0           | 0              |
| `tests/core/domains/maintenance/migration`                                            | 3               | 0          | 0             | 0           | 0              |
| `tests/core/domains/trajectory`                                                       | 2               | 0          | 0             | 0           | 0              |
| `tests/core/domains/trajectory/codegraph/symbols`                                     | 9               | 0          | 0             | 0           | 0              |
| `tests/core/domains/trajectory/codegraph/symbols/path-tracing`                        | 1               | 0          | 0             | 0           | 0              |
| `tests/core/domains/trajectory/codegraph/symbols/rerank/derived-signals`              | 1               | 0          | 0             | 0           | 0              |
| `tests/core/domains/trajectory/git`                                                   | 3               | 0          | 0             | 0           | 0              |
| `tests/core/domains/trajectory/git/infra`                                             | 2               | 0          | 0             | 0           | 0              |
| `tests/core/domains/trajectory/git/rerank/derived-signals`                            | 1               | 0          | 0             | 0           | 0              |
| `tests/core/domains/trajectory/git/stats`                                             | 1               | 0          | 0             | 0           | 0              |
| `tests/hooks`                                                                         | 3               | 0          | 0             | 0           | 0              |
| `tests/integration`                                                                   | 1               | 0          | 0             | 0           | 0              |
| `tests/plugins`                                                                       | 1               | 0          | 0             | 0           | 0              |
| `tests/plugins/tea-rags-setup`                                                        | 1               | 0          | 0             | 0           | 0              |
| `website/docs`                                                                        | 9               | 0          | 0             | 0           | 0              |
| `website/docs/agent-integration`                                                      | 2               | 0          | 0             | 0           | 0              |
| `website/docs/agent-integration/agentic-data-driven-engineering`                      | 1               | 0          | 0             | 0           | 0              |
| `website/docs/agent-integration/deep-codebase-analysis`                               | 1               | 0          | 0             | 0           | 0              |
| `website/docs/agent-integration/search-strategies`                                    | 2               | 0          | 0             | 0           | 0              |
| `website/docs/usage/skills`                                                           | 9               | 0          | 0             | 0           | 0              |

## 10 sampled moves (wide, seed 1)

| Commit      | Subject                                                                                                                                   | Directory                              | Layers | Changes                                                                                                                                                                                                                                                                        |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `286cb513b` | Merge branch 'worktree-agent-a58c0424f1b34ecb5' into worktree-tea-rags-collections                                                        | `src/core/api/public/dto`              | entity | +DocDriftChangedTarget (doc-drift.ts)                                                                                                                                                                                                                                          |
| `e90099b72` | feat(cli): tea-rags projects groups lists project groups (v7yya)                                                                          | `src/cli/commands`                     | entity | +GroupsArgs (projects.ts)                                                                                                                                                                                                                                                      |
| `e1dca0979` | Merge branch 'worktree-agent-a3266a1b5dba76213' (bp46g.3/.4/.12)                                                                          | `src/core/api/internal/facades`        | entity | +SubCollectionRoute (graph-facade.ts)                                                                                                                                                                                                                                          |
| `bb74367a5` | Merge branch 'worktree-fl2q-collections-part2': sub-collections — collections.yml, routing, child entries, cascade, catalog (fl2q part 2) | `src/core/adapters/filesystem`         | entity | +CollectionContentType (project-config-dir.ts), +CollectionDeclaration (project-config-dir.ts), +CollectionsConfig (project-config-dir.ts), +ProjectConfigEnv (project-config-dir.ts), +ProjectConfigSource (project-config-dir.ts)                                            |
| `f018eae12` | feat(cli): tea-rags collections suggest\|add\|remove\|list (ghdvs)                                                                        | `tests/cli/commands`                   | file   | A collections.test.ts                                                                                                                                                                                                                                                          |
| `7abe18383` | chore(cli): merge Task 8 llama-server ensure and sleeping status (lfs8e.9)                                                                | `src/core/adapters/llama-server/pools` | entity | +LlamaServerPoolProvisionerDeps (production-deps.ts), +LlamaServerPoolProvisionEvent (production-deps.ts)                                                                                                                                                                      |
| `496de4c76` | feat(plugins): tea-rags:collections skill + wizard Collections step (ghdvs)                                                               | `harness/cursor/tea-rags/skills`       | subdir | +dir collections                                                                                                                                                                                                                                                               |
| `8d193b2e2` | Merge branch 'worktree-agent-a734c4e418ccd71c6' (bp46g.6/.7/.10/.11)                                                                      | `src/core/api/internal/facades`        | entity | +DeclaredCollectionsReader (explore-facade.ts), +SearchTargetInput (explore-facade.ts), +SearchTargetResolution (explore-facade.ts)                                                                                                                                            |
| `4930812d4` | Merge branch 'worktree-fl2q-collections-spec': project config dir, run-mode precedence, tea-rags init (fl2q part 1)                       | `src/bootstrap`                        | entity | -AmbientEnvRole (effective-index-env-snapshot.ts), -AmbientEnvRole (factory.ts), -AmbientEnvRole (project-ingest-factory.ts), +ProjectEnvMode (project-ingest-factory.ts), +IndexRunEnvOptions (project-ingest-factory.ts), +IndexRunEnvResolution (project-ingest-factory.ts) |
| `8d193b2e2` | Merge branch 'worktree-agent-a734c4e418ccd71c6' (bp46g.6/.7/.10/.11)                                                                      | `src/cli/commands`                     | entity | +RegistryLookup (resolve-codegraph-residual.ts), +ResidualProjectConfig (resolve-codegraph-residual.ts), +ResidualTarget (resolve-codegraph-residual.ts)                                                                                                                       |

## 10 sampled moves (tight, seed 1)

| Commit      | Subject                                                                                                                                   | Directory                                     | Layers      | Changes                                                                                                                                                                                               |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- | ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `2b1f89020` | Merge branch 'worktree-agent-a9d1a00239fbfc21a' (ay678)                                                                                   | `tests/core/adapters/embeddings/llama-server` | file        | A managed-status-probe.test.ts                                                                                                                                                                        |
| `b0b2e9060` | Merge branch 'worktree-agent-a1cdeb806cc145132' (kv08a T1 storage)                                                                        | `tests/core/adapters/duckdb/daemon`           | file        | A doc-reference-ops.test.ts                                                                                                                                                                           |
| `4930812d4` | Merge branch 'worktree-fl2q-collections-spec': project config dir, run-mode precedence, tea-rags init (fl2q part 1)                       | `src/cli/commands`                            | file+entity | A init.ts, +InitArgs (init.ts)                                                                                                                                                                        |
| `8d193b2e2` | Merge branch 'worktree-agent-a734c4e418ccd71c6' (bp46g.6/.7/.10/.11)                                                                      | `tests/core/api/internal`                     | file        | A collection-resolver-orphans.test.ts                                                                                                                                                                 |
| `bb74367a5` | Merge branch 'worktree-fl2q-collections-part2': sub-collections — collections.yml, routing, child entries, cascade, catalog (fl2q part 2) | `tests/core/api/public`                       | file        | A project-format-collections.test.ts                                                                                                                                                                  |
| `496de4c76` | feat(plugins): tea-rags:collections skill + wizard Collections step (ghdvs)                                                               | `harness/qwen/tea-rags/skills`                | subdir      | +dir collections                                                                                                                                                                                      |
| `9b4134d62` | perf(trajectory): doc references re-extract only docs a symbol delta touches (2ni6t)                                                      | `src/core/contracts/types`                    | entity      | +DocResolutionKeyDigest (codegraph-storage.ts), +DocResolutionKeyRow (codegraph-storage.ts)                                                                                                           |
| `ccbe13659` | feat(contracts): federated search targets and project group lookup (a9b3)                                                                 | `src/core/contracts/types`                    | file+entity | A federated-search.ts, +FederatedSearchTarget (federated-search.ts), +FederatedTargetDegradation (federated-search.ts), +FederatedTargetSkip (federated-search.ts), +ProjectGroupLookup (registry.ts) |
| `8d193b2e2` | Merge branch 'worktree-agent-a734c4e418ccd71c6' (bp46g.6/.7/.10/.11)                                                                      | `src/cli/commands`                            | entity      | +ResidualTarget (resolve-codegraph-residual.ts)                                                                                                                                                       |
| `0fc6ef9f4` | Merge branch 'worktree-agent-a41f7dde88a9f2248' (bp46g.2/.8)                                                                              | `tests/core/api/public`                       | file        | A collection-identity-drift-format.test.ts                                                                                                                                                            |
