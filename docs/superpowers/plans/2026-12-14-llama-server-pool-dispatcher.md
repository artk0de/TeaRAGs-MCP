# llama-server pool dispatcher — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use dinopowers:executing-plans
> (wraps superpowers:executing-plans / subagent-driven-development). Steps use
> checkbox (`- [ ]`) syntax for tracking.

**Goal:** naming an embedding model is enough. tea-rags installs llama-server
and the GGUF, starts a pool of N instances, resolves its URLs, sleeps it when
idle, wakes it on use, follows a model switch, and autolaunches at MCP start and
login.

**Architecture:** a `LlamaServerPoolProvisioner` (binary + GGUF), a
`LlamaServerPoolDispatcher#ensurePool` (cross-process single-flight over the
existing `LlamaServerPools`), a managed mode of `LlamaServerEmbeddings` that
takes `resolveEndpoints` instead of fixed URLs, a bootstrap-level provider
auto-detect, and an OS login agent. Idle unload is llama.cpp's native
`--sleep-idle-seconds`.

**Tech stack:** TypeScript (ESM, `.js` import suffixes), vitest, zod config
schemas, commander CLI.

**Spec:**
`docs/superpowers/specs/2026-12-14-llama-server-pool-dispatcher-design.md` —
every Task argues from it; read the § the Task names.

## Global Constraints

- Existing tests are immutable: only ADD `describe`/`it` blocks, fixtures and
  helpers (`.claude/rules/.local/codex-fix-runs.md`). Exception: none planned.
- Every side effect goes through injected deps (pattern: `LlamaServerPoolsDeps`,
  `LlamaServerFetchModelDeps`); no test touches the network, real processes,
  launchd, systemd or Task Scheduler.
- Typed errors only, in `src/core/adapters/llama-server/pools/errors.ts`, each
  with a hint string (pattern: `LlamaServerPoolStartError`).
- Names are fixed: `LlamaServerPoolProvisioner`, `LlamaServerPoolDispatcher`,
  `ensurePool`, `resolveEmbeddingProviderChoice`,
  `LlamaServerPoolProvisionError`, `LlamaServerPoolProvisioningError`,
  `LlamaServerPoolLockTimeoutError`. New exported names → run
  `get_naming_lexicon(names=[…])` first. Naming: MISFIT → plan uses the lexicon
  suggestion; NEW_TERM → project term (topTerms / concept.terms) if same
  meaning, else one-line justification in the Task.
- `EmbeddingModelGuard` behaviour is untouched (spec §7): the model-mismatch
  error on a live index keeps its type, message and remedy.
- New env vars `LLAMA_SERVER_INSTANCES` (`auto` | int ≥ 2, default `auto`) and
  `LLAMA_SERVER_IDLE_SECONDS` (int, default `300`, `-1` disables) join the
  embedding env group in `src/core/domains/maintenance/registry/env-groups.ts`.
- The auto-detected provider is never written to the registry.
- Commit subjects carry the bead id; scope `embedding` (or `cli`, `bootstrap`,
  `docs`). The BREAKING commit is Task 5: `feat(embedding)!:` with footer.
- Per-agent gate: targeted vitest files, `npx tsc --noEmit`,
  `npx eslint <files>`. `npm run test:coverage` runs ONCE on main after all
  merges (orchestrator).

## Impact notes (tea-rags enrichment, rerank blastRadius)

| File                                                  | dominantAuthor | commitCount | ageDays | bugFixRate | taskIds              |
| ----------------------------------------------------- | -------------- | ----------- | ------- | ---------- | -------------------- |
| src/bootstrap/factory.ts                              | artk0de (97%)  | 261         | 2       | —          | b91f5, w1bz7, … (70) |
| src/core/adapters/llama-server/pools/\*.ts            | artk0de (100%) | 1–2         | 42      | 0%         | hjbow.4/.5/.6        |
| src/core/adapters/llama-server/install/install.ts     | artk0de (100%) | 2           | 41      | 50%        | hjbow.2, 0c4vd       |
| src/core/adapters/embeddings/llama-server/provider.ts | artk0de        | —           | —       | —          | hjbow.6, w1bz7       |

- `src/bootstrap/factory.ts`: fanIn 7 / fanOut 34, god-method chunks → touched
  ONLY in Task 7, minimal wiring, one call site.
- Coordinated change: hjbow (pools / revive / bench): Tasks 3–5 extend those
  files; `reviveManagedLlamaServerPool` stays exported until Task 5 replaces its
  only caller (`managedPoolReviver` in `factory.ts`).

## File structure

