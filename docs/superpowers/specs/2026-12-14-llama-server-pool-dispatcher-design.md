# llama-server pool dispatcher — design

Date: 2026-12-14. Builds on `2026-10-03-llama-server-provider-design.md` and the
managed pools of epic hjbow (`937e7a022` pools, `17cf648c1` revive, `06aa3dcb1`
bench).

## Why

A managed llama-server pool today needs three manual steps
(`tea-rags llama-server install`, `fetch-model <id>`, `start --instances N`) and
an `EMBEDDING_BASE_URL` copied from the pool's random loopback ports.
`LlamaServerPools#start` throws when the binary or the GGUF is missing
(`ggufPathOf` → "run fetch-model"). `reviveManagedLlamaServerPool` brings back a
pool that already has a record, which covers a reboot and nothing else. Nothing
unloads an idle pool, so one model pins its weights in RAM/VRAM for as long as
the processes live.

Goal: the user names a model and nothing else. tea-rags installs what is
missing, starts a pool of N instances of that model, finds its URLs, unloads the
weights when the pool is idle, loads them back on the next request, and follows
the user when they switch models.

## Scope

In:

- provider auto-detection when `EMBEDDING_PROVIDER` is unset;
- the managed mode of the llama-server provider: endpoints resolved from the
  pool record, never configured;
- `LlamaServerPoolProvisioner`: binary + GGUF, for catalog ids and Ollama
  registry references;
- `LlamaServerPoolDispatcher#ensurePool`: single-flight, cross-process;
- a benchmark cache, so the instance count is measured once per
  `(model, backend, LLAMA_CPP_BUILD)`;
- idle unload through llama.cpp's native `--sleep-idle-seconds`;
- model switch, eager prefetch, and download failures surfaced as warnings and
  errors.

- autolaunch: eager ensure at MCP start, and an OS login agent enabled from the
  CLI (§10).

Out (YAGNI): LRU eviction of models (sleep already frees the weights), automatic
deletion of old GGUFs, a resident dispatcher daemon, a proxy in front of the
pool.

## Decisions taken

| Decision                | Chosen                                                 | Rejected                                                                                                        |
| ----------------------- | ------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------- |
| Idle unload             | native `--sleep-idle-seconds` on every instance        | own proxy daemon (extra hop on the throughput path); reaper killing processes (pays spawn + load on every wake) |
| llama.cpp router mode   | not used                                               | it holds one process per model; the pool's throughput rests on N instances of one model                         |
| Who may auto-install    | any provider miss (MCP server, CLI, auto-update child) | explicit commands only; a config flag                                                                           |
| Instance count          | benchmark once, cache `chosenInstances`                | a fixed host default; a config value                                                                            |
| Provider default        | auto-detect chain when unset                           | flipping `.default("ollama")` to `llama-server` (BREAKING for every Ollama user without an explicit provider)   |
| Explicit provider / URL | binding, never second-guessed                          | ignoring `EMBEDDING_PROVIDER`                                                                                   |

## 1. Configuration and modes

| `EMBEDDING_PROVIDER` | `EMBEDDING_BASE_URL` | Result                                                            |
| -------------------- | -------------------- | ----------------------------------------------------------------- |
| unset                | unset                | auto-detect chain (§2)                                            |
| `llama-server`       | set                  | **external** — today's behaviour, no install, no start            |
| `llama-server`       | unset                | default URL serves `EMBEDDING_MODEL` → external; else **managed** |
| `ollama` / others    | any                  | unchanged                                                         |

New optional variables, both replayed from the registry like every other env
group:

- `LLAMA_SERVER_INSTANCES` — `auto` (default: the cached benchmark) or an
  integer ≥ 2;
- `LLAMA_SERVER_IDLE_SECONDS` — default `300`; `-1` keeps the weights loaded.

"Serves `EMBEDDING_MODEL`" always means `/props` answers and
`servedModelMatches` accepts the model. A port that merely answers is not a
server: `:8080` is the most contended dev port on a machine, and an unrelated
server or a llama-server with another model would otherwise be embedded against
silently, caught only by the canary guard's 409 on every search.

The mode is decided once per provider instance and logged
(`[llama-server] mode: external http://localhost:8080` /
`[llama-server] mode: managed <model> ×<N>`). An external server that dies later
surfaces `LlamaServerUnavailableError` as today; it never escalates to managed,
so a flapping user server cannot leave two copies of a model running.

## 2. Provider auto-detection

`resolveEmbeddingProviderChoice(config): Promise<EmbeddingConfig>` runs in
bootstrap BEFORE `buildEmbeddingBinding`, because
`EmbeddingProviderFactory.create` is synchronous and must receive a decided
provider. The same function serves the process provider and
`RegistryCollectionEmbeddingsResolver`.

