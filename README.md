<p align="center">
  <a href="https://artk0de.github.io/TeaRAGs-MCP/">
    <img src="public/logo-readme.png" alt="TeaRAGs logo" width="540">
  </a>
</p>

<h1 align="center">TeaRAGs 🦖🍵</h1>

<p align="center">
  <strong>Codebase Intelligence layer for AI coding agents</strong><br>
  <sub>Trajectory Enrichment-Aware RAG · served over MCP · local by default</sub>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/tea-rags"><img src="https://img.shields.io/npm/v/tea-rags?logo=npm&color=d4af37" alt="npm version"></a>
  <a href="https://www.npmjs.com/package/tea-rags"><img src="https://img.shields.io/npm/dm/tea-rags?logo=npm&color=d4af37" alt="npm downloads"></a>
  <a href="https://github.com/artk0de/TeaRAGs-MCP/actions/workflows/ci.yml"><img src="https://github.com/artk0de/TeaRAGs-MCP/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://codecov.io/gh/artk0de/TeaRAGs-MCP"><img src="https://codecov.io/gh/artk0de/TeaRAGs-MCP/graph/badge.svg?token=BU255N03YF" alt="codecov"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-d4af37" alt="MIT license"></a>
  <a href="https://mcprush.com/to/tea-rags-mcp?ref=badge"><img src="https://mcprush.com/badge/tea-rags-mcp/score.svg" alt="Tea Rags MCP on mcprush"></a>
</p>

---

**🧠 Your codebase grows faster than your team can understand it.**

Even experienced developers know only parts of a large system. AI agents face
the same problem: finding similar code is easier than knowing whether it is a
good example or what a change might affect.