| File                                                                   | Responsibility                                                   |
| ---------------------------------------------------------------------- | ---------------------------------------------------------------- | ------- | -------------------------- |
| `src/core/adapters/llama-server/pools/llama-server-pools.ts` (modify)  | `--sleep-idle-seconds`; start from a provisioned GGUF            |
| `src/core/adapters/llama-server/pools/gguf-context-length.ts` (create) | read `<arch>.context_length` from a GGUF header                  |
| `src/core/adapters/llama-server/pools/pool-provisioner.ts` (create)    | binary + GGUF for a catalog id or an Ollama reference, retries   |
| `src/core/adapters/llama-server/pools/pool-bench-cache.ts` (create)    | `bench.json` keyed `(model, backend, build)`                     |
| `src/core/adapters/llama-server/pools/pool-lock.ts` (create)           | per-model cross-process lock with dead-holder takeover           |
| `src/core/adapters/llama-server/pools/pool-dispatcher.ts` (create)     | `ensurePool` state machine                                       |
| `src/core/adapters/llama-server/pools/errors.ts` (modify)              | three new typed errors                                           |
| `src/core/adapters/embeddings/llama-server/provider.ts` (modify)       | managed mode: `resolveEndpoints`, provisioning error, TCP probes |
| `src/core/adapters/embeddings/factory.ts` (modify)                     | managed vs external wiring                                       |
| `src/bootstrap/embedding-provider-choice.ts` (create)                  | `resolveEmbeddingProviderChoice` auto-detect                     |
| `src/bootstrap/config/schemas.ts`, `parse.ts` (modify)                 | provider optional; two new env vars                              |
| `src/bootstrap/factory.ts`, `embedding-binding.ts` (modify)            | auto-detect before binding; eager ensure; infraHealth            |
| `src/cli/commands/llama-server-pools.ts` (modify)                      | `ensure [--model] [--all]`, `status` sleeping                    |
| `src/cli/commands/llama-server-autostart.ts` (create)                  | `autostart enable                                                | disable | status` over injected deps |
| `website/docs/...` (modify)                                            | managed mode, env vars, autostart                                |

---

### Task 0: Spike — sleep-idle semantics on the real binary (orchestrator)

Gate for Tasks 1 and 5. Throwaway script under `/tmp/llama-sleep-spike/`, never
committed. Needs the user's permission to run a background llama-server.

- [ ] Start
      `llama-server -m ~/.tea-rags/models/gguf/jina-embeddings-v2-base-code@latest-33a8a1b6a1cb.gguf --embedding --host 127.0.0.1 --port <free> --sleep-idle-seconds 6`.
- [ ] Measure RSS loaded / after 9 s idle without probes / after `/health` +
      `/props` / after one `/v1/embeddings` (wake latency).
- [ ] Probe `/health` every 2 s for 12 s; RSS after — do probes keep it awake?
- [ ] Record `/props` fields while asleep (is there an `is_sleeping` flag?).
- [ ] Write results into the spec §5 as "Measured 2026-12-14" and decide:
      `healthWakes: boolean`, `sleepFlag: string | null`. Commit
      `docs(embedding): measured llama-server sleep semantics (<bead>)`.

### Task 1: Launch args carry `--sleep-idle-seconds`; start from a provisioned GGUF

**Files:**

- Modify: `src/core/adapters/llama-server/pools/llama-server-pools.ts`
  (`buildPoolLaunchArgs`, `LlamaServerPoolStartOptions`,
  `LlamaServerPools#start`)
- Create: `src/core/adapters/llama-server/pools/gguf-context-length.ts`
- Test: `tests/core/adapters/llama-server/pools/llama-server-pools.test.ts` (add
  blocks), `tests/core/adapters/llama-server/pools/gguf-context-length.test.ts`

**Interfaces — Produces:**

```ts
// buildPoolLaunchArgs gains an optional field; absent → no flag (old callers unchanged)
buildPoolLaunchArgs(o: { ggufPath; window; slots; gpuLayers; flashAttention; idleSeconds?: number }): string[]
// idleSeconds > 0 → appends ["--sleep-idle-seconds", String(idleSeconds)]; -1/undefined → nothing

interface LlamaServerPoolStartOptions {
  /* existing fields */
  /** Provisioned weights; when set, start skips the catalog lookup and ggufPathOf. */
  gguf?: { path: string; window: number };
  idleSeconds?: number;
}

/** `<arch>.context_length` from the GGUF v2/v3 metadata header; null when absent. */
export function readGgufContextLength(bytes: Uint8Array): number | null;
export async function readGgufContextLengthFromFile(path: string): Promise<number | null>; // reads ≤ 4 MiB
```

- [ ] **Step 1 (RED):** tests — `idleSeconds: 300` adds the pair at the end;
      `-1` and absent add nothing (negative);
      `start({ ..., gguf: { path, window } })` with a model id NOT in the
      catalog spawns with `-m <path>` and `-c slots*window` and records
      `ggufPath = path`; a catalog start without `gguf` behaves as today. GGUF
      reader: build a minimal v3 header in-test (magic `GGUF`, version 3,
      tensor_count 0, kv_count 2: `general.architecture` = string
      `jina-bert-v2`, `jina-bert-v2.context_length` = uint32 8192) → 8192;
      missing key → null; wrong magic → null; truncated buffer → null.
- [ ] **Step 2:** run `npx vitest run tests/core/adapters/llama-server/pools/` →
      FAIL.