Order, each probe bounded (~1 s):

1. llama-server at `LLAMA_SERVER_DEFAULT_URL` serves the model → `llama-server`,
   external;
2. Ollama at `http://localhost:11434` lists the model in `/api/tags` → `ollama`
   (current users see no change);
3. otherwise → `llama-server`, managed.

The choice is cached per process and NEVER written to the registry: registry
fields are sticky, and persisting a detected value would freeze a moment's
answer forever.

## 3. Model resolution

`LlamaServerPoolProvisioner` accepts both reference forms:

- **catalog id** (`jinaai/jina-embeddings-v2-base-code`) → the catalog's HF pin
  (sha256, `window`);
- **Ollama registry reference**
  (`unclemusclez/jina-embeddings-v2-base-code:latest`, the current default
  model) → `resolveOllamaRegistryGguf` + `downloadVerifiedGguf`. No catalog
  `window`: it is read from the GGUF header (`<arch>.context_length`, the
  existing `readGgufContextLength` in
  `adapters/embeddings/llama-server/gguf-metadata.ts`), because `-c`, `-b` and
  `-ub` are sized from it. A GGUF without that key fails with
  `no-context-length` (amended 2026-12-14; the first draft started without `-c`
  and read `n_ctx_train` from `/props`, which leaves `-b`/`-ub` unsized).

The second form is what keeps the fallback in §2 index-compatible: the default
model's Ollama layer is f16 and the catalog jina entry is Q8_0, so resolving the
reference through the catalog would change the vectors and the canary would
demand a reindex. Same reference → same bytes → same vectors.

## 4. `LlamaServerPoolDispatcher#ensurePool(model): Promise<LlamaServerPoolRecord>`

The one entry point for "give me a running pool for this model". It runs under a
cross-process lock per model (`<dataDir>/llama-server/<slug>.lock`), because the
MCP server, the CLI and an auto-update child can miss at the same moment. A lock
whose holder pid is dead is taken over.

Under the lock, it re-reads `pools.json`:

| Record  | Instances                | Action                                                              |
| ------- | ------------------------ | ------------------------------------------------------------------- |
| present | ports accept connections | return it                                                           |
| present | none answers             | `LlamaServerPools#restart` (absorbs `reviveManagedLlamaServerPool`) |
| absent  | —                        | provision → instance count → `start`                                |

Instance count: an explicit `LLAMA_SERVER_INSTANCES` integer, else the benchmark
cache `<dataDir>/llama-server/bench.json` keyed
`(model, backend, LLAMA_CPP_BUILD)`, else run `benchPoolThroughput` once and
store `chosenInstances`. `tea-rags llama-server start --instances N` still
overrides, and the pool record keeps the N it actually runs, so several
instances per model stay first-class.

A second process that waits on the lock re-reads the record once the lock is
free and returns it: one download, one spawn.

## 5. Idle unload

`buildPoolLaunchArgs` adds `--sleep-idle-seconds <LLAMA_SERVER_IDLE_SECONDS>`.
The process and its port stay; the weights leave memory; the next request loads
them. URLs never move, so a sleeping pool needs no ensure round trip.

**Gate — Task 0 spike on the real binary**, before anything depends on it:

1. RSS (and VRAM on Metal) before sleep, after sleep, after wake;
2. do `/health` and `/props` wake a sleeping server or reset its idle clock?
3. wake latency of the first `/v1/embeddings` against `requestDeadlineMs`.

If (2) holds, the provider's background health timer in managed mode switches to
`portAcceptsConnection` (TCP only) — otherwise the probes keep the pool awake
and the unload never happens.

**Measured 2026-12-14** (homebrew llama-server build 11146, macOS arm64,
`jina-embeddings-v2-base-code` f16 GGUF, `-ngl 99`, `--sleep-idle-seconds 6`;
script `/tmp/llama-sleep-spike/run.sh`, not committed):

| Phase                                   | RSS    | Latency                     |
| --------------------------------------- | ------ | --------------------------- |
| loaded, first embed                     | 405 MB | 102 ms                      |
| warm embed                              | —      | 21 ms                       |
| 9 s idle, no probes (slept at 6 s)      | 100 MB | —                           |
| after `/health` + `/props` while asleep | 100 MB | —                           |
| wake on `/v1/embeddings`                | 410 MB | 178 ms                      |
| 12 s of `/health` every 2 s after wake  | 101 MB | (slept 6 s after the embed) |