**📈 Small project? It won't stay small.** Once agents write the code, it piles
up fast. In telemetry from 10,000+ developers, those on teams with high AI
adoption merged 98% more pull requests, and the average pull request grew 154%
larger
([Faros AI, 2025](https://243608892.fs1.hubspotusercontent-na2.net/hubfs/243608892/AI_Engineering_Impact_Report_July_2025_Faros_AI.pdf)).
If you think your repository is too small to need a code index, you are probably
wrong — see [the FAQ](#-faq).

**🔬 TeaRAGs is a microscope for your codebase.** It gives coding agents
semantic search, a code graph, Git history, and architecture and naming signals
over MCP — helping them find relevant code, investigate risks, and prepare
changes for review. Fully local by default; cloud embeddings are optional.

## 🚀 Quick Start

We recommend Node.js 24+. Two ways to run embeddings locally:

**⚡ Recommended — llama-server, for performance.** TeaRAGs installs a pinned
llama.cpp build, downloads the code-embedding model and runs a pool of instances
that sleeps when idle. Measured at about 3× Ollama's throughput on a discrete
GPU and 1.7× on Apple Silicon
([benchmarks](https://artk0de.github.io/TeaRAGs-MCP/config/providers/llama-server-benchmarks)).

```bash
npm install -g tea-rags
LLAMA_SERVER_MANAGED=true EMBEDDING_MODEL=nomic-ai/CodeRankEmbed \
  tea-rags index-codebase /path/to/repo --name myrepo
tea-rags prime /path/to/repo
```

The first index records both settings for the project, so later runs need only
`--project myrepo`.

**🦙 Simplest — Ollama.** One app to install, nothing to manage. With
[Ollama](https://ollama.com) installed:

```bash
npm install -g tea-rags
ollama pull unclemusclez/jina-embeddings-v2-base-code:latest
tea-rags index-codebase /path/to/repo --name myrepo
tea-rags prime /path/to/repo
```

[Connect your agent](#-installation): setup instructions for Claude Code, Codex,
Cursor, ZCode, and other MCP clients are below. Qdrant downloads and starts
automatically on first use. For cloud embeddings or an alternative local
provider, see the
[installation guide](https://artk0de.github.io/TeaRAGs-MCP/quickstart/installation).

**Try this first.** Paste the prompt into your connected agent and replace the
bracketed text with a task from your project.

```text
I need to [describe a small change]. Use TeaRAGs to find up to two
implementations I could reuse. For each, show the file and symbol,
who calls it, and what its change and fix history suggests.
Recommend where to start and explain what you would verify before editing.
```

## 🔬 A closer look

Even experienced developers know a system unevenly: their own modules well,
neighboring ones less well, and the rest only in broad strokes. Much of a
project's established practice lives in the code itself. Every change means
rebuilding context: finding the implementation, tracing dependencies, comparing
approaches, studying past fixes, and finding people who know the area.

Even human review can miss the problem. Code may look reasonable locally while
introducing an unwanted dependency, duplicating an existing mechanism, or
repeating a fragile approach. AI coding agents face the same limitation: finding
similar code is much easier than knowing whether to use it as a model.

**🔬 TeaRAGs is a microscope for your codebase, helping your agent examine it
from different angles.** This local **Codebase Intelligence layer**, queried
over MCP, combines semantic and graph indexes with Git history: what code does,
how it connects, how it has changed, where risks concentrate, and who knows it
best. Architecture detectors and project vocabulary analysis help surface
structural problems and inconsistencies that are easy to miss when reading
isolated files.

**🔍 Search by meaning, then navigate by relationships.**
[Semantic indexing](https://arxiv.org/abs/1909.09436) helps locate
implementations from a description of the task, even before you know method
names or the project's terminology.
[Graph indexing](https://docs.joern.io/code-property-graph/) lets you
investigate structural relationships: who calls the code, which dependencies
surround it, and which components execution passes through.

TeaRAGs retains the benefits of both approaches. An agent can start with a
natural-language question, find the relevant code, and follow its connections.
Git signals add another perspective: how that code has evolved and where to
exercise caution.

These signals are inferred from observed code and change history. They help
agents investigate established practices and make decisions; explicit team rules
and agent instructions retain priority.

This removes much of the routine investigation. Instead of searching through
files one after another, the agent gets the symbols, relationships, and evidence
needed for a specific question. Developers have fewer details to keep in their
heads, fewer search steps to direct manually, and less information to assemble
by hand.

The benefits extend beyond search:

- **🎯 Better-informed decisions.** Fix history, dependencies, and potential
  impact help agents choose an implementation, assess risk, and decide how much
  verification a change needs.
- **👥 More targeted review.** Authorship and ownership analysis help
  automatically identify reviewer candidates familiar with the affected code and
  highlight areas that need their attention.
- **📉 Less unnecessary context.** Reading the relevant symbols and
  relationships reduces input tokens and intermediate search steps. Compact,
  relevant context leaves fewer distractions. This aligns with
  [context rot research](https://www.trychroma.com/research/context-rot), which
  shows declining model reliability as context grows, and may make tasks easier
  for less capable models.
- **♻️ More purposeful refactoring.** Detectors help locate structural problems
  and decide where to invest effort. Better structure can reduce the
  investigation and cost of subsequent changes, paying back the initial
  investment.

**🧩 Especially useful for less capable models.** In our observations, giving
these models more relevant code and explicit relationships helps them make
better use of their capabilities. Frontier models often produce comparable code
quality with or without TeaRAGs; for them, the benefit is more about the time
spent finding and assembling context. Semantic search has generally saved
investigation time in our sessions, although we have not consistently observed
that speed advantage in Codex. The benefit depends on the model and agent
harness, not just the search engine.

### 📊 Refactoring TeaRAGs with TeaRAGs

We used TeaRAGs' architecture and risk detectors to identify structural problems
in TeaRAGs itself. Coding agents carried out the resulting refactoring. We then
compared their work on separate feature tasks before and after the refactoring
to see whether the improved structure made later work cheaper.

| Metric per feature   | Before refactoring |  After | Change |
| -------------------- | -----------------: | -----: | -----: |
| Median elapsed time  |             68 min | 17 min |   −75% |
| Agent steps          |                117 |     68 |   −42% |
| Context processed    |       23.3M tokens |  12.7M |   −45% |
| Weighted token cost¹ |               4.5M |   1.8M |   −60% |

¹ `input + 2 × cache_write + 0.1 × cache_read + 5 × output`. This is an
aggregate cost metric, not a separate measurement of output tokens.

<details>
<summary>📋 How we measured it</summary>

- **Refactoring.** Architecture and risk findings guided the selection of
  changes. Coding agents carried out the refactoring in October 2026.
- **Comparison.** We matched merged feature work to Claude Code agent
  transcripts and kept runs on the same model. The baseline covered September 14
  through October 4. The follow-up covered October 13–15. We excluded the
  refactoring tasks themselves from both groups.
- **Separate tasks.** The two periods contained different feature tasks,
  independent of the refactoring work. We compared how agents performed on
  normal development before and after the structural changes. This was an
  observational comparison across task groups.
- **What we counted.** We measured elapsed time, agent steps, and token usage
  from the transcripts. The weighted token cost uses the formula above. The
  post-refactoring runs include the overhead of the added `review_changes`
  check.

</details>

**💡 You do not need to keep the whole system in your head. You need to see what
matters for the change in front of you.**

_Your code should be as powerful as a T-rex, not a collection of dinosaur
remains. 🦖_

<p align="center">
  <img src="public/five-layers.png" alt="Five layers behind one MCP interface: Semantic index, Codegraph, Trajectory, Architecture, Lexicon. The first three read the code, the last two judge its borders and names; every result comes back as a dossier">
</p>

The first three layers and why an agent needs all of them at once are laid out
in [Codebase Intelligence для агента](https://habr.com/ru/articles/1084028/)
(Habr, in Russian).

📖 **[Documentation](https://artk0de.github.io/TeaRAGs-MCP/)** · 🏁
**[15-minute quickstart](https://artk0de.github.io/TeaRAGs-MCP/quickstart/installation)**
· 🧠
**[Core concepts](https://artk0de.github.io/TeaRAGs-MCP/introduction/core-concepts)**

## 👀 See What Changes the Decision

Finding code is the beginning. The useful question is what the evidence changes
about the next step. These independent examples use real TeaRAGs responses from
its own repository, trimmed. The decisions below illustrate how an agent can use
that evidence; they are not a recorded implementation session.

### 1. 🧬 The closest match may be the wrong example

**Question:** “Which retry implementation should I reuse?”

Similarity puts `OllamaEmbeddings#retryWithBackoff` first. Its history gives the
agent a reason to look beyond that first result:

| Evidence                      | First semantic match: `OllamaEmbeddings#retryWithBackoff` | Second match: `DeletionRetryHelper#execute` |
| ----------------------------- | --------------------------------------------------------: | ------------------------------------------: |
| Commits to the file           |                                                        28 |                                           1 |
| Share classified as bug fixes |                                       54% · 🔴 concerning |                             0% · 🟢 healthy |
| Last changed                  |                                                2 days ago |                                 86 days ago |
| Callers                       |                                                         2 |                                           1 |

**Decision:** investigate why the closest match keeps being fixed before copying
it, and compare the quieter helper's approach. One commit and no recorded fixes
are limited evidence, not a guarantee of quality.

<details>
<summary>Query and how to read the signals</summary>

`semantic_search { query: "retry a failed request with exponential backoff", rerank: "hotspots" }`

The semantic match locates candidates; Git history gives another axis for
comparison. Labels are computed from this repository's own distributions.
Bug-fix classification is a history heuristic, not a count of defects in the
current implementation.

</details>

### 2. 🕸️ A local edit can reach far beyond the file

**Question:** “What needs verification before I change this write method?”

`QdrantManager#addPointsWithSparse` has **10 call sites across 8 files**. Its
file has a **transitive impact of 47 files**. Callers span ingestion, API
operations, schema management, and migrations.

**Decision:** include those entry points in the verification plan rather than
judge the change by the size of the method. Transitive impact identifies
potential exposure; it does not mean all 47 files will break.

<details>
<summary>Query and call sites</summary>

`get_callers { symbolId: "QdrantManager#addPointsWithSparse" }`

```text
ChunkPipeline#createBatchHandler          ingest/pipeline/chunk-pipeline.ts
createQdrantPipeline                      ingest/pipeline/pipeline-manager.ts
storeIndexingMarker (2 sites)             ingest/pipeline/indexing-marker.ts
DocumentOps#add                           api/internal/ops/document-ops.ts
SchemaManager#storeSchemaMetadata         adapters/qdrant/schema-manager.ts
EmbeddingModelGuard#readOrCreateMarker    adapters/qdrant/embedding-model-guard.ts
IndexStoreAdapter#storeSchemaVersion      maintenance/migration/adapters/index-store-adapter.ts
SparseStoreAdapter#rebuildSparseVectors   maintenance/migration/adapters/sparse-store-adapter.ts
SparseStoreAdapter#storeSparseVersion     maintenance/migration/adapters/sparse-store-adapter.ts
```

`trace_path` can follow A→B call paths; risk ranking helps decide which steps
deserve closer investigation. Ownership signals help identify reviewer
candidates familiar with the affected areas.

</details>

### 3. 🔗 No graph edge does not mean independent changes

**Question:** “Why do these two resolvers keep changing together?”

The Go and Java resolvers changed together in **5 sessions**. Every Java change
in that sample came with a Go change (**lift 86.5**), despite no import or call
connecting them.

**Decision:** investigate a shared convention or duplicated responsibility
before changing either resolver in isolation. Check whether the other needs a
matching update, or whether common behavior belongs in the language kernel.
Co-change is a lead for investigation, not proof of a missing abstraction.

<details>
<summary>Where the evidence comes from</summary>

`get_architecture_report` combines structural relationships with change history.
Its silent-coupling detector surfaces co-change that has no corresponding graph
edge. A call graph alone would not reveal this relationship.

</details>

### 4. 🔤 A reasonable name can introduce a second vocabulary

**Question:** “Does this new name speak the project's language?”

| Draft                        | Evidence from the project                                                            | Review result                     |
| ---------------------------- | ------------------------------------------------------------------------------------ | --------------------------------- |
| `const meta: GitFileSignals` | Values of this type are named after `assembleFileSignals`                            | **MISFIT** → `fileSignals`        |
| `type SignalStatistics`      | Existing term `stats` has semantic similarity 0.93, above the chance-corrected floor | **NEW_TERM**, alternative `stats` |

**Decision:** prefer the established name when it describes the same role or
concept. The agent gets evidence for a naming discussion instead of adding
another plausible synonym. Explicit team naming rules retain priority.

<details>
<summary>Review query and evidence isolation</summary>

`review_changes { changes: { base: "main" }, sections: ["naming"] }`

The vocabulary is inferred from the project's call graph. Only declarations on
added lines are judged, and changed files are excluded from the evidence so a
diff cannot establish its own convention. `get_ontology_report` can audit the
wider vocabulary for synonyms, homonyms, and outliers.

</details>

### 5. 🏛️ A working import can still cross the wrong boundary

**Question:** “Does this change fit how the component is used?”

`bootstrap/factory.ts` reached past the `bootstrap/config` facade into
`env-snapshot.ts` for **3 names the facade did not export**. Meanwhile, **7 of 9
importers** used the facade. (The report's finding on TeaRAGs itself; the facade
now re-exports `env-snapshot` and the factory imports through it.)

**Decision:** examine whether the factory should use the facade or whether the
facade's contract needs an intentional change. A valid import and passing local
tests do not answer that architectural question.

<details>
<summary>Detector and interpretation</summary>

`get_architecture_report` identifies the bypass using import edges and observed
facade adoption. This is an inferred boundary to investigate; an explicit
architectural rule or an intentional exception can take precedence.

</details>

**The microscope changes what the agent checks, copies, names, and asks a human
to verify — with evidence attached to each decision.**

<details>
<summary>🛠️ Real change · a review finding renamed a public DTO</summary>

While working on the `find_cycles` result, TeaRAGs introduced a public DTO named
`CycleMemberLocation`. The contracts layer already had a type with that name.
The naming section of `review_changes` flagged a **COLLISION**.

The follow-up renamed the public DTO to `CycleResultMemberLocation`, tying the
name to the result that owns it. It also updated the field's type and the public
export. The `memberLocations` field and its response shape stayed the same.

```diff
-  memberLocations?: CycleMemberLocation[];
+  memberLocations?: CycleResultMemberLocation[];

-export interface CycleMemberLocation extends GraphRowTreeStateField {
+export interface CycleResultMemberLocation extends GraphRowTreeStateField {
```

[Commit with the review finding and resulting diff](https://github.com/artk0de/TeaRAGs-MCP/commit/9bb551c0a63f36f3b367bddf96cde5a44f64494e).

</details>

## ❓ What It Answers

<details>
<summary>🏛️ Architecture report · boundaries and hidden coupling in TeaRAGs</summary>

**You:** “Audit the architecture of this repository. Which module boundary would
you investigate first?”

**Agent** (`architecture-diagnostics`, condensed from the indexed TeaRAGs
snapshot):

> I'd start with the **Explore facade**. Four of six external importers already
> use `explore/index.ts`. The API's `declared-visibility-lookup.ts` imports
> `DeclaredVisibilityIndex` directly from inside the module. The detector marks
> this bypass **active** because the two files also change together.
>
> Before moving anything, I'd check which operations the API needs from
> `DeclaredVisibilityIndex`. That will help decide whether to expose an existing
> operation through the facade or make the type part of its contract.
>
> Two more findings point to different follow-ups:
>
> - **Dependency direction.** Rust vocabulary (instability **0.14**) depends on
>   resolver strategies (**0.43**) through two file edges. I'd start with
>   `vocabulary/external-call.ts` and check whether the resolver helpers it uses
>   belong behind a smaller shared contract.
> - **Silent coupling.** The tree-sitter chunker and `test-scope-chunks.ts`
>   changed together **six times** against **0.201 expected** under the report's
>   model, with no structural edge. I'd inspect those changes for a shared
>   test-scope contract.

</details>

<details>
<summary>🎯 Risk assessment · where to spend review time in TeaRAGs</summary>

**You:** “Where would you spend extra review and verification time in TeaRAGs?”

**Agent** (`risk-assessment`, selected findings from the ranking passes and
source inspection):

> I'd start with **DuckDB read acquisition**. `GraphDbClientPool#acquireRead`
> has **25 commits** and a **52% bug-fix share**, rated concerning. Its file has
> **16 incoming dependencies**. The method returns an uncached read-only handle
> that callers must close. I'd check close behavior and the handling of
> `DuckDbOpenFailedError` when the driver refuses to attach.
>
> **Daemon dispatch** also deserves a focused review. It appears in both the
> hotspot and technical debt rankings, with **24 commits** and a **13% bug-fix
> share**, rated healthy. The method handles daemon commands, collection reads,
> and admitted writes. I'd target verification at the affected branch and check
> that unknown wire operations still fail predictably.
>
> Separately, **`buildRegistryEnvSnapshot`** has **82 outgoing calls** in the
> structural pass. If the next change touches it, I'd map the relevant
> configuration paths before choosing where to split it.

</details>

<details>
<summary>🧭 Explore questions, evidence, and agent workflows</summary>

Ask in plain language. **The plugin routes tasks to relevant skills, tools and
rerank presets** — it ships a decision table that maps intent to the right call,
so nobody has to know a preset name. Other MCP clients get the same routing
guide as an MCP resource (`tea-rags://schema/search-guide`).

One question per layer, most distinctive first. Every number is a real response
on TeaRAGs' own repository.

### 1. 🏛️ _"Is this codebase laid out correctly?"_

`/tea-rags:architecture-diagnostics` → `get_architecture_report`

Four detectors judge the borders between modules, not the risk of touching them.
Each violation carries the file edges or commits that prove it, grouped into
root causes:

| Detector                | What it found here                                                                                                                                                                                         |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Stable Dependencies** | `api/public` (instability 0.06, 33 dependents) depends on `api` (0.89) — and `api` depends back on it                                                                                                      |
| **Leaking abstraction** | `bootstrap/factory.ts` reached past the `bootstrap/config` facade into `env-snapshot.ts` for 3 names the facade did not export; 7 of 9 importers went through it (since fixed)                             |
| **Silent coupling**     | the Go and Java resolvers changed together in 5 sessions — every Java change came with a Go one (lift 86.5) — with no import or call between them: a shared shape waiting to move into the language kernel |
| **Main sequence**       | `language/kernel` has 94 dependents yet only 6 of its 17 types are abstract — distance 0.58 from A + I = 1, toward the zone of pain                                                                        |

A component is a module with a facade, or a plain directory when there is none.
The facade-adoption and coupling-strength cut-offs are derived from the
repository itself (Otsu), so the same report reads a small library and a
monolith without tuning.

### 2. 🔤 _"Do the names in my diff speak the project's language?"_

`review_changes { changes: { base: "main" }, sections: ["naming"] }` — also step
D8 of `/tea-rags:mr-review` and the last check of
`/tea-rags:data-driven-generation`

The project's vocabulary is read from its call graph: how values of each type
are named, which role word each directory gives its types, which word the
project already uses for a concept. Only declarations on added lines are judged,
and the changed files are left out of the evidence, so a diff never confirms
itself:

| Draft                                             | Verdict                       | Why                                                                          |
| ------------------------------------------------- | ----------------------------- | ---------------------------------------------------------------------------- |
| `const meta: GitFileSignals`                      | **MISFIT** → `fileSignals`    | the project names this type's values after `assembleFileSignals`             |
| `type EmbeddingBackend` in `adapters/embeddings/` | **CONFORMS**, alt. `provider` | the project's word for this concept is `EmbeddingProvider` (similarity 0.66) |
| `type SignalStatistics`                           | **NEW_TERM**, alt. `stats`    | same meaning as the project's `stats` (0.93), above a chance-corrected floor |

Verdicts are `CONFORMS`, `MISFIT` with a suggestion, `NEW_TERM` with the
project's closest terms, and `COLLISION` for a name already taken elsewhere. The
rules are checked against the project's own history: every type rename a commit
message records is a case the tool must flag. `get_ontology_report` audits the
whole vocabulary — synonyms, homonyms, outliers.

### 3. 🧬 _"We have four payment-gateway retries. Which one should I copy?"_

`semantic_search` with `proven` — `/tea-rags:data-driven-generation` runs it as
its template step

Similarity finds all four; history decides. `proven` ranks long-lived,
low-bug-rate, multi-author code first, and every result carries its dossier —
commits, bug-fix share, age, owners — labelled against this repository's own
percentiles. The closest match by text is often the one fixed every sprint; see
[retry comparison](#1--the-closest-match-may-be-the-wrong-example) for a real
pair.

### 4. 🕸️ _"How does a request get from the API to the card charge, and which step is riskiest?"_

`trace_path` with `dangerous` — `get_callers` for a single hop

Every call path between the two symbols, resolved from the call graph rather
than guessed from names, with each step ranked by how risky it is to touch. An
ambiguous call is reported as ambiguous, never picked at random. See
[impact example](#2--a-local-edit-can-reach-far-beyond-the-file) for the ten
call sites of a real write path.

### 5. 🔍 _"Where do we charge a bill with a saved card?"_ — when the code says `invoice`

`hybrid_search` — dense vectors for the meaning, BM25 for exact names

The code is chunked on AST boundaries, so a result is a whole method with its
class, not a window of N lines. Search by meaning crosses the vocabulary gap
between the question and the code; BM25 still pins an exact identifier when the
question names one.

### More questions it answers

The right column shows what runs under the hood.

#### 🗺️ Understand

| Ask your agent                                                           | What runs                                                                    |
| ------------------------------------------------------------------------ | ---------------------------------------------------------------------------- |
| _"Where do we charge a bill with a saved card, and what will it touch?"_ | `hybrid_search` with `blastRadius` — the service, its neighbours, its reach  |
| _"Onboard me into billing — where are the entry points?"_                | `/tea-rags:explore` · `onboarding`, `entryPoint`, outlines via `find_symbol` |
| _"Which modules is this whole app built around?"_                        | `architecturalHub` · `hotMethod` · `hubs` filter                             |
| _"What was done under ticket #4521?"_                                    | `taskId` filter                                                              |

#### ♻️ Reuse and generate

| Ask your agent                                                          | What runs                                                                            |
| ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| _"Add partial payments to bill payment — in our style, no duplicates."_ | `/tea-rags:data-driven-generation` — proven template, reuse gate, placement, callers |
| _"We have four payment-gateway retries. Which one should I copy?"_      | `proven` — long-lived, stable, low-bug, multi-author · `battleTested` filter         |
| _"Is there already a helper that rounds money amounts?"_                | `/tea-rags:pattern-search` · `find_similar`                                          |

#### 🎯 Change safely

| Ask your agent                                                                                      | What runs                                                                                                                               |
| --------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| _"What should I not touch in this task, and where is it safer to build a parallel implementation?"_ | `criticalPath` · `blastRadius` · `godModule`; `/tea-rags:data-driven-generation` proposes a separate home when the target is overloaded |
| _"Who calls bill payment, and how does a request get from the API to the card charge?"_             | `get_callers` · `trace_path` with `dangerous` — the riskiest step first                                                                 |
| _"Which code here should never change without a second reviewer?"_                                  | `criticalPath` · `criticalMethod` · `panicZone`, `unstableCore`, `hubs` filters                                                         |
| _"Which tests cover the behaviour I'm about to change?"_                                            | `/tea-rags:tests-as-context`                                                                                                            |

#### 🐛 Find problems

| Ask your agent                                                                     | What runs                                                                                                                  |
| ---------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| _"Where are the most dangerous modules in the payments domain?"_                   | `/tea-rags:risk-assessment` — `bugHunt`, `hotspots`, `techDebt`, `dangerous`, `criticalPath` in one pass, plus god modules |
| _"After a retry, a bill gets marked as paid twice. What is most likely to blame?"_ | `/tea-rags:bug-hunt` — the ticket text as the query, `bugHunt`, then `get_callers` / `trace_path`                          |
| _"Map the tech debt in invoicing."_                                                | `techDebt` · `refactoring` · `decomposition` · `godModule` · `godMethod`                                                   |
| _"Which files in this domain changed most this month?"_                            | `rank_chunks` with `hotspots` and a `modifiedAfter` filter                                                                 |
| _"What here is dead or abandoned?"_                                                | `deadCandidates` · `abandonedHotspots` filters                                                                             |

#### 👥 Review, ownership and audit

| Ask your agent                                                | What runs                                                                   |
| ------------------------------------------------------------- | --------------------------------------------------------------------------- |
| _"What in this merge request should I look at first?"_        | `/tea-rags:mr-review` — risk signals over the diff, callers of every change |
| _"Whose code is this, and where is the bus factor one?"_      | `ownership` · `fragileSilo` filter                                          |
| _"Which old security-critical code is overdue for an audit?"_ | `securityAudit` · `securityPaths` filter                                    |
| _"Which docs went stale after this refactor?"_                | `/tea-rags:doc-audit` · `review_docs`, then `acknowledge_doc_sections`      |

</details>

## ✨ Features

- 🌐 **Language support** — AST-aware indexing for TypeScript, JavaScript,
  Python, Ruby, Go, Java, Rust, Swift, Bash, PHP, Kotlin, and Objective-C, plus
  structure-aware indexing for Markdown and YAML.
  [Open the language support matrix](#language-support-matrix) for per-language
  AST, test, and call-graph coverage.

- 📈 **Git- and codegraph-aware ranking** — 23 rerank presets blend churn,
  bug-fix rate, ownership and age with fan-in, PageRank and transitive impact
  (`proven`, `hotspots`, `techDebt`, `blastRadius`, `criticalPath`, …), plus 12
  filter presets
- 🗂️ **Project config & sub-collections** — a committed `.tea-rags/` directory
  carries the project's index settings (`config.yml`, a gitignored
  `config.local.yml`, `.contextignore`); `collections.yml` splits one project
  into sub-collections (docs, tests, backend / frontend), each with its own
  globs and env, and one index run updates them all. A `docs` collection skips
  the call graph and, on a managed llama-server pool, embeds with a multilingual
  prose model. `tea-rags collections suggest` proposes a split; `add`, `update`,
  `remove` and `list` manage it; `tea-rags init` writes the directory — see
  [Project config](https://artk0de.github.io/TeaRAGs-MCP/config/project-config-dir)
- 🧭 **Federated search** — one ranked answer across a project's sub-collections
  (`collection: ["docs", "tests"]` or `collection: "*"`), several projects
  (`project: [...]`), several working trees or a saved project group
  (`register_group`) — in `semantic_search`, `hybrid_search` and `find_symbol`,
  merged by Reciprocal Rank Fusion with per-row provenance — see
  [Federated search](https://artk0de.github.io/TeaRAGs-MCP/usage/advanced/federated-search/)
- 🕸️ **Call graph** — callers, callees, cycles and A→B paths (`get_callers`,
  `get_callees`, `find_cycles`, `trace_path`) with resolution depth varying by
  language and driver availability — see
  [Language Support](#language-support-matrix)
- 🏛️ **Architecture report** — Stable Dependencies at component level, imports
  that leak past an adopted facade, files that change together with no edge
  between them, and distance from the main sequence (`get_architecture_report`)
- 🔎 **Change review** — one call over a working-tree change or a branch: names
  off the project vocabulary, co-change partners the change left untouched,
  per-file cohesion, and new edges that break architecture boundaries
  (`review_changes`)
- 📄 **Doc drift** — the index remembers what the code a doc section cites
  looked like when the section was written. `review_docs` lists the sections
  whose cited symbols, files, type surfaces, line ranges or directories have
  changed since, plus broken references; `acknowledge_doc_sections` re-stamps a
  section once it is checked; `get_callers` with `includeDocReferences` names
  the docs that cite a symbol, and `review_changes` the docs a diff makes stale
  — see
  [Doc drift](https://artk0de.github.io/TeaRAGs-MCP/usage/advanced/doc-drift)
- 🧠 **Agent skills** — the plugin routes tasks to relevant tools and presets;
  12 ready-made workflows (`explore`, `bug-hunt`, `risk-assessment`,
  `data-driven-generation`, `mr-review`, …) plus
  [`dinopowers`](https://artk0de.github.io/TeaRAGs-MCP/usage/skills/#dinopowers--wrappers-over-superpowers),
  10 wrappers that feed index signals into
  [`superpowers`](https://github.com/obra/superpowers)
- 📋 **Project recipes** — short files that state how your project does things;
  `find_recipe` gives the agent the rules of the file it is about to change. The
  optional
  [`tea-rags-recipes`](https://artk0de.github.io/TeaRAGs-MCP/usage/advanced/recipes#the-tea-rags-recipes-plugin)
  plugin adds skills to find, write and audit them, and a hook that makes the
  agent look the rules up before its first edit in a folder
- 🔒 **Fully local by default** — embedded Qdrant and DuckDB, no Docker;
  embeddings through a llama-server pool or Ollama — on the laptop or on any
  machine in your network, with the laptop as an automatic fallback (see
  [Embedding providers](#embedding-providers)) — with OpenAI, Cohere and Voyage
  optional
- 🦙 **Managed llama-server pools** — with no provider configured, TeaRAGs picks
  one at startup and, when neither a local llama-server nor Ollama serves the
  model, installs the llama.cpp binary and the GGUF itself, starts a pool that
  sleeps when idle, and keeps it current (`tea-rags llama-server`) — see
  [llama-server](https://artk0de.github.io/TeaRAGs-MCP/config/providers/llama-server#managed-pools-zero-config)
- 🔄 **Incremental updates & worktree support** — incremental reindex,
  auto-update on a target branch, per-worktree index clones (the first index of
  a new worktree is seeded from its sibling's index), and a drift report that
  names the exact command to run
- 🏢 **Built for enterprise monorepos** — AST chunking for 12 languages,
  parallel pipelines, validated on a 3.5M-line production monolith

## 📦 Installation

### 💻 System requirements

|                | Requirement                                                                                                                                                                |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **OS**         | macOS (arm64, x64) · Linux (x64, arm64) · Windows (x64)                                                                                                                    |
| **Node.js**    | 22+ supported, 24+ recommended                                                                                                                                             |
| **git**        | Required — churn, ownership and bug-fix signals come from the repository's history                                                                                         |
| **Embeddings** | A managed llama-server pool TeaRAGs installs itself (recommended), [Ollama](https://ollama.com) with the code-embedding model (322 MB), or an OpenAI, Cohere or Voyage key |
| **Disk**       | 66 MB for the Qdrant binary, plus the per-project indexes below                                                                                                            |

Disk taken by real indexes (turbo quantization, dense + sparse vectors):

| Codebase                                | Indexed                                                                                             | Vector index (Qdrant) | Call graph (DuckDB) |
| --------------------------------------- | --------------------------------------------------------------------------------------------------- | --------------------- | ------------------- |
| Production monolith (Ruby + TypeScript) | **3.3M lines of Ruby + TypeScript, tests included + 162K lines of docs** · ~34k files · 175k chunks | 2.0 GB                | ~460 MB             |
| TeaRAGs itself (TypeScript)             | 686K LoC + 290K lines of docs · ~3.5k files · 45k chunks                                            | 1.2 GB                | 40 MB               |

These are measured examples, not a sizing formula. Storage depends on chunk
count, embedding dimensions, quantization, and graph density.

A managed llama-server pool needs no separate step: the first index installs it
(see [Quick Start](#-quick-start)). For Ollama, pull the code-embedding model:

```bash
ollama pull unclemusclez/jina-embeddings-v2-base-code:latest
```

**Recommended: use the setup wizard to configure your environment.** The
`tea-rags-setup` plugin is available for Claude Code, Codex, Cursor, and ZCode.
It detects your hardware and helps configure the indexing pipeline for your
environment.

The repository is a plugin marketplace for these four harnesses. Each harness
gets `tea-rags` (MCP server, skills, session hooks) and two optional plugins:
`tea-rags-recipes` (skills and an edit hook for
[project recipes](https://artk0de.github.io/TeaRAGs-MCP/usage/advanced/recipes))
and `dinopowers` (wrappers over
[superpowers](https://github.com/obra/superpowers) — install superpowers first).

<details>
<summary><b>Claude Code</b></summary>

Install the setup plugin and run its wizard:

```text
/plugin marketplace add artk0de/TeaRAGs-MCP
/plugin install tea-rags-setup@tea-rags
/tea-rags-setup:install
/plugin install tea-rags@tea-rags
/plugin install tea-rags-recipes@tea-rags
/plugin install dinopowers@tea-rags
```

</details>

<details>
<summary><b>Codex CLI</b></summary>

```bash
npm install -g tea-rags
codex plugin marketplace add artk0de/TeaRAGs-MCP --sparse .agents --sparse harness/codex
# or from a local clone: codex plugin marketplace add <path to the clone>
codex plugin add tea-rags-setup@tea-rags
```

Run `$install` from the setup plugin in a Codex session. To install the main
plugins manually, use `codex plugin add tea-rags@tea-rags`,
`codex plugin add tea-rags-recipes@tea-rags` and
`codex plugin add dinopowers@tea-rags` (requires Superpowers).

Plugin hooks stay untrusted until reviewed: open `/hooks` once and trust the
hooks of the plugins you installed (SessionStart digest, SubagentStart block,
recipe lookup before an edit). For a plugin-less setup, append
`harness/codex/AGENTS.tea-rags.md` to your `AGENTS.md`. Details:
[`harness/codex/README.md`](harness/codex/README.md).

</details>

<details>
<summary><b>Cursor</b></summary>

```bash
npm install -g tea-rags
mkdir -p ~/.cursor/plugins/local
cp -R <path to the clone>/harness/cursor/tea-rags-setup ~/.cursor/plugins/local/tea-rags-setup
```

Copy, do not symlink. Then **Reload Window**; enterprise workspaces need "Allow
Local Plugin Imports". The root `.cursor-plugin/marketplace.json` serves the
same packages to Cursor builds that add a git repository as a marketplace (not
yet verified). Run `/install` from the setup plugin after reloading. For manual
installation, copy the `tea-rags`, `tea-rags-recipes` and `dinopowers` plugin
directories in the same way. Details:
[`harness/cursor/README.md`](harness/cursor/README.md).

</details>

<details>
<summary><b>ZCode</b></summary>

```bash
npm install -g tea-rags
zcode plugins marketplace add "$(npm root -g)/tea-rags/harness/zcode"
zcode plugins install tea-rags-setup@tea-rags
```

Then run the `tea-rags-setup:install` skill in a ZCode session — the wizard
detects the zcode host and finishes the setup (tea-rags plugin + MCP server,
project registration, first index). Manual alternative:
`zcode plugins install tea-rags@tea-rags` (+ `tea-rags-recipes@tea-rags`,
`dinopowers@tea-rags`); the plugin carries its own MCP server and hooks on
ZCode's seven events (no SubagentStart — the subagent search block rides a
PreToolUse(Agent) hook). `tea-rags update` keeps the installed plugins at the
client's release through this marketplace. A workspace server override lives in
`.zcode/config.json` → `mcp.servers`. Details:
[`harness/zcode/README.md`](harness/zcode/README.md).

</details>

<details>
<summary><b>Qwen Code</b></summary>

```bash
npm install -g tea-rags
qwen extensions link "$(npm root -g)/tea-rags/harness/qwen/tea-rags"
qwen extensions link "$(npm root -g)/tea-rags/harness/qwen/tea-rags-setup"
qwen extensions link "$(npm root -g)/tea-rags/harness/qwen/tea-rags-recipes"   # optional
qwen extensions link "$(npm root -g)/tea-rags/harness/qwen/dinopowers"         # optional
```

Each `harness/qwen/<name>/` folder is one Qwen Code extension
(`qwen-extension.json` with the `tea-rags server` MCP config; hooks load from
`hooks/hooks.json`). The link prompt shows the consent surface (MCP server,
skills, hooks) — review before accepting; `qwen extensions list` confirms. Then
run the `tea-rags-setup:install` skill in a Qwen Code session. Skills are
invoked by qualified name (`skill: "tea-rags:<skill>"`). Details:
[`harness/qwen/README.md`](harness/qwen/README.md).

</details>

<details>
<summary><b>Any other MCP client</b> (Roo Code, Continue, …)</summary>

Paste this prompt into your agent with the project open:

```text
Set up TeaRAGs for the current project and MCP client.

Fetch the TeaRAGs-MCP repository from
https://github.com/artk0de/TeaRAGs-MCP and read
plugins/tea-rags-setup/skills/install/SKILL.md. Follow that skill using
the helper scripts from the same checkout. Show me the installation
plan and wait for my confirmation before applying it.

For the client integration step, use this client's documented MCP
configuration to register the stdio command `tea-rags server`. Adapt
the plugin installation and verification steps to this client's
capabilities. Complete project registration and indexing, then verify
the index and tell me how to connect or reload the MCP server here.
```

For manual MCP configuration:

```bash
npm install -g tea-rags
```

```json
{
  "mcpServers": {
    "tea-rags": {
      "command": "tea-rags",
      "args": ["server"]
    }
  }
}
```

The server's `instructions` carry the routing core; guides are MCP resources
under `tea-rags://guide/*`.

</details>

Qdrant downloads and starts on first use. Cloud embeddings (OpenAI, Cohere,
Voyage), an external Qdrant, and the built-in ONNX provider (beta) are covered
in the
[installation guide](https://artk0de.github.io/TeaRAGs-MCP/quickstart/installation).

## 🤔 Why TeaRAGs?

|                              | `grep` / `ripgrep` | Embedding search | **TeaRAGs**                                           |
| ---------------------------- | ------------------ | ---------------- | ----------------------------------------------------- |
| **Finds**                    | Exact text         | Similar code     | Similar code, ranked by evidence                      |
| **Knows history**            | —                  | —                | Churn, bug fixes, owners, age                         |
| **Knows callers**            | —                  | —                | Fan-in, transitive impact, call paths                 |
| **Ranks for the task**       | —                  | Similarity only  | 23 presets — see [What It Answers](#-what-it-answers) |
| **Cost on a large monorepo** | Many agent turns   | One query        | Targeted queries with code, graph and history         |

### 🆚 Compared to other tools

This compares the documented codebase workflows of
[Aider CLI](https://aider.chat/docs/faq.html),
[Repomix](https://repomix.com/guide/mcp-server), and
[Sourcegraph MCP](https://sourcegraph.com/docs/api/mcp), checked on 2026-11-11.
A dash means no equivalent was documented for the interface shown.

| Capability                 | **TeaRAGs**                                                                                                                          | Aider CLI                                                                    | Repomix                                                                      | Sourcegraph MCP                     |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------- | ---------------------------------------------------------------------------- | ----------------------------------- |
| **Code discovery**         | Semantic and hybrid search                                                                                                           | Repository map                                                               | Pattern search over packed code                                              | Keyword and natural-language search |
| **Structural navigation**  | Callers, callees, cycles, and call paths                                                                                             | [Dependency-ranked repo map](https://aider.chat/docs/repomap.html)           | —                                                                            | Definitions and references          |
| **Git history**            | Rerank code by churn, bug-fix share, ownership, and age                                                                              | Git diffs can be added to chat                                               | [Sort packed files by change count](https://repomix.com/guide/configuration) | Commit and diff search              |
| **Architecture detectors** | `get_architecture_report` flags dependency direction, facade bypasses, and hidden coupling                                           | —                                                                            | —                                                                            | —                                   |
| **Change review gate**     | `review_changes` checks a working tree or branch diff for new architecture findings, naming mismatches, and likely missed co-changes | [Runs lint and tests on edits](https://aider.chat/docs/usage/lint-test.html) | —                                                                            | Diff search and revision comparison |
| **MCP access**             | Local server                                                                                                                         | [Native server requested](https://github.com/Aider-AI/aider/issues/4506)     | Local server                                                                 | Enterprise endpoint                 |

See [What It Answers](#-what-it-answers) for an architecture report on TeaRAGs
itself. For more MCP code-search tools, see the
[comparison guide](https://artk0de.github.io/TeaRAGs-MCP/introduction/comparison).

## ⚙️ How It Works

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#fdf8e7", "primaryTextColor": "#2d2d2d", "primaryBorderColor": "#d4af37", "lineColor": "#c4941f", "secondaryColor": "#f5f5dc", "tertiaryColor": "#fafafa", "mainBkg": "#fdf8e7", "secondBkg": "#f5f5dc", "nodeBorder": "#d4af37", "clusterBkg": "#fffdf6", "clusterBorder": "#d4af37", "titleColor": "#2d2d2d", "edgeLabelBackground": "#ffffff", "fontSize": "15px"}}}%%
flowchart LR
    User([👤 You])
    Agent[🤖 Coding agent<br/>+ TeaRAGs skills]

    subgraph pkg["🍵 tea-rags"]
        MCP[🔌 MCP server<br/>28 tools]
        CLI[⌨️ CLI<br/>index · prime · projects · auto-update]
        Core[⚙️ Core<br/>chunk · enrich · search · rerank]
        MCP --> Core
        CLI --> Core
    end

    subgraph storage["💻 Local storage"]
        Qdrant[(🗄️ Qdrant<br/>embedded · vectors + signals)]
        DuckDB[(🦆 DuckDB<br/>embedded · call graph)]
    end

    Embeddings[✨ Embeddings<br/>llama-server · Ollama · OpenAI · Cohere · Voyage]
    Repo[📁 Your repo<br/>code + git history]

    User <--> Agent
    Agent <--> MCP
    User --> CLI
    Core <--> Qdrant
    Core <--> DuckDB
    Core --> Embeddings
    Core --> Repo
```

Your agent calls TeaRAGs over MCP; you run the CLI to index and maintain. Both
drive one core: it chunks code on AST boundaries, embeds each chunk, attaches
git and call-graph signals, and ranks results by the preset the task asks for.
Qdrant and DuckDB run embedded under `~/.tea-rags` — no Docker, no servers to
manage.

## ⚡ Indexing Speed

Measured on a production monolith — 3.3M lines of Ruby and TypeScript, tests
included, plus 162K lines of docs in ~34k files — and on TeaRAGs itself. Search
is available as soon as the embeddings are stored; git and call-graph enrichment
keep filling in behind it.

| What                                              | Time                                                                                               | Setup                                             |
| ------------------------------------------------- | -------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| 🏁 Full `--force` of the monolith, estimated      | **~35–40 min** · 3.3M lines of Ruby + TypeScript, tests included + 162K lines of docs · ~34k files | LAN GPU¹ · from the measured embedding throughput |
| 🕸️ TypeScript call graph rebuild on the monolith  | **165 s**                                                                                          | `--force-enrichments codegraph`                   |
| 🔄 Incremental reindex of the monolith            | **seconds** for a commit, **5–8 min** for a week of edits                                          | only changed files are re-embedded                |
| 🍵 Full `--force` of TeaRAGs itself               | **9 min** wall · 686K LoC + 290K lines of docs · ~3.5k files                                       | LAN GPU¹ · 97% of it is embeddings                |
| 🔍 Agent finds a bug's root cause on the monolith | **~40 s** vs 10+ min with grep                                                                     | same question, same agent                         |

¹ Ollama on a LAN mini-PC with an AMD RX 7800M eGPU (ROCm), measured 2026-09-27.
Ollama 0.34.4 (auto-updated from 0.24.0 that day) embeds one chunk per GPU pass
through a single llama-server slot, which keeps the GPU about 55% busy. The
[llama-server](https://artk0de.github.io/TeaRAGs-MCP/config/providers/llama-server)
provider removes that ceiling: several instances per GPU, measured at about 3×
Ollama's throughput on the same host
([benchmarks](https://artk0de.github.io/TeaRAGs-MCP/config/providers/llama-server-benchmarks)).

For scale: in January 2026, on the smaller monolith of the time, the server
TeaRAGs was forked from needed 4–10 hours for a full index and 40+ minutes to
catch up on 100 commits.

**Why it is fast.** Every stage runs in parallel: 50 files in flight,
tree-sitter parser and git-blame worker pools, GPU batches of up to 512 chunks,
and the call graph in its own DuckDB process under a hard 2 GB memory cap, with
SCC and PageRank computed as streams. Embeddings dominate a full rebuild, so a
change to git or call-graph signals is recomputed with `--force-enrichments`
without re-embedding a single chunk — minutes instead of a full reindex. Each
run picks its embedding batch size and concurrency itself — backing off when the
server fails on a batch, climbing toward the fastest measured size, remembering
the result per endpoint — within bounds that `tea-rags tune` measures for your
hardware in about 90 seconds; details in
[Performance Tuning](https://artk0de.github.io/TeaRAGs-MCP/config/performance-tuning).

## 📏 Measured

Call-graph quality is checked against independent oracles, not eyeballed.

| What                                                        | Result                                 | Corpus                             |
| ----------------------------------------------------------- | -------------------------------------- | ---------------------------------- |
| 🐍 Python call graph vs. jedi + pyright (pyright tie-break) | recall 0.92–1.00 · wrong edges ≤ 0.29% | flask, httpx, netbox, polar        |
| 💎 Ruby call graph, YARD-annotated                          | in-project recall 1.00 · 0 fabricated  | octokit.rb                         |
| 💎 Ruby call graph, un-annotated Rails                      | bare-call recall 0.93                  | mastodon                           |
| 💎 Ruby call graph, production Rails                        | in-project recall 87.7%                | 3.5M-line production monolith      |
| 🟦 TypeScript call graph vs. the TypeScript type checker    | phantom edges 0.32% · agreement 72.8%¹ | 17k-file production React frontend |
| 🟦 TypeScript call graph on TeaRAGs' own source             | fabricated edges 93 → 0                | tea-rags `src/`                    |
| 🧠 `dinopowers` wrappers vs. plain `superpowers` skills     | +71 pp mean pass rate                  | 136 eval cases, 10 wrappers        |
| 🩹 Healing a drifted index instead of recomputing it        | 113 ms                                 | 134k-point production index        |

¹ About two thirds of the TypeScript gap is callbacks passed through props and
dependency injection — the type checker names a function type there, not an
implementation, so no static resolver can pin those edges.

The Python oracle harness ships in the repo
(`scripts/py-codegraph-jedi-oracle.ts`), so those numbers can be reproduced on
your own corpus.

<!-- BEGIN lang-compat -->

## Language Support

<!-- markdownlint-disable MD033 -->
<details>
<summary>🌗 Supported languages & support levels</summary>

<a name="language-support-matrix"></a>

**Support:** 🌕 maximum · 🌔 full · 🌖 high · 🌓 medium · 🌗 moderate · 🌒
partial/low · 🌘 minimal · 🌑 none

What tea-rags supports per language and at what level. `AST chunking` is how
source is split into searchable chunks; `Test chunking` is how faithfully test
structure is preserved; `Codegraph` is the call-graph resolution ceiling (the
realized per-project number lives in the `tea-rags prime` digest, not here).
Rows are ordered by overall capability, richest support first.

| Language          | AST chunking                                                                                                      | Test chunking                                                                                                                                                                              | Codegraph                                                                                                                                                                                   |
| ----------------- | ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **_TypeScript_**  | 🌔 **full** · tree-sitter (comment attachment, method-body splitting, describe/it scopes)                         | 🌖 **high** · testScopeChunker (describe/it scopes, one addressable chunk per example; in-source blocks marked isTest and pruned from the codegraph)                                       | 🌕 **maximum** — 14-strategy chain (10 tree-sitter + 4 ts.Program/typeChecker) + cone dispatch + typeChecker-backed union-receiver fan-out                                                  |
| **_Rust_**        | 🌔 **full** · tree-sitter (named-item extraction, #[cfg(test)] / #[test] scopes)                                  | 🌖 **high** · attribute-AST test scope chunking (#[cfg(test)] with all/any/not evaluation, #[test]-family attributes); inline tests marked isTest and pruned from the codegraph            | 🌕 **maximum** — 10-strategy (rustc call-site driver first); trait dispatch; return/field chains (Self, generics, assoc-fn heads, aliases); call-result locals; crate impls                 |
| **_JavaScript_**  | 🌔 **full** · tree-sitter (assignment chunking, describe/it scopes, module/class split)                           | 🌖 **high** · testScopeChunker (describe/it scopes, one addressable chunk per example; in-source blocks marked isTest and pruned from the codegraph)                                       | 🌖 **high** — 6-strategy; CommonJS/ESM require resolution (dynamic gaps)                                                                                                                    |
| **_Ruby_**        | 🌔 **full** · tree-sitter (RSpec block grouping, comment attachment, spec scope splitting, method-body splitting) | 🌖 **high** · RSpec scope chunker (one chunk per example, ancestor setup injected)                                                                                                         | untyped 🌖 **high** · YARD 🌕 **maximum** · RBS/Sorbet 🌑 **TBD** — 15-strategy chain + 4 dispatch components + 20-grammar DSL catalogue + YARD type-source + db/schema.rb column accessors |
| **_Swift_**       | 🌔 **full** · tree-sitter                                                                                         | 🌖 **high** · XCTest + swift-testing recognition (test cases, setUp/tearDown, @Test/@Suite) plus Quick/Nimble DSL scope chunking (per-scenario chunks with ancestor beforeEach spliced in) | 🌖 **high** — 10-strategy chain + superclass dispatch + field and return-type receiver typing + nested-type and module-value receivers; no import narrowing                                 |
| **_Python_**      | 🌔 **full** · tree-sitter                                                                                         | 🌓 **medium** · generic AST                                                                                                                                                                | 🌖 **high** — 10-strategy chain + C3 MRO + cone/union/callable-param/dict-table dispatch + re-export-aware imports + inferred return types + gated framework vocabularies                   |
| **_Go_**          | 🌔 **full** · tree-sitter (func/type split)                                                                       | 🌓 **medium** · generic AST                                                                                                                                                                | 🌗 **moderate** — 7-pass chain + scope-aware typed locals + struct-field chains + embedding promotion + go.mod module-path imports; no interface dispatch                                   |
| **_Java_**        | 🌔 **full** · tree-sitter                                                                                         | 🌓 **medium** · generic AST                                                                                                                                                                | 🌗 **moderate** — 6-strategy + java.lang stdlib whitelist + overload disambiguation                                                                                                         |
| **_PHP_**         | 🌔 **full** · tree-sitter                                                                                         | 🌓 **medium** · generic AST                                                                                                                                                                | 🌗 **moderate** — same-file $this members, typed locals, same-file and imported scoped calls, same-file functions, unique global functions, use-to-file edges                               |
| **_Kotlin_**      | 🌔 **full** · tree-sitter                                                                                         | 🌓 **medium** · generic AST                                                                                                                                                                | 🌗 **moderate** — same-file chain and import file edges; no global short-name or extension-receiver resolution                                                                              |
| **_Objective-C_** | 🌔 **full** · tree-sitter                                                                                         | 🌓 **medium** · generic AST                                                                                                                                                                | 🌘 **minimal** — same-file [self selector] instance methods; no cross-receiver or class-method resolution                                                                                   |
| **_Bash_**        | 🌔 **full** · tree-sitter                                                                                         | 🌒 **low** · generic AST (bats/shunit not recognized)                                                                                                                                      | 🌘 **minimal** — function-call extraction only, no dispatch                                                                                                                                 |
| **_Markdown_**    | 🌔 **full** · MarkdownChunker (ToC + smart chunking)                                                              | 🌑 **N/A** · doc-only                                                                                                                                                                      | 🌑 **none** — no call graph                                                                                                                                                                 |
| **_YAML_**        | 🌔 **full** · YAML key-path sections                                                                              | 🌑 **N/A** · doc-only                                                                                                                                                                      | 🌑 **none** — no call graph                                                                                                                                                                 |
| **_sql_**         | 🌑 **none** · CharacterChunker                                                                                    | 🌑 **N/A**                                                                                                                                                                                 | 🌑 **none**                                                                                                                                                                                 |
| **_jsonc_**       | 🌑 **none** · CharacterChunker                                                                                    | 🌑 **N/A**                                                                                                                                                                                 | 🌑 **none**                                                                                                                                                                                 |
| **_json_**        | 🌑 **none** · CharacterChunker                                                                                    | 🌑 **N/A**                                                                                                                                                                                 | 🌑 **none**                                                                                                                                                                                 |

## Language / toolchain versions

Descriptor policy is authoritative. Fixture-validated means syntax examples, not
compiler conformance. Grammar-bounded means installed parser plus project
fixtures; no certified release range. Unversioned means dialect-based documents
or syntax-blind fallback. Internal revisions only route index rebuilds.

| Language   | Language / toolchain policy | Grammar package version                        | Internal revisions (chunking / walker / codegraphSchema) | Evidence and limits                                                                                                                                                                                                                                            |
| ---------- | --------------------------- | ---------------------------------------------- | -------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ruby       | grammar-bounded             | tree-sitter-ruby@0.23.1                        | 4 / 48 / 2                                               | Installed grammar and project fixtures bound Ruby syntax; no Ruby/MRI release range or runtime conformance certified · tests/core/domains/language/capability/version-policy.test.ts                                                                           |
| typescript | grammar-bounded             | tree-sitter-typescript@0.23.2                  | 4 / 18 / 2                                               | Installed TypeScript/TSX grammar and project fixtures bound syntax; TypeScript compiler package version does not certify a language release range · tests/core/domains/language/capability/version-policy.test.ts                                              |
| javascript | grammar-bounded             | tree-sitter-javascript@0.25.0                  | 4 / 7 / 2                                                | Installed JavaScript/JSX grammar and project fixtures bound syntax; no ECMAScript edition or Node/browser runtime range certified · tests/core/domains/language/capability/version-policy.test.ts                                                              |
| python     | grammar-bounded             | tree-sitter-python@0.25.0                      | 1 / 13 / 2                                               | Installed grammar and project fixtures bound Python syntax; no Python/CPython release range or runtime conformance certified · tests/core/domains/language/capability/version-policy.test.ts                                                                   |
| go         | grammar-bounded             | tree-sitter-go@0.25.0                          | 1 / 7 / 2                                                | Installed grammar and project fixtures bound Go syntax; no Go toolchain release range or compiler conformance certified · tests/core/domains/language/capability/version-policy.test.ts                                                                        |
| java       | grammar-bounded             | tree-sitter-java@0.23.5                        | 1 / 6 / 2                                                | Installed grammar and project fixtures bound Java syntax; no JDK release range, preview-feature support or compiler conformance certified · tests/core/domains/language/capability/version-policy.test.ts                                                      |
| rust       | Rust 1.88.0 / edition 2024  | tree-sitter-rust@0.24.0                        | 5 / 13 / 2                                               | Syntax fixtures only, not compiler conformance; latest upstream release unverified; macro expansion and nightly syntax not certified · tests/core/domains/language/capability/version-policy.test.ts                                                           |
| bash       | grammar-bounded             | tree-sitter-bash@0.25.1                        | 2 / 3 / 2                                                | Installed Bash grammar and project fixtures bound shell syntax; no Bash release range or POSIX-shell runtime conformance certified · tests/core/domains/language/capability/version-policy.test.ts                                                             |
| swift      | grammar-bounded             | tree-sitter-swift@0.7.3-prebuild.1             | 5 / 10 / 2                                               | Installed grammar and project fixtures bound Swift syntax; no Swift toolchain release range or compiler conformance certified · tests/core/domains/language/capability/version-policy.test.ts                                                                  |
| objc       | grammar-bounded             | tree-sitter-objc@3.0.2                         | 1 / 3 / 2                                                | Installed grammar and project fixtures bound Objective-C syntax; no Apple SDK or compiler release range certified. `.h` stays classified as C. Selectors are addressed by their first keyword. · tests/core/domains/language/capability/version-policy.test.ts |
| php        | grammar-bounded             | tree-sitter-php@0.24.2                         | 1 / 2 / 2                                                | Installed php_only grammar and project fixtures bound PHP syntax; no PHP release range or runtime conformance certified · tests/core/domains/language/capability/version-policy.test.ts                                                                        |
| kotlin     | grammar-bounded             | @tree-sitter-grammars/tree-sitter-kotlin@1.1.0 | 1 / 2 / 2                                                | Installed grammar and project fixtures bound Kotlin syntax; no Kotlin release range or compiler conformance certified · tests/core/domains/language/capability/version-policy.test.ts                                                                          |
| markdown   | unversioned                 | N/A (no tree-sitter grammar)                   | 1 / 1 / 1                                                | remark with GFM/frontmatter dialect plugins, not a compiler release; no complete CommonMark/GFM conformance certification · tests/core/domains/language/capability/version-policy.test.ts                                                                      |
| yaml       | unversioned                 | N/A (no tree-sitter grammar)                   | 1 / 1 / 1                                                | the `yaml` package's YAML 1.2 parser; files that are not one mapping document are cut into line windows · tests/core/domains/language/capability/version-policy.test.ts                                                                                        |

</details>
<!-- markdownlint-enable MD033 -->
<!-- END lang-compat -->

### MCP clients

Every language above works the same way in every client — the client only
decides how much of the tooling on top of the MCP server you get.

| Client                                          | MCP tools                                                | Routing guide (`tea-rags://guide/*`)      | Skills (`/tea-rags:*`) and `dinopowers` | Setup wizard                 |
| ----------------------------------------------- | -------------------------------------------------------- | ----------------------------------------- | --------------------------------------- | ---------------------------- |
| **Claude Code**                                 | ✅ stdio                                                 | ✅ plus the plugin's routing rules        | ✅ plugins                              | ✅ `/tea-rags-setup:install` |
| **Codex CLI**                                   | ✅ stdio                                                 | ✅ plus the plugin's core skill and hooks | ✅ plugins (`$name` skills)             | ✅ `$install`                |
| **Cursor**                                      | ✅ stdio                                                 | ✅ plus the plugin's sessionStart digest  | ✅ plugins (`/name` skills)             | ✅ `/install`                |
| **ZCode**                                       | ✅ stdio                                                 | ✅ plus the plugin's SessionStart hooks   | ✅ plugins (`tea-rags:name` skills)     | ✅ `tea-rags-setup:install`  |
| **Other stdio clients** (Roo Code, Continue, …) | ✅ `tea-rags server`                                     | ✅ where the client reads MCP resources   | —                                       | — manual install             |
| **HTTP clients**                                | ✅ `tea-rags server --http` (Streamable HTTP, port 3000) | ✅ where the client reads MCP resources   | —                                       | — manual install             |

### Embedding providers

Set `EMBEDDING_PROVIDER`; `EMBEDDING_MODEL` overrides the default model. With
`EMBEDDING_PROVIDER` unset, TeaRAGs auto-detects: a llama-server on
`http://localhost:8080` that serves the model, else a local Ollama that lists
it, else a managed llama-server pool.

| Provider                       | `EMBEDDING_PROVIDER` | Where it runs           | Default model                                      | Needs                                                                                                           |
| ------------------------------ | -------------------- | ----------------------- | -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| **llama-server** (recommended) | `llama-server`       | Local / LAN GPU host    | `unclemusclez/jina-embeddings-v2-base-code:latest` | Nothing in managed mode, or a running llama-server per GPU; ~3× Ollama on a discrete GPU, 1.7× on Apple Silicon |
| **Ollama** (simplest)          | `ollama`             | Local                   | `unclemusclez/jina-embeddings-v2-base-code:latest` | A running Ollama                                                                                                |
| **ONNX** (beta)                | `onnx`               | Local, built-in runtime | `jinaai/jina-embeddings-v2-base-code-fp16`         | Nothing                                                                                                         |
| **OpenAI**                     | `openai`             | Cloud                   | `text-embedding-3-small`                           | `OPENAI_API_KEY`                                                                                                |
| **Cohere**                     | `cohere`             | Cloud                   | `embed-english-v3.0`                               | `COHERE_API_KEY`                                                                                                |
| **Voyage**                     | `voyage`             | Cloud                   | `voyage-2`                                         | `VOYAGE_API_KEY`                                                                                                |

Throughput per provider and how to choose:
[Embedding Providers](https://artk0de.github.io/TeaRAGs-MCP/config/providers/).

**Ollama on another machine, the laptop as the fallback.** Ollama does not have
to run where the agent does. Put it on any computer in your local network — a
desktop GPU, a home server, a spare Mac — and keep the laptop's own GPU or Apple
chip as the fallback. TeaRAGs switches to the fallback when the primary stops
answering or fails three embed calls in a row, and switches back once the
primary is healthy again. Your code and index stay on the laptop; only chunk
text crosses your own network.

<p align="center">
  <img src="public/ollama-failover.png" alt="The laptop runs tea-rags and a fallback Ollama; a machine on the LAN runs the primary Ollama. Embed calls go over the LAN; after three consecutive failures they go to the laptop, and a probe every 30 seconds switches them back">
</p>

```bash
EMBEDDING_BASE_URL=http://gpu-box:11434        # primary: any machine on your LAN
EMBEDDING_FALLBACK_URL=http://localhost:11434  # fallback: the laptop itself
```

Details:
[Ollama provider](https://artk0de.github.io/TeaRAGs-MCP/config/providers/ollama).

### Embedding model comparison

Measured on one GPU host and three code corpora (TypeScript, two Ruby); quality
is dense MRR on 200 identifier-free natural-language queries per corpus.

| Model                    | Role                         | Speed vs jina | Quality vs jina v2 code                            |
| ------------------------ | ---------------------------- | ------------- | -------------------------------------------------- |
| **CodeRankEmbed** (137M) | Recommended for llama-server | 0.93×         | +0.06 to +0.19 MRR on all three corpora            |
| **jina v2 code** (161M)  | Ollama default, baseline     | 1.00×         | 0.850 TypeScript · 0.832 / 0.683 Ruby              |
| **Muninn-small** (47M)   | Fast option, no Ruby         | 2.37×         | +0.04 on TypeScript; mixed on Ruby (+0.08 / −0.05) |

Models of 1.5B–7B parameters gain mostly at R@1 and run 15–110× slower: every
model finds the target in the top 10 on 99–100% of the TypeScript queries, and
an agent reads the whole top-10 page. Which model to pick:
[Embedding model choice](https://artk0de.github.io/TeaRAGs-MCP/config/embedding-model-choice);
the method and all tables:
[Embedding model comparison](https://artk0de.github.io/TeaRAGs-MCP/knowledge-base/embedding-model-comparison).

## ⌨️ CLI

| Command                   | What it does                                                                  |
| ------------------------- | ----------------------------------------------------------------------------- |
| `tea-rags index-codebase` | Index or incrementally update a codebase, with live progress                  |
| `tea-rags prime`          | Markdown digest of index state, drift and signal thresholds                   |
| `tea-rags projects`       | Manage the project registry: `register`, `list`, `info`, `groups`, `prune`, … |
| `tea-rags init`           | Write a project's `.tea-rags/` config from its registry stamp or current env  |
| `tea-rags collections`    | Manage sub-collections: `suggest`, `add`, `update`, `remove`, `list`          |
| `tea-rags auto-update`    | Keep a project's index fresh on its target branch                             |
| `tea-rags worktree`       | Per-worktree index clones for parallel branches                               |
| `tea-rags doctor`         | Infrastructure and registry health                                            |
| `tea-rags qdrant recover` | Recover a failed Qdrant optimizer without restarting the daemon               |
| `tea-rags llama-server`   | Managed embedding pools: `ensure`, `status`, `models`, `autostart`            |
| `tea-rags tune`           | Auto-tune performance parameters for your hardware                            |
| `tea-rags update`         | Check for and install a newer version                                         |
| `tea-rags server`         | Start the MCP server                                                          |
| `tea-rags call`           | Run one MCP tool in-process — check the tool surface from a shell             |

## 🙋 FAQ

**How is this different from Aider or Copilot?** Those are coding agents;
TeaRAGs is what an agent asks before it writes. It indexes the repository once,
keeps the index fresh, and answers over MCP with code plus its history and call
graph. Any agent that speaks MCP can use it. See
[Compared to other tools](#-compared-to-other-tools).

**Does it need the cloud?** No. Qdrant and DuckDB run embedded under
`~/.tea-rags`, and embeddings come from a local llama-server pool, Ollama or the
built-in ONNX runtime, so code never leaves your machine. The network is used to
download the Qdrant binary on first run (and the llama.cpp binary and GGUF when
a managed llama-server pool is used) and for a cached npm version check in
`tea-rags prime`. OpenAI, Cohere and Voyage are opt-in.

**How big a repository can it handle?** The largest measured index is a
production monolith of 3.3M lines of Ruby and TypeScript, tests included: ~34k
files, 175k chunks, 2.0 GB of vectors and ~460 MB of call graph (see
[System requirements](#-system-requirements)). After the first run, reindexing
is incremental — only changed files are re-embedded.

**My project is small — do I still need an index?** Most likely yes, and sooner
than you expect. Coding agents multiply how much code a team produces. In Faros
AI's telemetry from 1,255 teams and 10,000+ developers, developers on teams with
high AI adoption merged 98% more pull requests, the average pull request grew
154% larger, and review time rose 91%
([The AI Productivity Paradox, July 2025](https://243608892.fs1.hubspotusercontent-na2.net/hubfs/243608892/AI_Engineering_Impact_Report_July_2025_Faros_AI.pdf)).
A 2026 Harvard working paper covering more than 650 firms finds the same
direction: coding agents raise commits and pull requests per engineer, and code
review becomes the bottleneck
([Chen & Stratton, _Artificial Intelligence in the Firm_](https://fion.ac/jellyfish.pdf)).
So a repository that fits in your head today will not fit there for long, and an
agent that sees only the files it opened tends to write a second copy of code
that already exists.

Search is not even the main reason. Most of TeaRAGs' value is architecture
diagnostics: layer and dependency violations, leaking facades, silent coupling,
and names that drift from the project's vocabulary
([What It Answers](#-what-it-answers)). These defects pile up quietly as agents
write more of the code, and they are cheapest to fix while the project is still
small. The detectors derive their cut-offs from the repository itself, so the
same report works on a small library and on a monolith. Keeping the structure
clean also saves context: an agent reads the chunks it needs instead of whole
files, and after structural refactoring guided by these reports, our own agents
processed 45% less context per feature at 60% lower weighted token cost
([Refactoring TeaRAGs with TeaRAGs](#-refactoring-tearags-with-tearags)).

A small repository indexes quickly, and every later run is incremental.

**Which languages are supported?** Twelve languages get AST chunking and a call
graph of varying depth: TypeScript, JavaScript, Ruby, Python, Swift, Go, Java,
Rust, Bash, Objective-C, PHP, and Kotlin. Markdown is chunked by heading and
YAML by key path; SQL and JSON fall back to plain character chunks. Per-language
depth is in [Language Support](#language-support-matrix).

**How accurate are the git signals?** They are read from your real history; the
one heuristic is bug-fix detection. A commit counts as a bug fix when its
message says so (`fix:`, `[Bug]`, `TICKET-123 Fix …`, `fixes #123`) or it
arrived through a merged `fix/`, `hotfix/` or `bugfix/` branch; "fix typo", "fix
lint" and similar are excluded. Chunk-level history follows each chunk's lines
through diff hunks and looks back 6 months by default (12 for file level); files
over 5,000 lines get file-level signals only. Labels such as _high_ or
_concerning_ are percentiles of your own repository, and signals backed by only
a few commits are dampened before they affect ranking.

## 📚 Documentation

| I want to…                   | Start here                                                                                                                                                        |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Get it running**           | [Quickstart](https://artk0de.github.io/TeaRAGs-MCP/quickstart/installation) — install, index, first query                                                         |
| **Understand the concept**   | [Core Concepts](https://artk0de.github.io/TeaRAGs-MCP/introduction/core-concepts) — vectorization, trajectory enrichment, reranking                               |
| **See what my agent can do** | [Skills](https://artk0de.github.io/TeaRAGs-MCP/usage/skills/) — the agent workflows and when each one fires                                                       |
| **Keep the index fresh**     | [Auto-Update](https://artk0de.github.io/TeaRAGs-MCP/operations/auto-update) · [Drift Detection](https://artk0de.github.io/TeaRAGs-MCP/operations/drift-detection) |
| **Look under the hood**      | [Architecture](https://artk0de.github.io/TeaRAGs-MCP/architecture/overview) — pipelines, data model, reranker internals                                           |
| **Learn the theory**         | [Knowledge Base](https://artk0de.github.io/TeaRAGs-MCP/knowledge-base/rag-fundamentals) — RAG, code search, software evolution                                    |

## 📝 From the Blog

Engineering notes behind the releases, each with the corpus it was measured on —
[all posts](https://artk0de.github.io/TeaRAGs-MCP/blog) ·
[RSS](https://artk0de.github.io/TeaRAGs-MCP/blog/rss.xml).

<!-- BLOG:START -->

- [Why this blog exists — 2026-08-19](https://artk0de.github.io/TeaRAGs-MCP/blog/why-this-blog-exists)

<!-- BLOG:END -->

## 📇 Listed On

[![Tea Rags MCP server](https://mcprush.com/badge/tea-rags-mcp/card.svg)](https://mcprush.com/to/tea-rags-mcp?ref=badge)

## ⭐ Star History

[![Star History chart](https://api.star-history.com/svg?repos=artk0de/TeaRAGs-MCP&type=Date)](https://star-history.com/#artk0de/TeaRAGs-MCP&Date)

## 🤝 Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for workflow and conventions.

## 🙏 Acknowledgments

Started as a fork of
**[mhalder/qdrant-mcp-server](https://github.com/mhalder/qdrant-mcp-server)** —
clean architecture, solid tests, open-source spirit — and its ancestor
**[qdrant/mcp-server-qdrant](https://github.com/qdrant/mcp-server-qdrant)**.
Code vectorization inspired by
**[claude-context](https://github.com/zilliztech/claude-context)** (Zilliz).

_Feel free to fork this fork. It's forks all the way down._ 🐢

## ⚖️ License

MIT — see [LICENSE](LICENSE). Brand policy in [BRAND.md](BRAND.md).
