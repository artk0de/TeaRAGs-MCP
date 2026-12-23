---
title: Performance Tuning
sidebar_position: 6
---

import MermaidTeaRAGs from '@site/src/components/MermaidTeaRAGs';

# Performance Tuning

## Adaptive Embedding

The embedding batch size and the embedding concurrency are chosen during each
index run; you no longer have to find them by hand. The settings you configure
are bounds, not fixed values:

| Variable                        | Role under adaptive embedding                          |
| ------------------------------- | ------------------------------------------------------ |
| `EMBEDDING_TUNE_BATCH_SIZE`     | **Ceiling** for the batch size                         |
| `EMBEDDING_TUNE_MIN_BATCH_SIZE` | **Floor** for the batch size; unset: ceiling / 16      |
| `INGEST_PIPELINE_CONCURRENCY`   | **Hard ceiling** for the embedding concurrency; unset: 8 |

What happens during a run:

- **Downshift on server failures.** When the embedding server fails a batch
  because of its size (an Ollama runner crash, an HTTP 400 on an oversized
  batch), the batch size is halved for every later batch, not just the failing
  one. After a streak of successful batches it is doubled back one step.
- **Throughput hill-climb.** Each size is measured as **aggregate** chars/s
  over a window of full batches at that size, started after the probe opened
  — three rounds of the concurrency in force — so batches of other sizes still
  in flight do not blur the reading. The neighbours at half and double the
  size, inside the bounds, are probed, and the run moves to one only when it is
  more than 5% faster. A settled point is re-probed upward every 1000 batches,
  so a server that got faster is followed.
- **Return to the best point.** The fastest point the run measured is kept
  across failures and slowdowns. When a run re-settles below it — after a size
  failure or a slow stretch of the server — it jumps back to that point after 64
  settled batches and keeps it if it is faster again; otherwise it returns and
  waits twice as long before the next try (up to 1000 batches).
- **Concurrency hill-climb.** Once the batch size settles, concurrency is
  climbed the same way: half and double the current value, inside
  [1, ceiling] — `INGEST_PIPELINE_CONCURRENCY` when set, 8 when unset — each
  measured as **aggregate** chars/s —
  the input of every batch in flight over the wall-clock span they covered — and
  kept only at a gain of more than 5%. Whether a server handles parallel
  requests is measured, never inferred from its address: an Ollama on
  `localhost` converges to 1 because it serialises requests, a server with
  spare capacity climbs. A size re-probe, failure or recovery drops back to the
  last good concurrency and climbs again once the size settles. A failover
  between peer and fallback endpoints starts from the stored optimum of the
  endpoint now serving.
- **Remembered optima.** The best measured batch size and concurrency are
  stored once per embedding configuration — provider, endpoint (or peer set)
  and model — in a section of the [registry](/usage/advanced/project-registry)
  that every project shares, since the value describes the server, not the
  project. The next run against the same configuration, in any project, starts
  from it, clamped to the current bounds, instead of starting at the ceiling;
  a small project inherits what a large one measured. A primary and a fallback
  endpoint each keep their own value. Two projects indexing at once both land
  their measurements: a slower result never replaces a faster one another run
  recorded meanwhile.

The batch-size and concurrency climbs run for every provider. Remembered optima
need the endpoint URL, which only the Ollama and llama-server providers report;
ONNX, OpenAI, Cohere and Voyage start every run at the ceiling.

With `INGEST_PIPELINE_CONCURRENCY` unset, the concurrency climb starts at 1
(or at the stored optimum) and may reach an **implicit ceiling of 8**; every
other use of the value — and `EMBEDDING_TUNE_STATIC=true` — stays at 1. Setting
it, under either spelling and even to `1`, makes your value the hard ceiling
and the starting point of a run without a stored optimum. Set it only to cap
the climb (for example `1` for a shared server you must not saturate), or to
allow more than 8. llama-server does not depend on it: the provider already
splits each batch across every endpoint and every `-np` slot. It also never
sends an endpoint more requests than its `-np` slots, however many batches the
pipeline runs at once — the rest wait on the client — so the request timeout
measures time on the server, not time in its queue, and a slow GPU cannot be
buried under retries of requests it is still working on.

**Where to see the settled values:**

- `get_index_status` and `tea-rags index-codebase --json` report
  `infraHealth.embedding.throughputTune` for the active endpoint and model:
  `batchSize`, `concurrency`, `charsPerSecond` and `settledAt`. It is absent
  until a run has settled, and for providers that report no endpoint URL.