Answers: (1) sleep frees the weights (~305 MB of 405 MB); (2) `/health` and
`/props` neither wake the server nor reset its idle clock — the server log shows
one `exiting sleeping state` per embed request and none per probe; (3) a wake
costs ~160 ms over a warm request, far inside `requestDeadlineMs`. Decision:
**`healthWakes: false`** — the managed provider keeps its `/health` probes; no
TCP-only probe mode. Whether `/props` carries a sleep flag was not visible
(output truncated); `status` reads `sleeping: null` when the key is absent.

## 6. Provider integration

In managed mode `LlamaServerEmbeddings` takes
`resolveEndpoints: () => Promise<string[]>` instead of a fixed base URL. The
first `embedBatch` awaits it (`ensurePool` → `endpointsFor(record)`) and builds
the endpoint pool from the record's ports. `revivePeers` becomes a repeated
ensure, with the same single-flight and re-arm rules
(`LLAMA_SERVER_REVIVE_REARM_MS` on success, `∞` on failure).

A cold start (install + download + benchmark) takes minutes, so it gets its own
wait budget, separate from the recovery budget, and reports every phase through
the existing `onRecoveryWait` channel (`installing`, `downloading 42%`,
`benchmarking 3/6`, `starting`), which the CLI renders and IPC forwards.

## 7. Model switch