- [ ] **Step 3 (GREEN):** implement. GGUF KV value types per the GGUF spec
      (uint8..float64, bool, string = u64 len + bytes, array = type u32 + u64
      n + items); skip values you do not need; read little-endian.
- [ ] **Step 4:** tests PASS; `npx tsc --noEmit`; `npx eslint` on touched files.
- [ ] **Step 5:** commit
      `feat(embedding): pool launch args sleep when idle and start from provisioned GGUF (<bead>)`.

### Task 2: `LlamaServerPoolProvisioner`

**Files:**

- Create: `src/core/adapters/llama-server/pools/pool-provisioner.ts`
- Modify: `src/core/adapters/llama-server/pools/errors.ts` (add
  `LlamaServerPoolProvisionError`), `src/core/adapters/llama-server/index.ts`
  (exports)
- Test: `tests/core/adapters/llama-server/pools/pool-provisioner.test.ts`

**Interfaces — Consumes:** `downloadLlamaServer`, `detectLlamaServerBackend`,
`resolveLlamaServerBinary` (via injected `resolveBinary`),
`downloadEmbeddingModelGguf` (catalog path, see `runLlamaServerFetchModel`),
`resolveOllamaRegistryGguf` + `downloadVerifiedGguf`,
`readGgufContextLengthFromFile` (Task 1).

**Produces:**

```ts
export type LlamaServerPoolProvisionPhase = "installing" | "downloading" | "ready";
export interface LlamaServerPoolProvisionEvent { phase: LlamaServerPoolProvisionPhase; model: string; percent?: number; }
export interface LlamaServerPoolProvisionWarning { model: string; attempt: number; maxAttempts: number; cause: string; }

export interface LlamaServerPoolProvisionerDeps {
  dataDir: string;
  platform: NodeJS.Platform; arch: string;
  resolveBinary: () => string | null;
  installBinary: (o: LlamaServerInstallOptions) => Promise<string>;      // downloadLlamaServer
  detectBackend: () => LlamaServerBackend;
  downloadCatalogGguf: (entry: EmbeddingModelCatalogEntry, dir: string) => Promise<string>;
  resolveOllamaGguf: (ref: string) => Promise<OllamaRegistryGgufSource>;
  downloadOllamaGguf: (src: OllamaRegistryGgufSource, dir: string) => Promise<string>;
  readContextLength: (path: string) => Promise<number | null>;
  sleep: (ms: number) => Promise<void>;
  catalog?: readonly EmbeddingModelCatalogEntry[];
  onEvent?: (e: LlamaServerPoolProvisionEvent) => void;
  onWarning?: (w: LlamaServerPoolProvisionWarning) => void;
}

export interface LlamaServerProvisionedModel {
  model: string; binary: string; backend: LlamaServerBackend;
  gguf: { path: string; window: number };
}

export class LlamaServerPoolProvisioner {
  constructor(deps: LlamaServerPoolProvisionerDeps);
  provision(model: string): Promise<LlamaServerProvisionedModel>;
}

// errors.ts
export type LlamaServerPoolProvisionFailure =
  | "network" | "checksum" | "no-asset" | "unknown-model" | "disk-full" | "no-context-length";
export class LlamaServerPoolProvisionError extends <same base as LlamaServerPoolStartError> {
  constructor(model: string, failure: LlamaServerPoolProvisionFailure, cause: Error, hint: string);
  readonly failure: LlamaServerPoolProvisionFailure;
}
```

Rules (spec §3, §8): catalog id → `<dataDir>/models/` via `downloadCatalogGguf`,
`window` from the entry; otherwise Ollama reference → `<dataDir>/models/gguf/`,
`window` from `readContextLength` (null → `no-context-length` error). Binary:
`resolveBinary()` non-null → reuse; else
`installBinary({ dataDir, platform, arch, backend: detectBackend() })`. Retries:
classify the thrown error; `network` (fetch rejects, 5xx, `ECONNRESET`,
`ETIMEDOUT`, `ENOTFOUND`) retries up to 3 attempts with 1 s/4 s backoff, calling
`onWarning` before each retry; every other class fails at once. `ENOSPC` →
`disk-full`; checksum mismatch (the error type thrown by `downloadVerifiedFile`
— read `src/core/adapters/native-assets/`) → `checksum`;
`OllamaRegistryManifestMissingError` (404) → `unknown-model` with the catalog
ids in the hint; no asset for platform (error from `llamaCppAssetsFor`) →
`no-asset` with hint `set LLAMA_SERVER_PATH`. Hints always name the manual
command (`tea-rags llama-server fetch-model <ref>` /
`tea-rags llama-server install`).

- [ ] **Step 1 (RED):** one test per row: catalog id provisions into `models/`
      with catalog window; the default model reference
      `unclemusclez/jina-embeddings-v2-base-code:latest` goes through
      `resolveOllamaGguf`, NOT the catalog (negative: `downloadCatalogGguf` not
      called); binary present → `installBinary` not called; binary absent →
      installed with detected backend; network error ×2 then success → 2
      warnings, result returned; network ×3 → `LlamaServerPoolProvisionError`
      `failure: "network"`; checksum → no retry, `failure: "checksum"`; registry
      404 → `unknown-model`, hint lists catalog ids; ENOSPC → `disk-full`;
      context length null → `no-context-length`; `onEvent` sequence
      `installing → downloading → ready`.