- With `DEBUG=1`, every change is logged in `~/.tea-rags/logs/pipeline-*.log`
  as an `EMBED_TUNE_ADAPTED` line with the old and new value, the reason
  (`seed`, `failure`, `recovery`, `probe`, `reprobe`, `best-reprobe`,
  `settle`, `concurrency-probe`, `concurrency-settle`, `producer-starved`,
  `seed-slower`, `settled-slower`) and the measured chars/s. What failed is
  logged next to it: `EMBED_SERVER_BATCH_FAILURE` names the endpoint, the
  failed and retried sizes and the server's cause (HTTP status and body, or
  the socket error), and `EMBED_ENDPOINT_FAILURE` names an endpoint that
  refused, timed out or answered 5xx, with the reason and the time the request
  spent on the wire.

**Pinning static behaviour.** Set `EMBEDDING_TUNE_STATIC=true` to use
`EMBEDDING_TUNE_BATCH_SIZE` and `INGEST_PIPELINE_CONCURRENCY` (1 when unset)
unchanged for the whole run and ignore any stored optimum. Use it when you benchmark one fixed
configuration, or when a provider bills or rate-limits per request and you want
a known request shape.

## Auto-Tuning Benchmark

Don't guess — let the benchmark find optimal settings for your hardware:

```bash
npm run tune
```

Creates `tuned_environment_variables.env` with optimal values in ~60-90 seconds.

**For local setup**, just run `npm run tune` — defaults work out of the box:

- `QDRANT_URL` autodetects (probes localhost:6333, falls back to embedded Qdrant)
- `EMBEDDING_BASE_URL` defaults to `http://localhost:11434`
- `EMBEDDING_MODEL` defaults to `unclemusclez/jina-embeddings-v2-base-code:latest`

**For remote setup**, configure via environment variables:

```bash
QDRANT_URL=http://192.168.1.100:6333 \
EMBEDDING_BASE_URL=http://192.168.1.100:11434 \
npm run tune
```

The benchmark tests 7 parameters and shows estimated indexing times:

```
Phase 1: Embedding Batch Size ... Optimal: 128
Phase 2: Embedding Concurrency ... Optimal: 2
Phase 3: Qdrant Batch Size ... Optimal: 384
```

