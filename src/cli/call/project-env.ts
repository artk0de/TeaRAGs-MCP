/**
 * Registry env replay for `tea-rags call` (bd tea-rags-mcp-nxwsq).
 *
 * The in-process server `call` builds parses its config from `process.env`,
 * exactly like `tea-rags server` — but a real server is spawned with the MCP
 * config's env block, and `call` runs in a bare shell. Without a replay the
 * project's registry-recorded knobs never reach the composition: a project
 * indexed with codegraph on served no graph tools (`Unknown tool`), and
 * `get_index_status` reported a false `CODEGRAPH_ENABLED: true -> false` drift.
 *
 * The replay is the one `index-codebase` and the auto-update runner use
 * (`resolveProjectEnv`, rebuild mode: an explicit shell export wins, the
 * registry fills only unset groups; the app then resolves each read live). Unlike `index-codebase`, `call` never
 * borrows ANOTHER project's env for an unregistered target — it queries an
 * existing index, so there is no "new project" to seed.
 */

import {
  ConfigValueInvalidError,
  type App,
  type CollectionEntry,
  type RegistryLookup,
} from "../../core/api/public/index.js";

/** The request fields a tool addresses its project by — the MCP tool contract. */
function stringParam(params: Record<string, unknown>, key: string): string | undefined {
  const value = params[key];
  return typeof value === "string" && value !== "" ? value : undefined;
}

/**
 * The registered project a call targets: the `project` alias, else the
 * `collection`, else the entry whose index the server reads for the `path`
 * param, else for the cwd. A path or cwd resolves the way the server resolves a
 * request path (`resolveWorkingTree`): a linked worktree nobody registered
 * reads its repository's index, so its env is that entry's — the MCP contract
 * lets `path` alone address a worktree. Null when the target is not registered
 * or the path does not validate (the tool reports the bad path itself).
 *
 * The path→entry capability arrives as an injection typed by the App method
 * (bd tea-rags-mcp-nkstp — the 89k7k.9 playbook): this module is a leaf and
 * holds no edge onto the api assembly barrel; the `call` command constructs
 * the resolver and passes it, and a wired App satisfies the same type
 * directly.
 */
export async function resolveCallProjectEntry(
  registry: RegistryLookup,
  params: Record<string, unknown>,
  cwd: string,
  resolveBaseIndexEntry: App["resolveBaseIndexEntry"],
): Promise<CollectionEntry | null> {
  const project = stringParam(params, "project");
  if (project) return registry.findByName(project);
  const collection = stringParam(params, "collection");
  if (collection) return registry.get(collection);
  try {
    return resolveBaseIndexEntry(registry, stringParam(params, "path") ?? cwd);
  } catch {
    // A path that does not validate addresses no entry; the tool itself
    // reports the bad path with its typed error.
    return null;
  }
}

/**
 * Seed `env` with the entry's registry env (identity fields + env snapshot +
 * Qdrant backend). Explicit values already in `env` win.
 *
 * @throws RegistryQdrantBackendUnresolvedError when the entry's records of its
 *   backend contradict each other — building the server on a half-applied env
 *   would query the wrong backend instead.
 */
export function applyCallProjectEnv(
  entry: CollectionEntry | null,
  env: NodeJS.ProcessEnv,
  resolveEnv: (entry: CollectionEntry | null, env: NodeJS.ProcessEnv) => Record<string, string>,
  guard?: CallProjectEnvReplayGuard,
): void {
  const overlay = resolveEnv(entry, env);
  if (guard && entry) dropUnparseableStampValues(entry, overlay, guard);
  Object.assign(env, overlay);
}

/**
 * Keeps an unparseable registry stamp from killing a read (bd
 * tea-rags-mcp-ov19c). A stamp value the config schema refuses — written
 * outside `set-env` by an older build — would make the in-process server's
 * config parse throw before any tool runs, so `get_index_status` could never
 * show the broken stamp it exists to report.
 */
export interface CallProjectEnvReplayGuard {
  /** One stamp value through the config schema (`assertRegistryEnvValueParses`); throws ConfigValueInvalidError when refused. */
  validateEnvValue: (key: string, value: string) => void;
  /** One stderr line. */
  notice: (text: string) => void;
}

/**
 * Remove from `overlay` every value the config schema refuses — the invocation
 * env's own value (or the code default) applies for that key instead — and
 * report the keys once, with the edit that repairs the stamp. Only the refused
 * keys drop: the rest of the stamp still has to address the right Qdrant
 * backend and embedding endpoint for the read to mean anything.
 */
function dropUnparseableStampValues(
  entry: CollectionEntry,
  overlay: Record<string, string>,
  guard: CallProjectEnvReplayGuard,
): void {
  const refusedKeys: string[] = [];
  const refusals: string[] = [];
  for (const [key, value] of Object.entries(overlay)) {
    try {
      guard.validateEnvValue(key, value);
    } catch (err) {
      if (!(err instanceof ConfigValueInvalidError)) throw err;
      refusedKeys.push(key);
      refusals.push(`${key}="${value}" (${err.message})`);
      delete overlay[key];
    }
  }
  if (refusedKeys.length === 0) return;
  const alias = entry.name ?? entry.collectionName;
  guard.notice(
    `tea-rags: project "${alias}" registry env has values the config refuses — ignored ${refusals.join(", ")}. ` +
      `Fix the stamp: tea-rags projects unset-env --name ${alias} ${refusedKeys.join(" ")} ` +
      `(or set-env --name ${alias} <KEY>=<value>).`,
  );
}

/**
 * Production wiring for `CallDeps.prepareProjectEnv`: the user's registry, the
 * process cwd and env. Both the registry and the env replay rule are passed in
 * by the `call` command (bd tea-rags-mcp-nkstp; k7kmu C3 extended the
 * injection to the registry runtime the contract barrel no longer re-exports)
 * — this leaf constructs no api runtime itself.
 */
export async function prepareCallProjectEnv(
  params: Record<string, unknown>,
  resolveBaseIndexEntry: App["resolveBaseIndexEntry"],
  deps: {
    /** Fresh registry over the user's data dir — per call, constructed by the composition actor. */
    registry: RegistryLookup;
    /** The registry env replay rule (`resolveProjectEnv` in rebuild mode), supplied by the actor. */
    resolveEnv: (entry: CollectionEntry | null, env: NodeJS.ProcessEnv) => Record<string, string>;
    /** Drops stamp values the config refuses instead of failing the call (bd tea-rags-mcp-ov19c). */
    guard?: CallProjectEnvReplayGuard;
  },
): Promise<void> {
  applyCallProjectEnv(
    await resolveCallProjectEntry(deps.registry, params, process.cwd(), resolveBaseIndexEntry),
    process.env,
    deps.resolveEnv,
    deps.guard,
  );
}