- [ ] **Step 2:** FAIL. **Step 3:** implement. **Step 4:** PASS + tsc + eslint.
- [ ] **Step 5:** commit
      `feat(embedding): provision llama-server binary and GGUF for a model reference (<bead>)`.

### Task 3: Bench cache + per-model lock

**Files:**

- Create: `src/core/adapters/llama-server/pools/pool-bench-cache.ts`,
  `src/core/adapters/llama-server/pools/pool-lock.ts`
- Modify: `errors.ts` (add `LlamaServerPoolLockTimeoutError`)
- Test: `tests/core/adapters/llama-server/pools/pool-bench-cache.test.ts`,
  `tests/core/adapters/llama-server/pools/pool-lock.test.ts`

**Produces:**

```ts
export interface LlamaServerPoolBenchCacheKey {
  model: string;
  backend: LlamaServerBackend;
  build: string;
}
export async function readCachedPoolInstances(
  dataDir: string,
  key: LlamaServerPoolBenchCacheKey,
): Promise<number | undefined>;
export async function writeCachedPoolInstances(
  dataDir: string,
  key: LlamaServerPoolBenchCacheKey,
  chosenInstances: number,
): Promise<void>;
// file: <dataDir>/llama-server/bench.json = { entries: [{ model, backend, build, chosenInstances, measuredAt }] }
// atomic write (temp + rename, like writeLlamaServerPoolRecords); corrupt file → treated as empty + overwritten

export interface LlamaServerPoolLockDeps {
  pid: number;
  isAlive: (pid: number) => boolean;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
}
export async function withLlamaServerPoolLock<T>(
  dataDir: string,
  model: string,
  deps: LlamaServerPoolLockDeps,
  o: { timeoutMs: number; pollMs?: number },
  body: () => Promise<T>,
): Promise<T>;
// lock = `<dataDir>/llama-server/locks/<slug>.lock` created with fs `open(path, "wx")`, content = holder pid;
// EEXIST → read pid; dead → unlink + retry; alive → sleep(pollMs ?? 250) until timeoutMs → LlamaServerPoolLockTimeoutError
// released in finally (unlink), only when we hold it
```

- [ ] **Step 1 (RED):** cache: miss → undefined; write+read hit; key differs by
      backend → miss; key differs by build → miss; rewrite same key replaces,
      does not duplicate; corrupt JSON → undefined. Lock: free → body runs, file
      removed after; body throws → file removed, error propagates; held by live
      pid → waits, then runs once the holder releases (simulate by deleting the
      file from a fake `sleep`); held by dead pid → taken over at once; live
      holder past `timeoutMs` → `LlamaServerPoolLockTimeoutError`. Use
      `mkdtempSync` temp dirs (pattern: `install.test.ts`).
- [ ] **Step 2:** FAIL. **Step 3:** implement. **Step 4:** PASS + tsc + eslint.
- [ ] **Step 5:** commit
      `feat(embedding): llama-server bench cache and per-model pool lock (<bead>)`.

### Task 4: `LlamaServerPoolDispatcher#ensurePool`

**Files:**

- Create: `src/core/adapters/llama-server/pools/pool-dispatcher.ts`
- Modify: `errors.ts` (add `LlamaServerPoolProvisioningError`), `index.ts`
  exports
- Test: `tests/core/adapters/llama-server/pools/pool-dispatcher.test.ts`

**Consumes:** Tasks 1–3, `LlamaServerPools` (`start`, `restart`,
`endpointsFor`), `readLlamaServerPoolRecords`, `benchPoolThroughput`,
`chooseInstanceCount`.

**Produces:**

```ts
export interface LlamaServerPoolDispatcherDeps {
  dataDir: string;
  pools: Pick<LlamaServerPools, "start" | "restart" | "endpointsFor">;
  provisioner: Pick<LlamaServerPoolProvisioner, "provision">;
  readRecords: (dataDir: string) => Promise<LlamaServerPoolRecord[]>;
  portAcceptsConnection: (url: string) => Promise<boolean>;
  bench: (o: {
    model: string;
    gguf: { path: string; window: number };
  }) => Promise<number>; // returns chosenInstances
  lock: LlamaServerPoolLockDeps;
  lockTimeoutMs?: number; // default 15 min (cold start = download + bench)
  instances: number | "auto"; // LLAMA_SERVER_INSTANCES
  idleSeconds: number; // LLAMA_SERVER_IDLE_SECONDS
  launch: { slots: number; gpuLayers: number; flashAttention: boolean }; // defaults as CLI `start`
  build: string; // LLAMA_CPP_BUILD
  log?: (line: string) => void;
}

export type LlamaServerPoolEnsureOutcome = "reused" | "restarted" | "started";

export class LlamaServerPoolDispatcher {
  constructor(deps: LlamaServerPoolDispatcherDeps);
  ensurePool(model: string): Promise<{
    record: LlamaServerPoolRecord;
    endpoints: string[];
    outcome: LlamaServerPoolEnsureOutcome;
  }>;
  /** Phase of an ensure in flight in THIS process, for LlamaServerPoolProvisioningError and infraHealth. */
  inFlight(model: string): { phase: string; percent?: number } | undefined;
}
```