The pool is keyed by model, so a changed `EMBEDDING_MODEL` (process env or a
project's registry env) misses on its own and `ensurePool` provisions the new
one. The previous model's pool is left running asleep: another project may still
use it, and asleep it holds no weights. `tea-rags llama-server stop <model>`
removes it.

**Eager prefetch.** When bootstrap resolves a managed provider, it starts
`ensurePool` in the background at once, instead of waiting for the first embed.
A search that arrives while provisioning runs gets
`LlamaServerPoolProvisioningError` carrying the phase and progress, not a
multi-minute hang.

**The model-mismatch error on a live index is preserved unchanged.** Automatic
provisioning makes the new model _available_; it never makes it _acceptable_ for
a collection indexed with another one. `EmbeddingModelGuard` keeps raising its
error on every search and index call against that collection, with the same
type, message and remedy as today — not downgraded to a warning, not silenced
because the dispatcher just installed the model, and never answered by an
automatic reindex. The dispatcher and the guard stay independent: the dispatcher
owns "is a pool for this model running", the guard owns "may this collection be
read or written with this model". The binding builds the guard from the
provider's resolved model exactly as `buildEmbeddingBinding` does today, so the
managed mode adds no path around it.

## 8. Download failures — warnings and errors

| Situation                                          | Level   | Behaviour                                                                                             |
| -------------------------------------------------- | ------- | ----------------------------------------------------------------------------------------------------- |
| transient network error, retry pending             | warning | backoff retries (3 attempts); each attempt is logged with the cause                                   |
| sha256 mismatch                                    | error   | partial file deleted; no retry (the source is wrong, not the network)                                 |
| no release asset for this platform/backend         | error   | hint: `LLAMA_SERVER_PATH` to an own build                                                             |
| registry/HF says the model does not exist          | error   | hint lists catalog ids                                                                                |
| retries exhausted                                  | error   | hint with the manual command (`tea-rags llama-server fetch-model <ref>` / `install`)                  |
| new model failed, previous model's GGUF is on disk | error   | **never fall back to the previous model** — its vectors would be written into an index of the new one |
| disk full                                          | error   | partial file deleted; hint names the target directory                                                 |

Where they show up:

- `pipelineLog` plus stderr lines (`[llama-server] warning: …`);
- MCP `get_index_status` → `infraHealth.embedding`: `provisioning` (phase,
  percent), `degraded` (retrying, last cause) or `failed` (typed error + hint);
- the `prime` digest carries the same line, so an agent sees a failed download
  without polling.

A failed ensure blocks further ensures in that process (as `revivePeers` does
today), so a dead network is not re-downloaded on every batch. A restart of the
process, or `tea-rags llama-server ensure`, tries again.

New typed errors in `pools/errors.ts`: `LlamaServerPoolProvisionError` (cause +
hint), `LlamaServerPoolProvisioningError` (in progress),
`LlamaServerPoolLockTimeoutError`.

## 9. CLI

- `tea-rags llama-server ensure [--model <ref>]` — the dispatcher run by hand
  (warm-up, CI, retry after a failure), JSON output like `start`;
- `status` adds per-instance `sleeping` (from `/props` when the build exposes
  it) and the benchmark-cache entry the pool came from.
- `ensure --all` — every model a managed configuration names: the process env
  plus each registered project whose registry env resolves to managed
  llama-server.

## 10. Autolaunch

Two triggers bring the dispatcher up without a user command.

**MCP server start.** Bootstrap runs the eager `ensurePool` of §7 for the
process provider when it resolves to managed. It never blocks server startup:
the MCP handshake completes at once and a search arriving early gets
`LlamaServerPoolProvisioningError`.

**Login / boot.** `tea-rags llama-server autostart enable|disable|status`
installs an OS agent that runs `tea-rags llama-server ensure --all` once at
login. One-shot, not a resident daemon: the pools are detached processes, idle
is handled by sleep, and a dead instance is revived by the next provider miss —
a resident process would have nothing to do.

| OS      | Artefact                                                            | Start                       |
| ------- | ------------------------------------------------------------------- | --------------------------- |
| macOS   | `~/Library/LaunchAgents/com.tea-rags.llama-server-dispatcher.plist` | `RunAtLoad`, no `KeepAlive` |
| Linux   | `~/.config/systemd/user/tea-rags-llama-server-dispatcher.service`   | `Type=oneshot`, `enable`    |
| Windows | Task Scheduler task `tea-rags llama-server dispatcher`              | `ONLOGON`, current user     |

Rules carried over from the 2026-10-13 incident (agents running through
`/bin/sh -c` showed up in Background Task Management as `sh` /
`Unknown Developer` and were switched off, so nothing started after a reboot):

- `ProgramArguments` execs the node binary directly:
  `[process.execPath, <realpath of the CLI entry>, "llama-server", "ensure", "--all"]`
  — no shell;
- `enable` boots out a loaded label before bootstrapping, so a re-run replaces
  the agent;
- `status` reports the artefact, whether the OS has it loaded, and whether the
  recorded node and CLI paths still exist (an asdf/nvm node upgrade moves
  `process.execPath`), and on macOS prints the `sfltool dumpbtm` check;
- the Windows task runs as the current user, not `SYSTEM`: the pools live in the
  user's data dir.

The generator is unit-tested over injected `writeFile` / `exec` deps; no test
touches the real launchd, systemd or Task Scheduler.

The hand-made per-port agents that `llama-server command --autostart` prints
(`com.tea-rags.llama-server.<port>`) are not touched by `enable`; `status` lists
them as legacy so the user can remove them.

## BREAKING

`EMBEDDING_PROVIDER=llama-server` with no `EMBEDDING_BASE_URL` used to mean
`http://localhost:8080` unconditionally. Now it means "that URL if it serves the
model, else a managed pool". A user whose own server sits on `:8080` with
another model gets a managed pool instead of a connection to it; the fix is to
set `EMBEDDING_BASE_URL` explicitly. Commit `feat(embedding)!:` with a
`BREAKING CHANGE:` footer.

The unset-provider path is NOT breaking: step 2 of §2 keeps every current Ollama
user on Ollama.

## Testing

All through injected deps, in the style of `LlamaServerPoolsDeps`. Existing pool
/ revive / bench tests are immutable; new behaviour is added beside them.

- `ensurePool`: live record, dead record, no record; two concurrent ensures on
  one lock produce one spawn and one download; stale lock taken over.
- Benchmark cache: hit, miss, key includes backend and build; explicit N wins.
- Auto-detection matrix, negatives first: a non-llama server on `:8080` → not
  external; llama-server on `:8080` with another model → not external; Ollama
  without the model → managed; explicit provider → no probe at all; the choice
  is not written to the registry.
- Model resolution: catalog id and Ollama reference both provision; the default
  model resolves through the Ollama registry, not the catalog.
- Model switch: a new model provisions, the old pool is not stopped; a failed
  new download does not fall back to the old model.
- Model switch against a live index: after the dispatcher provisions the new
  model, `EmbeddingModelGuard` still raises its existing mismatch error for the
  old collection — same type and remedy; no reindex is triggered. Existing guard
  tests stay untouched; this case is added beside them.
- Failure table of §8: one test per row (level, retry count, hint, partial file
  removed).
- `buildPoolLaunchArgs` carries `--sleep-idle-seconds`; `-1` keeps it off.
- Managed-mode provider: the first `embedBatch` awaits `resolveEndpoints`;
  `LlamaServerPoolProvisioningError` while provisioning.

## Live validation (epic gate)

1. Clean `TEA_RAGS_DATA_DIR`, no provider, no URL, no Ollama model:
   `node build/cli/index.js call semantic_search …` installs the binary,
   downloads the model, benchmarks, starts the pool, answers. Record wall time
   per phase.
2. Idle past `LLAMA_SERVER_IDLE_SECONDS`: RSS drops by the model size; the next
   call answers within `requestDeadlineMs`.
3. Two processes start cold at once: one download, one pool.
4. Switch `EMBEDDING_MODEL`: the new model provisions, the old pool sleeps, and
   a search on the collection indexed with the old model returns the guard's
   mismatch error, as before.
5. Network cut during download: warnings per retry, then a typed error in
   `get_index_status` and `prime`.
