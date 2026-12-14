/**
 * `tea-rags llama-server start|stop|status|bench|ensure` — managed llama-server pools: one
 * catalog model on N detached instances bound to random loopback ports,
 * recorded in `<data dir>/llama-server/pools.json`. Work runs over injected
 * deps so tests use object literals.
 */

import { homedir } from "node:os";
import { join } from "node:path";

import { parseAppConfigZod } from "../../bootstrap/config/index.js";
import { resolveEmbeddingProviderChoice } from "../../bootstrap/embedding-provider-choice.js";
import {
  benchPoolThroughput,
  chooseInstanceCount,
  CollectionRegistry,
  createLlamaServerPoolBenchEmbed,
  defaultPoolBenchMaxInstances,
  fetchLlamaServerProps,
  LlamaServerPools,
  productionLlamaServerPoolDispatcher,
  productionLlamaServerPoolsDeps,
  resolveRegistryEnv,
  type CollectionEntry,
  type LlamaServerPoolDispatcher,
  type LlamaServerPoolProvisionEvent,
  type LlamaServerPoolThroughputSample,
} from "../../core/api/index.js";
import { DEFAULT_OLLAMA_EMBEDDING_MODEL, InvalidParameterError, TeaRagsError } from "../../core/api/public/index.js";
import { whichOnPath } from "./llama-server-install.js";

/** A pool below two instances leaves the provider no endpoint to fail over to. */
const MIN_POOL_INSTANCES = 2;

/** LLAMA_SERVER_IDLE_SECONDS default, for a config that leaves it unset. */
const DEFAULT_LLAMA_SERVER_IDLE_SECONDS = 300;

export interface LlamaServerPoolsCommandDeps {
  pools: Pick<LlamaServerPools, "start" | "stop" | "status" | "endpointsFor">;
  out: (line: string) => void;
  embed: (endpoints: string[], texts: string[]) => Promise<void>;
  now: () => number;
  /** An instance's `/props` (undefined = no answer); absent → `status` prints liveness only. */
  fetchProps?: (endpoint: string) => Promise<{ sleeping?: boolean } | undefined>;
}

export interface LlamaServerBenchArgs {
  model: string;
  /** Highest count to bench; default {@link defaultPoolBenchMaxInstances} of this host. */
  maxInstances?: number;
  slots: number;
  gpuLayers: number;
  flashAttention: boolean;
}

/** The bench's highest count: the flag, else this host's default; below 2 there is nothing to choose between. */
function resolveBenchMaxInstances(maxInstances: number | undefined): number {
  const resolved = maxInstances ?? defaultPoolBenchMaxInstances({ platform: process.platform, arch: process.arch });
  if (!Number.isInteger(resolved) || resolved < MIN_POOL_INSTANCES) {
    throw new InvalidParameterError("max-instances", `--max-instances must be an integer ≥ ${MIN_POOL_INSTANCES}`);
  }
  return resolved;
}

/** Bench the pool at 1..maxInstances; prints ONE JSON line `{ model, results, chosenInstances }`. Leaves no pool running. */
export async function runLlamaServerBench(
  args: LlamaServerBenchArgs,
  deps: LlamaServerPoolsCommandDeps,
): Promise<void> {
  const results = await benchPoolThroughput(
    { ...args, maxInstances: resolveBenchMaxInstances(args.maxInstances) },
    deps,
  );
  deps.out(JSON.stringify({ model: args.model, results, chosenInstances: chooseInstanceCount(results) }));
}

export interface LlamaServerStartArgs {
  model: string;
  /** A count ≥ 2, or `"auto"`: bench 1..maxInstances first and start the chosen count. */
  instances: number | "auto";
  /** Highest count `"auto"` benches; default {@link defaultPoolBenchMaxInstances} of this host. */
  maxInstances?: number;
  slots: number;
  gpuLayers: number;
  flashAttention: boolean;
}

/** Start the pool; prints ONE JSON line `{ model, endpoints, instances }`, plus `bench` results under `--instances auto`. */
export async function runLlamaServerStart(
  args: LlamaServerStartArgs,
  deps: LlamaServerPoolsCommandDeps,
): Promise<void> {
  const { instances: requested, maxInstances, ...launch } = args;
  let bench: LlamaServerPoolThroughputSample[] | undefined;
  let instances: number;
  if (requested === "auto") {
    bench = await benchPoolThroughput({ ...launch, maxInstances: resolveBenchMaxInstances(maxInstances) }, deps);
    instances = chooseInstanceCount(bench);
  } else {
    if (!Number.isInteger(requested) || requested < MIN_POOL_INSTANCES) {
      throw new InvalidParameterError("instances", `--instances must be an integer ≥ ${MIN_POOL_INSTANCES} or auto`);
    }
    instances = requested;
  }
  const record = await deps.pools.start({ ...launch, instances });
  deps.out(
    JSON.stringify({
      model: record.model,
      endpoints: deps.pools.endpointsFor(record),
      instances: record.instances,
      ...(bench === undefined ? {} : { bench }),
    }),
  );
}