State machine (spec §4), all under `withLlamaServerPoolLock`, re-reading records
INSIDE the lock: record for model + any port accepts → `reused`; record + none
accepts → `pools.restart(record)` → `restarted`; no record →
`provisioner.provision` → instances (`number` from config, else
`readCachedPoolInstances`, else `bench(...)` + `writeCachedPoolInstances`) →
`pools.start({ model, instances, gguf, idleSeconds, ...launch })` → `started`.
In-process single-flight: two concurrent `ensurePool(m)` calls in one process
share one promise.

- [ ] **Step 1 (RED):** reused (no provision, no start); restarted (restart
      called with the record, no provision); started with explicit N=3 (no
      bench); started with `auto` + cache hit (no bench); `auto` + miss → bench
      once, cache written; two concurrent calls in one process → one provision,
      one start; second process waiting on the lock sees the record written by
      the first and returns `reused` (simulate: fake readRecords returns empty
      on the first read, the record on the second); provision throws → error
      propagates and the lock is released; `inFlight` reports the provision
      phase while running and `undefined` after.
- [ ] **Step 2:** FAIL. **Step 3:** implement. **Step 4:** PASS + tsc + eslint.
- [ ] **Step 5:** commit
      `feat(embedding): llama-server pool dispatcher ensures a running pool per model (<bead>)`.

### Task 5: Provider managed mode + factory wiring (BREAKING)

**Files:**

- Modify: `src/core/adapters/embeddings/llama-server/provider.ts`
  (`LlamaServerEmbeddingsDeps`, constructor, `embedAcrossEndpoints` entry,
  `revivePeers`, `syncProbeTimer`/`probeHealth` per Task 0 result),
  `src/core/adapters/embeddings/factory.ts` (`case "llama-server"`,
  `managedPoolReviver`)
- Test: add blocks to `tests/core/adapters/embeddings/llama-server/*.test.ts`
  (find the provider test files with
  `find_symbol(contains: ["LlamaServerEmbeddings("])` over `tests/`),
  `tests/core/adapters/embeddings/factory.test.ts`

**Produces:**

```ts
interface LlamaServerEmbeddingsDeps {
  /* existing */
  /** Managed mode: endpoints come from the dispatcher; baseUrls is ignored. */
  resolveEndpoints?: () => Promise<string[]>;
  /** Managed mode: the in-flight ensure phase, to fail fast with LlamaServerPoolProvisioningError. */
  provisioningState?: () => { phase: string; percent?: number } | undefined;
}
// factory: EmbeddingConfig gains `llamaServerManaged?: boolean` (set by Task 6). true →
//   new LlamaServerEmbeddings(model, dims, rl, "", fallback, key, { ..., resolveEndpoints, provisioningState, reviveEndpoints: undefined })
//   where resolveEndpoints = async () => (await dispatcher.ensurePool(model)).endpoints
// false/absent → today's construction (external).
```

Behaviour: first `embedBatch`/`embed`/`resolveModelInfo` in managed mode awaits
`resolveEndpoints()` once (single-flight), rebuilds `this.pool` peers from the
result, logs `[llama-server] mode: managed <model> ×<N>`; while it is pending
and `provisioningState()` is defined, a call whose wait budget is shorter than
the remaining cold start throws
`LlamaServerPoolProvisioningError(model, phase, percent)`. Outage with all peers
down → `revivePeers` calls `resolveEndpoints` again (same rearm rules:
`LLAMA_SERVER_REVIVE_REARM_MS` on success, `∞` on failure). If Task 0 says
`healthWakes: true`, the managed-mode background probe uses
`portAcceptsConnection` instead of `/health`. External mode stays byte-identical
in behaviour; `EMBEDDING_PROVIDER=llama-server` with no URL becomes managed
unless the default URL serves the model (decided in Task 6).

- [ ] **Step 1 (RED):** managed provider embeds against endpoints returned by
      `resolveEndpoints` (fake fetch records URLs); `resolveEndpoints` called
      once for 5 concurrent batches; all peers down → second `resolveEndpoints`
      call, then success; failure → no third call; provisioning in flight →
      `LlamaServerPoolProvisioningError` carrying phase; external mode with
      `resolveEndpoints` absent → unchanged (existing tests already pin it).
      Factory: `llamaServerManaged: true` builds a managed provider (no
      `reviveEndpoints`); absent → external with `reviveEndpoints` as today.