Then add tuned values to your MCP config. With
[adaptive embedding](#adaptive-embedding) on (the default), the batch size and
concurrency you set act as the ceiling and the remote-endpoint concurrency, not
as fixed values:

```bash
claude mcp add tea-rags -s user -- node /path/to/tea-rags/build/index.js \
  -e EMBEDDING_TUNE_BATCH_SIZE=256 \
  -e INGEST_PIPELINE_CONCURRENCY=2 \
  -e QDRANT_TUNE_UPSERT_BATCH_SIZE=384
```

## Embeddings-Only Benchmark

For GPU-specific optimization without Qdrant (embedding calibration only):

```bash
npm run benchmark-embeddings
```

This benchmark uses a **three-phase plateau detection algorithm** designed for production robustness.

### Three-Phase Calibration Algorithm

#### **Phase 1: Batch Plateau Detection** (CONCURRENCY=1)
- Tests batch sizes: [256, 512, 1024, 2048, 3072, 4096]
- Uses adaptive chunk count: `min(batch×2, MAX_TOTAL_CHUNKS)` per batch
- Stops when improvement < 3% (plateau detected) or timeout exceeded
- Plateau timeout: calculated from previous throughput to detect degradation early

#### **Phase 2: Concurrency Testing** (on plateau only)
- Tests concurrency: [1, 2, 4] on plateau batches only
- Plateau timeout: calculated from baseline (CONC=1) throughput
- Stops testing higher concurrency if timeout exceeded (degradation)
- Reuses CONC=1 results from Phase 1 (no redundant testing)

#### **Phase 3: Robust Selection**
- Selects from configurations within 2% of maximum throughput
- **Prefers**: Lower concurrency → Lower batch size → Higher throughput
- Avoids overfitting to noise, reduces tail-risk

### Key Principles

The algorithm follows engineering best practices:

1. **Adaptive Workload**: Each batch size tests `min(batch×2, MAX_TOTAL_CHUNKS)` chunks
2. **Plateau Over Peak**: Seeks stable performance range, not theoretical maximum
3. **Noise Tolerance**: Differences < 2-3% considered measurement noise
4. **Robustness**: Prefers simpler configs (lower concurrency/batch) when performance is equivalent

### When to Use

Use `npm run benchmark-embeddings` when you:
- Want to understand GPU/CPU characteristics without Qdrant
- Are comparing different embedding models
- Need to diagnose embedding bottlenecks
- Want to see the full calibration process with detailed output

Use `npm run tune` (full benchmark) when you:
- Need complete end-to-end optimization (embedding + Qdrant)
- Want production-ready configuration file
- Are setting up new deployment

### Example Output (Remote GPU)

```
Phase 1: Batch Plateau Detection (CONCURRENCY=1)
   512 chunks @ batch 256              143 chunks/s  (3.6s)  +100.0%
  1024 chunks @ batch 512  (max 11.1s) 145 chunks/s  (7.1s)  +1.4%
  → Plateau detected, stopping
  Plateau batches: [256, 512]

Phase 2: Concurrency Effect Test
  BATCH=256
    CONC=1  (from Phase 1)  143 chunks/s
    CONC=2  (1024 chunks, max 11.1s)  STABLE  152 chunks/s  +6.3%
    CONC=4  (2048 chunks, max 22.1s)  STABLE  153 chunks/s  +0.7%
    → Concurrency plateau, stopping
  BATCH=512
    CONC=1  (from Phase 1)  145 chunks/s
    CONC=2  (2048 chunks, max 21.8s)  STABLE  147 chunks/s  +1.4%
    → Concurrency plateau, stopping

Phase 3: Configuration Selection
  Acceptable configurations: 5/5
  Max throughput: 153 chunks/s

  Recommended configurations:
  🏠 Local GPU:  BATCH_SIZE=512  CONCURRENCY=2  (153 chunks/s)
  🌐 Remote GPU: BATCH_SIZE=256  CONCURRENCY=4  (153 chunks/s)

  Detected setup: 🌐 Remote
  Selected: BATCH_SIZE=256, CONCURRENCY=4
```

**Hardware:** Remote AMD Radeon 7800M GPU via LAN, jina-embeddings-v2-base-code

### Testing Different Models

```bash
# Test jina-embeddings-v2-base-code (768 dims) - default
npm run benchmark-embeddings

# Test different model
EMBEDDING_MODEL=mxbai-embed-large:latest npm run benchmark-embeddings

# Remote GPU
EMBEDDING_BASE_URL=http://192.168.1.100:11434 npm run benchmark-embeddings
```

## Indexing Benchmarks

| Codebase | LoC | Local Setup | Remote GPU |
|----------|-----|------------|------------|
| Small CLI tool | 10K | ~2s | ~2s |
| Medium library | 50K | ~11s | ~9s |
| Large library | 100K | ~21s | ~17s |
| Enterprise app | 500K | ~2 min | ~1.5 min |
| Large codebase | 1M | ~3.5 min | ~3 min |
| VS Code | 3.5M | ~12 min | ~10 min |
| Kubernetes | 5M | ~18 min | ~15 min |
| Linux kernel | 10M | ~36 min | ~29 min |

## Deployment Topologies

### 🏠 Fully Local Setup

Everything runs on your machine — lowest latency, fully offline.

<MermaidTeaRAGs>
{`
flowchart LR
    subgraph machine["💻 Your Machine"]
        claude["🤖 Coding Agent"]
        ollama["✨ Ollama<br/><small>GPU</small>"]
        qdrant["🗄️ Qdrant<br/><small>embedded</small>"]

        claude -->|embedding| ollama
        ollama -->|vectors| claude
        claude -->|storage| qdrant
    end
`}
</MermaidTeaRAGs>

**Best for:** Powerful local GPU (M3 Pro or better), offline work, minimal setup.

### ⭐ Remote GPU + Local Qdrant (Recommended)

Embedding on dedicated GPU server, Qdrant runs locally in Docker.

<MermaidTeaRAGs>
{`
flowchart LR
    subgraph dev["💻 Development Machine"]
        claude["🤖 Coding Agent"]
        qdrant["🗄️ Qdrant<br/><small>embedded</small>"]
    end

    subgraph gpu["🖥️ GPU Server<br/><small>LAN</small>"]
        ollama["✨ Ollama<br/><small>GPU</small>"]
    end

    claude -->|embedding| ollama
    ollama -.->|vectors| claude
    claude -->|storage| qdrant
`}
</MermaidTeaRAGs>

**Best for:** Most users — fast GPU embedding + fast local storage.
**Fastest overall:** ~7m 39s for VS Code (3.5M LoC).

### 🌐 Full Remote Setup

Both Qdrant and Ollama on dedicated server.

<MermaidTeaRAGs>
{`
flowchart LR
    claude["🤖 Coding Agent<br/><small>Your Machine</small>"]

    subgraph gpu["🖥️ GPU Server<br/><small>LAN</small>"]
        ollama["✨ Ollama<br/><small>GPU</small>"]
        qdrant["🗄️ Qdrant"]
    end

    claude -->|embedding| ollama
    ollama -.->|vectors| claude
    claude -->|storage| qdrant
`}
</MermaidTeaRAGs>

**Best for:** Cannot run Docker locally, indexing from multiple thin clients.
**Trade-off:** Network latency reduces storage rate (~4x slower than local).

## Performance Comparison

| Metric | 🏠 Fully Local | ⭐ Remote GPU + Local Qdrant | 🌐 Full Remote |
|--------|---------------|------------------------------|----------------|
| Optimal batch | 512 | 256 | 256 |
| Optimal concurrency | 1 | 6 | 4 |
| Embedding rate | 87 ch/s | **156 ch/s** | 154 ch/s |
| Storage rate | 6273 ch/s | **6966 ch/s** | 1810 ch/s |
| VS Code (3.5M LoC) | 13m 36s | **7m 39s** | 8m 13s |

:::tip Why Remote GPU + Local Qdrant is Fastest
Network latency crushes remote Qdrant storage: 6966 ch/s → 1810 ch/s (3.8x drop). Always run Qdrant locally if possible. Embedding benefits from dedicated GPU (1.8x faster than M3 Pro), and concurrency hides network latency.
:::

## Key Performance Insights

### Batch Size

These values are the bounds [adaptive embedding](#adaptive-embedding) works
inside: the run lowers the batch size below `EMBEDDING_TUNE_BATCH_SIZE` when a
smaller one is faster or the server fails on size, and it climbs concurrency
from 1 up to `INGEST_PIPELINE_CONCURRENCY` (8 when unset) only as far as the
measured throughput rises. Set
`EMBEDDING_TUNE_STATIC=true` to apply them exactly as written.

**Rule of thumb:**
- **Local GPU**: Use large batches (512) + CONCURRENCY=1 to minimize per-batch overhead
- **Remote GPU**: Use smaller batches (256) + CONCURRENCY=4-6 to hide network latency

```bash
# Local GPU — GPU-bound, concurrency adds overhead
export EMBEDDING_TUNE_BATCH_SIZE=512
export INGEST_PIPELINE_CONCURRENCY=1

# Remote GPU — network latency hidden by parallel requests
export EMBEDDING_TUNE_BATCH_SIZE=256
export INGEST_PIPELINE_CONCURRENCY=4
```

Under adaptive embedding neither concurrency line is required: left unset,
the run measures its way from 1 up to the implicit ceiling of 8. An explicit
value is a hard cap — with `EMBEDDING_TUNE_STATIC=true` it is the exact
concurrency.

### Concurrency

**Critical insight:** Concurrency is **only beneficial for remote GPU**. Local GPU sees no improvement — it adds overhead without benefit. Adaptive embedding does not assume this from the address; it measures it. Under the default implicit ceiling of 8, a local Ollama converges to 1 and a remote endpoint climbs as far as it pays off.

| Setup | Concurrency | Why |
|-------|-------------|-----|
| Local GPU | 1 | GPU-bound, parallel requests add overhead |
| Remote GPU | 4-6 | Hide network latency with overlapping I/O |

### Qdrant Ordering

| Mode | Use case | Performance |
|------|----------|-------------|
| `weak` | Local Qdrant, single indexer | Fastest |
| `medium` | Balanced | Default |
| `strong` | Remote Qdrant, multiple indexers | Safest, highest consistency |

```bash
# Local setup
export QDRANT_BATCH_ORDERING=weak

# Remote GPU + Local Qdrant
export QDRANT_BATCH_ORDERING=strong

# Full remote
export QDRANT_BATCH_ORDERING=weak
```

### Bottleneck Analysis

**Embedding is always the bottleneck:**
- Embedding: 87-156 ch/s
- Storage: 1810-6966 ch/s

Even at 156 ch/s (remote GPU), embedding is **40x slower** than storage. Invest in GPU, not Qdrant infrastructure.

## Tuning Guidelines

### For Large Codebases (500K+ LOC)

- ✅ Run `npm run tune` to find optimal batch sizes
- ✅ Increase `MAX_IO_CONCURRENCY=100` for SSD
- ✅ Increase Qdrant memory limits (docker-compose.yml for external Qdrant)
- ✅ Use `.contextignore` to exclude node_modules, build artifacts

### For Very Large Codebases (3M+ LOC)

Embedding dominates a full index at this size. Ollama stays the default, but
with a GPU host available, switch to the
[llama-server provider](/config/providers/llama-server): three llama-server
instances on an RX 7800M plus one on its host's Arc iGPU measured 3.4× Ollama's
throughput on the same machine. Several GPUs, even unequal ones, are used
together — see the [multi-GPU guide](/config/providers/llama-server-multi-gpu)
and [measured configurations](/config/providers/llama-server-benchmarks).

### For Slow Search

- ✅ Use filters: `fileExtension`, `language`, `pathPattern` to narrow scope
- ✅ Limit results to needed count
- ✅ Enable hybrid search for technical queries
- ✅ Verify Qdrant has payload indexes

### For Memory Issues

- ⚠️ Reduce `INGEST_CHUNK_SIZE` (default 2500)
- ⚠️ Reduce `QDRANT_TUNE_UPSERT_BATCH_SIZE`
- ⚠️ Increase Qdrant memory (docker-compose.yml for external Qdrant)
- ⚠️ Index subdirectories separately
- The index worker that embeds and runs blame and the codegraph raises Node's
  old-space floor to 10 GiB. A large index can exhaust the default ~4 GiB heap.
  A larger `--max-old-space-size` already set on the process or in
  `NODE_OPTIONS` is kept; a smaller one is raised. The supervisor that only
  prints progress stays on the default heap.

## Monitoring & Debug

Enable detailed timing logs:

```bash
export DEBUG=1
```

Logs are written to `~/.tea-rags/logs/`.

Check index status:

```bash
/mcp__qdrant__get_index_status /path/to/project
```

Returns: status, chunk count, last update time, collection statistics.

## Hardware Recommendations

### Minimum (Development)
- 4GB RAM, SSD, CPU embedding (slow but works)

### Recommended (Production)
- 8GB RAM, GPU with 8GB+ VRAM, SSD, Dedicated Qdrant

### Enterprise (Large Codebases)
- 16GB+ RAM, GPU with 12GB+ VRAM, NVMe SSD, Clustered Qdrant

---

<details>
<summary><strong>Pre-configured Settings by Setup</strong></summary>

### 🏠 Local Setup (MacBook M3 Pro)

```bash
EMBEDDING_TUNE_BATCH_SIZE=512
INGEST_PIPELINE_CONCURRENCY=1
QDRANT_TUNE_UPSERT_BATCH_SIZE=192
QDRANT_BATCH_ORDERING=weak
QDRANT_FLUSH_INTERVAL_MS=100
QDRANT_DELETE_BATCH_SIZE=1500
QDRANT_DELETE_CONCURRENCY=12
# Embedding: 87 ch/s, Storage: 6273 ch/s
```

**Why these values:**
- `BATCH_SIZE=512` + `CONCURRENCY=1`: GPU-bound workload, concurrency adds overhead
- `QDRANT_BATCH_ORDERING=weak`: Local Qdrant doesn't need strong ordering
- `QDRANT_FLUSH_INTERVAL_MS=100`: Fast flushes for local SSD

### ⭐ Remote GPU + Local Qdrant (AMD 7800M)

```bash
EMBEDDING_TUNE_BATCH_SIZE=256
INGEST_PIPELINE_CONCURRENCY=6
QDRANT_TUNE_UPSERT_BATCH_SIZE=512
QDRANT_BATCH_ORDERING=strong
QDRANT_FLUSH_INTERVAL_MS=250
QDRANT_DELETE_BATCH_SIZE=500
QDRANT_DELETE_CONCURRENCY=16
# Embedding: 156 ch/s, Storage: 6966 ch/s
```

**Why these values:**
- `BATCH_SIZE=256` + `CONCURRENCY=6`: Network latency hidden by concurrent requests
- `QDRANT_BATCH_ORDERING=strong`: Higher ordering ensures data consistency
- Higher storage rate (6966 ch/s) because Qdrant is local

### 🌐 Full Remote Setup

```bash
EMBEDDING_TUNE_BATCH_SIZE=256
INGEST_PIPELINE_CONCURRENCY=4
QDRANT_TUNE_UPSERT_BATCH_SIZE=256
QDRANT_BATCH_ORDERING=weak
QDRANT_FLUSH_INTERVAL_MS=500
QDRANT_DELETE_BATCH_SIZE=1000
QDRANT_DELETE_CONCURRENCY=12
# Embedding: 154 ch/s, Storage: 1810 ch/s
```

**Why these values:**
- `BATCH_SIZE=256` + `CONCURRENCY=4`: Balance between hiding latency and avoiding queue buildup
- `QDRANT_BATCH_ORDERING=weak`: Reduce round-trips over network
- `QDRANT_FLUSH_INTERVAL_MS=500`: Larger flush windows amortize network latency
- Storage bottlenecked by network (1810 ch/s vs 6966 for local)

</details>
