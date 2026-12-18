# kv08a.1 spike — doc→code edge yield, precision, PPR expansion

Gate spike for epic `tea-rags-mcp-kv08a` (associative retrieval layer over doc
sections). Offline and read-only: no `src/` change, no reindex. Run 2026-12-18
on main `4a6599f00`.

Harness:

- `scripts/kv08a-doc-edges.ts` — `extract` / `sample` / `score`
- `scripts/lib/kv08a/doc-sections.ts` — reader
- `scripts/lib/kv08a/ppr.ts` — Personalized PageRank
- `scripts/kv08a-ppr-eval.ts` — held-out recall eval

Proprietary taxdome per-row data lives outside the repo in
`tea-rags-research/kv08a-spike-2026-12-18/taxdome/`. Only aggregates are
committed here.

## Corpora

| Corpus             | Doc files / sections | Source                                |
| ------------------ | -------------------- | ------------------------------------- |
| taxdome            | 1737 / 11770         | index, all markdown                   |
| tea-rags           | 776 / 8790           | index                                 |
| bench-graphql-ruby | 125 / 1113           | from disk — its index excludes `*.md` |

## Yield — share of docs with ≥1 doc→code edge

| Corpus       | Files | Sections |
| ------------ | ----- | -------- |
| taxdome      | 25.0% | 31.0%    |
| tea-rags     | 75.6% | 50.9%    |
| graphql-ruby | 76.0% | 43.0%    |

The misses cluster by genre, which was the secondary read the gate asked for.

- **Analyst-written process docs** (taxdome `.domain_context/domain_docs`, 1140
  files) have dense doc→doc links but almost no doc→code edges: 0.6% of files.
  That one genre is why taxdome lands at 25%.
- **Code-adjacent genres** sit between 82% and 100% of files. These are
  `app/services`, `docs`, navigators, plans/specs and API guides.

Yield is a lower bound. Fenced code blocks are separate chunks and are not
scanned for mentions.

## Precision — 120 hand-labelled edges per corpus, stratified

| Stratum                 | taxdome     | tea-rags    | graphql-ruby |
| ----------------------- | ----------- | ----------- | ------------ |
| link (any)              | 58/58       | 46/47       | 1/2          |
| symbol \| exact         | 20/26 (77%) | 49/50 (98%) | 26/26 (100%) |
| symbol \| unique-name   | 13/19 (68%) | 7/13 (54%)  | 54/66 (82%)  |
| symbol \| ambiguous     | 5/16 (31%)  | 1/8 (12%)   | 9/21 (43%)   |
| doc→code, pool-weighted | ≈62–65%     | ≈81%        | ≈78%         |

Links are near-perfect. Short-name symbol resolution is not usable without
context gates. The false positives fall into the same few patterns in every
corpus:

- **Schema vocabulary.** A DB column, table, enum value or metric/payload field
  name resolves to a same-named method or association.
- **Wrong owner among same-named candidates.** The resolver ignores the receiver
  or qualifier and the doc's own domain directory.
- **Doc-local or example identifiers.** Prototype-local code, a guide's
  user-land example types and SDL types resolve to library classes. This defeats
  even `exact` on taxdome prototype docs.
- **Non-code names.** Tool names, event names, feature flags and external SDK
  methods resolve to local code.
- **Historic APIs.** Old CHANGELOG mentions resolve to the modern class of the
  same name.

## PPR expansion — held-out doc→doc links

Setup:

- n = 300 per corpus, seed 1.
- Damping 0.85.
- Seeds are the cosine top-10.
- The query vector is the section's stored vector. llama-server was not
  reachable from the eval run.

| r@10     | Baseline | All edges | No kNN | No link edges                   |
| -------- | -------- | --------- | ------ | ------------------------------- |
| taxdome  | 0.117    | 0.363     | 0.470  | 0.157 (Δ +0.040 [0.013, 0.070]) |
| tea-rags | 0.160    | 0.237     | 0.293  | 0.180 (Δ +0.020 [0.000, 0.043]) |

The large gain comes from the remaining link graph, which is the same edge kind
as the one held out, so it overstates what the new edges add. The fair number
for the non-link edges is the _No link edges_ column: +0.02 to +0.04 r@10.

- **kNN.** At cos ≥ 0.8 it hurts on both corpora. At ≥ 0.95 it is roughly
  neutral.
- **Shared-code edges.** No measurable contribution.
- **Hierarchy edges.** Marginal.

## Verdict against the gate

The result falls in the "in between" band, and the split is by genre:

- yield ≥ 80% holds only for code-adjacent docs;
- precision is acceptable only for links and fully qualified symbols;
- the associative graph (kNN, hierarchy, shared code under PPR) adds +0.02–0.04
  r@10 beyond the links that already exist.

What survives:

- **Payoff (1), cross-collection ordering.** Already solved by RRF in fl2q
  federation; it does not need this layer.
- **Payoffs (2) and (3), doc rot and code↔doc navigation.** These are carried by
  the high-precision subset alone: explicit links plus qualified symbol
  mentions. That subset also surfaced real doc rot in tea-rags: 4694 dead path
  mentions.
- **Payoff (4), EggVolution ranking.** Not supported by this data. PPR's value
  here came only from the link graph.

Recommendation: narrow the epic to a doc→code edge primitive with two parts.

- **What to keep.** Explicit links plus symbol mentions that are qualified
  (`A::B`, `Class#m`, `Class.m`) or that pass context gates: receiver match,
  doc-subtree locality, same-language section, schema-vocabulary rejection and
  tool-name rejection.
- **What to build on it.** The doc-rot flag (ltqx3) and code↔doc navigation.

Drop PPR, kNN association and the four-edge graph.