- [ ] **Step 2:** FAIL. **Step 3:** implement. **Step 4:** PASS + tsc + eslint.
- [ ] **Step 5:** commit
      `feat(embedding)!: managed llama-server mode resolves endpoints from the pool dispatcher (<bead>)`
      with footer
      `BREAKING CHANGE: EMBEDDING_PROVIDER=llama-server without EMBEDDING_BASE_URL now uses http://localhost:8080 only when it serves EMBEDDING_MODEL; otherwise tea-rags starts a managed pool. Set EMBEDDING_BASE_URL to keep a server with another model.`

### Task 6: Provider auto-detect + config

**Files:**

- Create: `src/bootstrap/embedding-provider-choice.ts`
- Modify: `src/bootstrap/config/schemas.ts` (provider: drop
  `.default("ollama")`, keep the enum, optional),
  `src/bootstrap/config/parse.ts` (new env vars),
  `src/core/contracts/types/config.ts` (`EmbeddingConfig`: `provider?`,
  `llamaServerManaged?`, `llamaServerInstances?`, `llamaServerIdleSeconds?`),
  `src/core/domains/maintenance/registry/env-groups.ts` (two env names)
- Test: `tests/bootstrap/embedding-provider-choice.test.ts`, add blocks to the
  schema/parse tests and the env-groups test

**Produces:**

```ts
export interface EmbeddingProviderChoiceDeps {
  fetch: (input: string, init?: RequestInit) => Promise<Response>;
  probeTimeoutMs?: number; // default 1000
  log?: (line: string) => void;
}
/** Decide provider + managed flag; config with an explicit provider is returned as-is (no probe). */
export async function resolveEmbeddingProviderChoice(
  config: EmbeddingConfig,
  deps: EmbeddingProviderChoiceDeps,
): Promise<EmbeddingConfig>;
```

Order (spec §1–2): provider explicit and ≠ llama-server → return unchanged.
provider `llama-server` + baseUrl set → external. provider `llama-server`, no
baseUrl → `GET LLAMA_SERVER_DEFAULT_URL/props`,
`servedModelMatches(model, props)` → external at that URL, else
`llamaServerManaged: true`. provider unset → same llama probe → external; else
`GET http://localhost:11434/api/tags` lists the model (`name` equals model,
`:latest` normalisation like Ollama) → `provider: "ollama"`; else
`provider: "llama-server", llamaServerManaged: true`. Each probe bounded by
`AbortSignal.timeout(probeTimeoutMs)`; any error = "not found". Logs the
decision once. Model default when unset: the existing
`unclemusclez/jina-embeddings-v2-base-code:latest`. Every place that read
`config.provider` as always-defined must now go through the resolved config —
find them with
`find_symbol(contains: [".provider"], pathPattern: "src/{bootstrap,core}/**")`.

- [ ] **Step 1 (RED):** explicit `openai` → no fetch at all; explicit
      `llama-server` + URL → no fetch, external; `:8080` answers `/props` with
      the model → external; `:8080` answers with ANOTHER model → managed
      (negative); `:8080` answers non-JSON (foreign server) → not external
      (negative); unset + Ollama lists the model → `ollama`; unset + Ollama
      without the model → managed llama-server (negative); timeouts → managed;
      registry write never called (pass a spy registry where the resolver is
      used in Task 7; here assert the function is pure: returns a new object,
      input untouched). Schema: provider omitted parses to `undefined`;
      `LLAMA_SERVER_INSTANCES=auto|3` parse, `1` rejected;
      `LLAMA_SERVER_IDLE_SECONDS` default 300, `-1` accepted. env-groups: both
      names in the embedding group.
- [ ] **Step 2:** FAIL. **Step 3:** implement. **Step 4:** PASS + tsc + eslint.
- [ ] **Step 5:** commit
      `feat(embedding): auto-detect the embedding provider when none is configured (<bead>)`.

### Task 7: Bootstrap wiring — auto-detect, dispatcher, eager ensure, infraHealth

High blast radius (`src/bootstrap/factory.ts` fanOut 34): one dedicated Task,
minimal edits, explicit tests.

**Files:**

- Modify: `src/bootstrap/factory.ts` (await `resolveEmbeddingProviderChoice`
  before `buildEmbeddingBinding`; construct ONE `LlamaServerPoolDispatcher` per
  process from `productionLlamaServerPoolsDeps` + production provisioner deps;
  pass it through `EmbeddingPaths`/factory),
  `src/bootstrap/embedding-binding.ts` (eager `ensurePool` fire-and-forget for
  managed providers; errors logged, never thrown at startup),
  `src/bootstrap/registry-collection-embeddings-resolver.ts` (same resolver for
  per-project env)
- Modify: the infra-health builder that renders
  `Embedding (llama-server): available (...)` (locate with
  `find_symbol(contains: ["Embedding (", "infraHealth"])`) — add `provisioning`
  (phase, percent), `degraded` (last warning cause), `failed` (error + hint) for
  managed mode; the `prime` digest renders the same line.
- Test: add blocks next to the existing tests of each modified file.

Rules: the dispatcher is created once and shared by the process provider and
every registry-built provider; `EmbeddingModelGuard` is constructed exactly as
today (spec §7). Add one test: managed provider for model B on a collection
indexed with model A → the existing mismatch error, same type and remedy, and no
reindex triggered. The provisioner's `onWarning` feeds `pipelineLog` + stderr
`[llama-server] warning: …` and the infra-health `degraded` state.