/** Parse the `--instances` flag: `auto`, or a number left for {@link runLlamaServerStart} to validate (NaN fails there). */
export function parseLlamaServerInstancesFlag(value: string | number): number | "auto" {
  return value === "auto" ? "auto" : Number(value);
}

/** Stop one model's pool, or every pool. */
export async function runLlamaServerStop(args: { model?: string }, deps: LlamaServerPoolsCommandDeps): Promise<void> {
  await deps.pools.stop(args.model);
  deps.out(`llama-server: stopped ${args.model ?? "every pool"}`);
}

/** `running` serves now; `sleeping` unloaded its weights after the idle timeout (the next embed wakes it); `down` does not answer. */
type LlamaServerInstanceState = "running" | "sleeping" | "down";

/** Probe a live instance's `/props` — which neither wakes a sleeping server nor resets its idle clock. */
async function instanceSleepState(
  alive: boolean,
  endpoint: string,
  fetchProps: NonNullable<LlamaServerPoolsCommandDeps["fetchProps"]>,
): Promise<{ state: LlamaServerInstanceState; sleeping: boolean | null }> {
  if (!alive) return { state: "down", sleeping: null };
  const props = await fetchProps(endpoint);
  if (props === undefined) return { state: "down", sleeping: null };
  if (props.sleeping === true) return { state: "sleeping", sleeping: true };
  return { state: "running", sleeping: props.sleeping ?? null };
}

/**
 * Print every recorded pool with each instance's liveness as JSON; with
 * `fetchProps`, each instance also carries `state` and `sleeping` (`null` when
 * the build reports no sleep flag or the instance does not answer).
 */
export async function runLlamaServerStatus(deps: LlamaServerPoolsCommandDeps): Promise<void> {
  const pools = await deps.pools.status();
  const { fetchProps } = deps;
  if (fetchProps === undefined) {
    deps.out(JSON.stringify(pools, null, 2));
    return;
  }
  const withSleep = await Promise.all(
    pools.map(async (pool) => ({
      ...pool,
      instances: await Promise.all(
        pool.instances.map(async (instance) => ({
          ...instance,
          ...(await instanceSleepState(instance.alive, `http://127.0.0.1:${instance.port}`, fetchProps)),
        })),
      ),
    })),
  );
  deps.out(JSON.stringify(withSleep, null, 2));
}

export interface LlamaServerEnsureArgs {
  /** Catalog id or Ollama reference; default EMBEDDING_MODEL, else the default reference. */
  model?: string;
  /** Every model a registered project embeds with through a managed pool. */
  all?: boolean;
}

export interface LlamaServerEnsureCommandDeps {
  dispatcher: Pick<LlamaServerPoolDispatcher, "ensurePool">;
  /** Distinct models of the registered projects that resolve to a managed llama-server. */
  managedModels: () => Promise<string[]>;
  env: Record<string, string | undefined>;
  out: (line: string) => void;
  err: (line: string) => void;
}

/**
 * Bring a managed pool to running: one model, or every managed model with
 * `--all` (sequentially). One JSON line per model `{ model, outcome, endpoints,
 * instances }`. A single model's typed error propagates; under `--all` a
 * failure prints `{ model, outcome: "failed", error, hint }`, the rest still
 * run, and the exit code is 1. Returns the exit code.
 */
export async function runLlamaServerEnsure(
  args: LlamaServerEnsureArgs,
  deps: LlamaServerEnsureCommandDeps,
): Promise<number> {
  if (args.all === true && args.model !== undefined) {
    throw new InvalidParameterError("model", "--model and --all are mutually exclusive");
  }
  const ensureOne = async (model: string): Promise<void> => {
    const result = await deps.dispatcher.ensurePool(model);
    deps.out(
      JSON.stringify({
        model,
        outcome: result.outcome,
        endpoints: result.endpoints,
        instances: result.record.instances.length,
      }),
    );
  };
  if (args.all !== true) {
    await ensureOne(args.model ?? deps.env.EMBEDDING_MODEL ?? DEFAULT_OLLAMA_EMBEDDING_MODEL);
    return 0;
  }
  let exitCode = 0;
  for (const model of await deps.managedModels()) {
    try {
      await ensureOne(model);
    } catch (error) {
      if (!(error instanceof TeaRagsError)) throw error;
      deps.out(JSON.stringify({ model, outcome: "failed", error: error.message, hint: error.hint }));
      exitCode = 1;
    }
  }
  return exitCode;
}

/** Percent lines are printed once per new tenth, so a large download stays a handful of lines. */
const PROGRESS_PERCENT_STEP = 10;