- [ ] **Step 1 (RED):** startup with managed config calls `ensurePool` once in
      the background and the binding's `ready` does NOT await it; startup with
      explicit openai builds no dispatcher; infra health shows `provisioning`
      while `inFlight` is defined, `failed` with the hint after a provision
      error, `degraded` after a warning; guard mismatch test above; registry
      resolver: two projects with managed configs share one dispatcher.
- [ ] **Step 2:** FAIL. **Step 3:** implement. **Step 4:** PASS + tsc + eslint.
- [ ] **Step 5:** commit
      `feat(bootstrap): wire the llama-server pool dispatcher and report provisioning health (<bead>)`.

### Task 8: CLI `ensure`, `ensure --all`, `status`

**Files:**

- Modify: `src/cli/commands/llama-server-pools.ts`, the commander registration
  of `llama-server start|stop|status` (locate with
  `find_symbol(contains: ["runLlamaServerStatus"])` over `src/cli/`)
- Test: add blocks to `tests/cli/commands/llama-server-pools.test.ts`,
  `tests/cli/commands/llama-server-subcommands.test.ts`

**Produces:**

```ts
export async function runLlamaServerEnsure(
  args: { model?: string; all?: boolean },
  deps: LlamaServerPoolsCommandDeps & {
    dispatcher: Pick<LlamaServerPoolDispatcher, "ensurePool">;
    managedModels: () => Promise<string[]>; // process env + every registry project resolving to managed llama-server
  },
): Promise<void>; // one JSON line per model: { model, endpoints, instances, outcome }; exit code 1 if any failed, others still ensured
```

`--model` default: `EMBEDDING_MODEL` or the default reference. `status` adds per
instance `sleeping: boolean | null` (from the `/props` flag Task 0 found; `null`
when the build exposes none) and
`benchCache: { chosenInstances, measuredAt } | null`.

- [ ] **Step 1 (RED):** ensure one model → one JSON line; `--all` with two
      models, one failing → both attempted, two lines, the failure carries the
      error hint, non-zero exit; `--all` dedups models; status sleeping true /
      false / null; subcommand registration parses `ensure --all`.
- [ ] **Step 2:** FAIL. **Step 3:** implement. **Step 4:** PASS + tsc + eslint.
- [ ] **Step 5:** commit
      `feat(cli): llama-server ensure and sleeping status (<bead>)`.

### Task 9: CLI `autostart enable|disable|status`

**Files:**

- Create: `src/cli/commands/llama-server-autostart.ts`
- Modify: commander registration (same place as Task 8)
- Test: `tests/cli/commands/llama-server-autostart.test.ts`

**Produces:**

```ts
export interface LlamaServerAutostartDeps {
  platform: NodeJS.Platform;
  home: string;
  uid: number;
  nodePath: string; // process.execPath
  cliPath: string; // realpath of the CLI entry (build/cli/index.js)
  writeFile: (path: string, text: string) => Promise<void>;
  removeFile: (path: string) => Promise<void>;
  exists: (path: string) => boolean;
  listDir: (path: string) => string[];
  exec: (
    cmd: string,
    args: string[],
  ) => Promise<{ code: number; stdout: string }>;
  out: (line: string) => void;
}
export async function runLlamaServerAutostart(
  action: "enable" | "disable" | "status",
  deps: LlamaServerAutostartDeps,
): Promise<void>;
```

Per spec §10: macOS plist
`~/Library/LaunchAgents/com.tea-rags.llama-server-dispatcher.plist`,
`ProgramArguments = [nodePath, cliPath, "llama-server", "ensure", "--all"]`,
`RunAtLoad` true, NO `KeepAlive`, logs
`~/.tea-rags/logs/llama-server-dispatcher.log`; enable = write →
`launchctl bootout gui/<uid>/<label>` (ignore failure) →
`launchctl bootstrap gui/<uid> <plist>`; disable = bootout + remove. Linux:
`~/.config/systemd/user/tea-rags-llama-server-dispatcher.service`,
`Type=oneshot`, `ExecStart=` quoted argv (reuse the quoting of `systemdExec`
from `llama-server-command-format.ts` — export it, do not copy it),
`systemctl --user daemon-reload` + `enable`; disable = `disable` + remove.
Windows:
`schtasks /Create /TN "tea-rags llama-server dispatcher" /SC ONLOGON /TR "<node> <cli> llama-server ensure --all" /F`
as the current user (no `/RU SYSTEM`); disable = `/Delete /F`. Status: artefact
path + exists, loaded (macOS `launchctl print gui/<uid>/<label>` code 0; Linux
`systemctl --user is-enabled`; Windows `schtasks /Query /TN`),
`nodePath`/`cliPath` recorded in the artefact still exist, legacy agents
`com.tea-rags.llama-server.<port>.plist` listed, macOS hint
`sfltool dumpbtm | grep -A3 node`.

- [ ] **Step 1 (RED):** per OS: enable writes the expected artefact (assert
      exact argv, no `/bin/sh`, no `KeepAlive`), runs the expected commands in
      order; re-enable boots out first; disable removes; status reports missing
      node path after an asdf upgrade (exists → false); legacy per-port plists
      listed; Windows task has no `SYSTEM`.
- [ ] **Step 2:** FAIL. **Step 3:** implement. **Step 4:** PASS + tsc + eslint.
- [ ] **Step 5:** commit
      `feat(cli): llama-server autostart agent for the pool dispatcher (<bead>)`.

### Task 12: llama-server binary currency (bd tea-rags-mcp-lfs8e.13)

Owner follow-up, 2026-12-14: keep the managed binary current the way
`adapters/qdrant/embedded/` keeps Qdrant current (`isBinaryUpToDate`,
`assertNoDowngrade`, `evictStaleDaemon`, `warnIfStaleBinary`). Runs after Tasks
2 and 4, before Task 10.

**Files:**

- Modify: `src/core/adapters/llama-server/pools/pool-provisioner.ts`,
  `pools/pool-dispatcher.ts`, `src/core/adapters/llama-server/binary.ts`
- Create: `src/core/adapters/llama-server/install/build-currency.ts`
- Test: new `tests/core/adapters/llama-server/install/build-currency.test.ts`,
  added blocks in the provisioner and dispatcher tests

**Rules:**

1. Managed binary = the pinned `LLAMA_CPP_BUILD` install
   (`<dataDir>/llama.cpp/<build>-<backend>`). The provisioner installs it when
   absent, even when an older managed build or a PATH llama-server exists. An
   explicit `LLAMA_SERVER_PATH` stays user-owned: used as-is, one warning when
   its `--version` build differs from the pin.
2. `ensurePool`: a record whose `binary` or `args` differ from the current
   pinned binary and `buildPoolLaunchArgs` output is stale → restart it on the
   same ports with the current binary and args (outcome `"upgraded"`), logged as
   `[llama-server] pool <model> is stale (binary <old> → <new>); restarting`.
3. An installed managed build newer than the pin is kept and used, with a
   warning; never downgrade.
4. After an upgrade, delete `<build>-<backend>` dirs that no pool record
   references.

**Interfaces — Produces:**

```ts
export function parseLlamaCppBuild(dirOrVersion: string): number | null; // "b12032-metal" | "version: 0.5.0 (build 11146, …)" → 12032 | 11146
export function chooseManagedLlamaServerBuild(
  installed: string[],
  pinned: string,
): { use: string; install: boolean; newerThanPin: boolean };
export async function pruneUnreferencedLlamaCppBuilds(
  dataDir: string,
  referencedBinaries: string[],
): Promise<string[]>; // removed dirs
// LlamaServerPoolEnsureOutcome gains "upgraded"
```

- [ ] **Step 1 (RED):** build parsing (dir name, `--version` output, garbage →
      null); choice: pinned present → use it, no install; only older → install
      pinned; newer than pin → use newer, `newerThanPin` (negative: no install);
      PATH binary ignored for managed mode unless no network install is possible
      (negative); `LLAMA_SERVER_PATH` used as-is with one warning on build
      mismatch; dispatcher: stale binary → restart on same ports, outcome
      `upgraded`; stale args only → same; current record → `reused` (negative);
      prune keeps referenced dirs (negative) and removes the rest.
- [ ] **Step 2:** FAIL. **Step 3:** implement. **Step 4:** PASS + tsc + eslint.
- [ ] **Step 5:** commit
      `feat(embedding): keep the managed llama-server build current (lfs8e.13)`.

### Task 10: Documentation

**Files:** `website/docs/` pages that document the llama-server provider and env
vars (locate: `grep -rl "llama-server" website/docs`).

- [ ] Managed mode (name a model, nothing else), the auto-detect chain, the two
      new env vars, `ensure`, `autostart`, the BREAKING note, the guard error on
      a model switch. Commit
      `docs(website): managed llama-server pools (<bead>)`.

### Task 11: Orchestrator gate — coverage, live validation, cleanup

- [ ] Merge all Task branches into main; `npm install && npm run build`;
      `npm run test:coverage` once; fix findings as separate commits.
- [ ] Live validation (spec "Live validation", user-authorized 2026-12-14) with
      an isolated `TEA_RAGS_DATA_DIR=/tmp/tr-dispatcher-live` and
      `node build/cli/index.js`: cold start, idle sleep RSS, two concurrent cold
      processes, model switch + guard error, network failure. Record numbers in
      each bead (`bd comment`), then close.
- [ ] After everything works (user order): stop every tea-rags-managed
      llama-server (`tea-rags llama-server stop`), boot out and remove the
      legacy `~/Library/LaunchAgents/com.tea-rags.llama-server.<port>.plist`
      agents, kill remaining llama-server processes they started. Before that,
      switch any registry project whose `EMBEDDING_BASE_URL` points at a legacy
      port to managed mode, and ask the user first (shared config).