/** A provisioner event sink printing `llama-server ensure <model>: <phase>[ <percent>%]` on a phase change or a new tenth. */
export function createLlamaServerProvisionProgressPrinter(
  err: (line: string) => void,
): (e: LlamaServerPoolProvisionEvent) => void {
  const last = new Map<string, { phase: string; tenth: number }>();
  return (e) => {
    const tenth = e.percent === undefined ? -1 : Math.floor(e.percent / PROGRESS_PERCENT_STEP);
    const previous = last.get(e.model);
    if (previous?.phase === e.phase && previous.tenth === tenth) return;
    last.set(e.model, { phase: e.phase, tenth });
    err(`llama-server ensure ${e.model}: ${e.phase}${e.percent === undefined ? "" : ` ${e.percent}%`}`);
  };
}

export interface LlamaServerManagedModelsDeps {
  entries: () => CollectionEntry[];
  /** The entry's registry env replayed over nothing — the project's own stamp. */
  resolveEnv: (entry: CollectionEntry) => Record<string, string>;
  /** Provider auto-detect for a provider-unset project's model (8080 `/props`, then Ollama). */
  choose: (model: string) => Promise<{ llamaServerManaged?: boolean }>;
}

/**
 * Distinct models of the registered projects whose embeddings come from a
 * managed pool: an explicit `llama-server` without `EMBEDDING_BASE_URL`, or no
 * provider at all when the auto-detect (asked once per distinct model) says
 * managed. Ollama, remote APIs and an external llama-server are skipped.
 */
export async function listLlamaServerManagedModels(deps: LlamaServerManagedModelsDeps): Promise<string[]> {
  const managed = new Set<string>();
  const autoDetect = new Set<string>();
  for (const entry of deps.entries()) {
    const env = deps.resolveEnv(entry);
    const model = env.EMBEDDING_MODEL ?? DEFAULT_OLLAMA_EMBEDDING_MODEL;
    const provider = env.EMBEDDING_PROVIDER;
    if (provider === undefined) autoDetect.add(model);
    else if (provider === "llama-server" && !env.EMBEDDING_BASE_URL) managed.add(model);
  }
  for (const model of autoDetect) {
    if (managed.has(model)) continue;
    if ((await deps.choose(model)).llamaServerManaged === true) managed.add(model);
  }
  return [...managed];
}

/** The real dispatcher (LLAMA_SERVER_INSTANCES / LLAMA_SERVER_IDLE_SECONDS from the env) and the registry, read-only. */
export function productionLlamaServerEnsureCommandDeps(): LlamaServerEnsureCommandDeps {
  const dataDir = process.env.TEA_RAGS_DATA_DIR ?? join(homedir(), ".tea-rags");
  const err = (line: string): void => {
    process.stderr.write(`${line}\n`);
  };
  const { embedding } = parseAppConfigZod(process.env);
  const codeDefaults = parseAppConfigZod({ HOME: process.env.HOME, PATH: process.env.PATH }).embedding;
  return {
    dispatcher: productionLlamaServerPoolDispatcher({
      dataDir,
      env: process.env,
      which: whichOnPath,
      instances: embedding.llamaServerInstances ?? "auto",
      idleSeconds: embedding.llamaServerIdleSeconds ?? DEFAULT_LLAMA_SERVER_IDLE_SECONDS,
      onProvisionEvent: createLlamaServerProvisionProgressPrinter(err),
    }),
    managedModels: async () =>
      listLlamaServerManagedModels({
        entries: () => new CollectionRegistry(dataDir).list(),
        resolveEnv: (entry) => resolveRegistryEnv(entry, {}),
        choose: async (model) =>
          resolveEmbeddingProviderChoice(
            { ...codeDefaults, provider: undefined, baseUrl: undefined, model },
            { fetch: async (input, init) => fetch(input, init) },
          ),
      }),
    env: process.env,
    out: (line) => process.stdout.write(`${line}\n`),
    err,
  };
}

/** `slots` = the pool's `-np`: the bench keeps that many requests in flight per instance. */
export function productionLlamaServerPoolsCommandDeps(o: { slots?: number } = {}): LlamaServerPoolsCommandDeps {
  const dataDir = process.env.TEA_RAGS_DATA_DIR ?? join(homedir(), ".tea-rags");
  return {
    pools: new LlamaServerPools(productionLlamaServerPoolsDeps({ dataDir, env: process.env, which: whichOnPath })),
    out: (line) => process.stdout.write(`${line}\n`),
    embed: createLlamaServerPoolBenchEmbed({ fetch: async (input, init) => fetch(input, init), slots: o.slots ?? 1 }),
    now: Date.now,
    fetchProps: async (endpoint) =>
      fetchLlamaServerProps(endpoint, { fetch: async (input, init) => fetch(input, init) }),
  };
}
