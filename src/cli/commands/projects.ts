import { realpathSync } from "node:fs";
import { homedir } from "node:os";

import type { Argv, CommandModule } from "yargs";

import { assertRegistryEnvValueParses, resolveRegistryEnvCodeDefaults } from "../../bootstrap/config/index.js";
import {
  collectionHoldsCodegraphData,
  CollectionRegistry,
  isEmbeddingBindingEnvKey,
  ProjectRegistryOps,
  resolveDomainEnvCodeDefaults,
} from "../../core/api/index.js";
import {
  InvalidParameterError,
  PROJECT_NAME_RE,
  type App,
  type CollectionEntry,
  type QdrantManager,
  type StaleProjectEntry,
} from "../../core/api/public/index.js";
import { createColorizer, type Colorizer } from "../infra/color.js";
import {
  defaultQdrant,
  purgeChildFootprint,
  purgeCollectionFootprint,
  purgeFootprint,
  resolveDataDir,
  safeCount,
  type PurgeQdrantClient,
} from "./footprint-purge-report.js";
import { formatOrphansTable, formatProjectInfo, formatProjectsTable } from "./projects-format.js";

interface RegisterArgs {
  path: string;
  name: string;
  /** Repeatable `--env KEY=VALUE`. */
  env?: string[];
}
interface SetEnvArgs {
  name: string;
  assignments: string[];
}
interface UnsetEnvArgs {
  name: string;
  keys: string[];
}
/** Exactly one of `name` / `path` / `collection` — yargs enforces it, and the op re-checks. */
interface UnregisterArgs {
  name?: string;
  path?: string;
  collection?: string;
  purge?: boolean;
}
interface ListArgs {
  json?: boolean;
}
interface InfoArgs {
  name: string;
  json?: boolean;
}
interface OrphansArgs {
  json?: boolean;
}
interface GroupsArgs {
  json?: boolean;
}
interface PruneArgs {
  json?: boolean;
  purge?: boolean;
}

/** Narrow surface of QdrantManager that runOrphans needs (allows test injection). */
type QdrantSurface = Pick<QdrantManager, "listCollections" | "countPoints"> & {
  /**
   * Optional — older Qdrant servers or partial mocks may omit it.
   * Used to exclude physical collections that back an alias from the orphan list.
   */
  aliases?: Pick<QdrantManager["aliases"], "listAliases">;
  /**
   * Reads a collection's indexing marker — the lease a live build holds.
   * Optional for partial mocks; without it no collection counts as in flight.
   */
  getPoint?: QdrantManager["getPoint"];
};

/**
 * Collections neither registered nor backing an alias, minus the ones a live
 * run is building. A force reindex fills `<name>_v<N>` off to the side until it
 * flips the alias, so by name it IS an unregistered, unaliased collection; only
 * its lease (`isCollectionBuildInFlight`, the predicate
 * `cleanupOrphanedVersions` skips on, bd tea-rags-mcp-nrylk) tells it from a
 * leftover. Reporting it sent the operator to delete a build mid-run (bd
 * tea-rags-mcp-9ovlp). Shared by `projects orphans` and `doctor`.
 *
 * The predicate arrives as an injection (typed by the App method — bd
 * tea-rags-mcp-89k7k.9): callers hold `ProjectRegistryOps` from the api
 * surface and pass its method; an App satisfies the same type directly.
 */
export async function listOrphanPhysicalCollections(
  isBuildInFlight: App["isCollectionBuildInFlight"],
  client: Pick<QdrantSurface, "getPoint">,
  physicalCollectionNames: readonly string[],
  isAccounted: (physicalCollectionName: string) => boolean,
): Promise<string[]> {
  const candidates = physicalCollectionNames.filter((name) => !isAccounted(name));
  const { getPoint } = client;
  if (!getPoint) return candidates;
  const reader = { getPoint: getPoint.bind(client) };
  const inFlight = await Promise.all(candidates.map(async (name) => isBuildInFlight(reader, name)));
  return candidates.filter((_, index) => !inFlight[index]);
}

export function newOps(): { registry: CollectionRegistry; ops: ProjectRegistryOps } {
  const registry = new CollectionRegistry(resolveDataDir(), {
    envCodeDefaults: () => resolveRegistryEnvCodeDefaults(resolveDomainEnvCodeDefaults()),
    codegraphDataProbe: collectionHoldsCodegraphData,
  });
  return { registry, ops: new ProjectRegistryOps({ registry, validateEnvValue: assertRegistryEnvValueParses }) };
}

/**
 * `KEY=VALUE` tokens → a map, split on the FIRST `=` so a value may carry one.
 * A repeated key keeps its last value, as a shell `export` would.
 *
 * @throws InvalidParameterError on a token with no `=` or an empty key.
 */
export function parseEnvAssignments(tokens: readonly string[]): Record<string, string> {
  const env: Record<string, string> = {};
  for (const token of tokens) {
    const eq = token.indexOf("=");
    if (eq <= 0) throw new InvalidParameterError("env", `'${token}' is not KEY=VALUE`);
    env[token.slice(0, eq)] = token.slice(eq + 1);
  }
  return env;
}

/** Colors for stderr lines — gated on stderr's own TTY, not stdout's. */
function stderrColorizer(): Colorizer {
  return createColorizer({ isTTY: Boolean(process.stderr.isTTY) });
}

export async function runRegister(args: RegisterArgs): Promise<void> {
  const { ops } = newOps();
  try {
    const env = args.env && args.env.length > 0 ? parseEnvAssignments(args.env) : undefined;
    const result = await ops.register({ path: args.path, name: args.name, ...(env ? { env } : {}) });
    const c = createColorizer();
    process.stdout.write(
      `${c.ok(`Registered '${args.name}'`)} -> ${result.collectionName}${result.alreadyIndexed ? c.dim(" (already indexed)") : ""}\n`,
    );
  } catch (err) {
    process.stderr.write(`${stderrColorizer().alert(`projects register failed: ${(err as Error).message}`)}\n`);
    process.exit(1);
  }
}

/**
 * `tea-rags projects set-env --name <alias> KEY=VALUE...` — configure the env
 * the project's next index run replays (bd tea-rags-mcp-5uk75).
 */
export function runSetEnv(args: SetEnvArgs): void {
  editProjectEnv(args.name, "set-env", () => ({ set: parseEnvAssignments(args.assignments) }));
}

/** `tea-rags projects unset-env --name <alias> KEY...` — drop keys back to their defaults. */
export function runUnsetEnv(args: UnsetEnvArgs): void {
  editProjectEnv(args.name, "unset-env", () => ({ unset: args.keys }));
}

const NEXT_QUERY = "the next query (the registry watcher picks it up within ~2 s)";

/**
 * When an env edit takes effect, by key class (bd tea-rags-mcp-irq65): the
 * embedding binding re-resolves on the next query, everything else waits for
 * the next index run.
 */
function envEditTakesEffect(edit: { set?: Record<string, string>; unset?: string[] }): string {
  const keys = edit.set ? Object.keys(edit.set) : (edit.unset ?? []);
  const binding = keys.filter((key) => isEmbeddingBindingEnvKey(key));
  const rest = keys.filter((key) => !isEmbeddingBindingEnvKey(key));
  if (binding.length === 0) return "Applies from the next index run.";
  if (rest.length === 0) return `Applies from ${NEXT_QUERY}.`;
  return `${binding.join(", ")} apply from ${NEXT_QUERY}; ${rest.join(", ")} from the next index run.`;
}

function editProjectEnv(
  name: string,
  verb: "set-env" | "unset-env",
  buildEdit: () => { set?: Record<string, string>; unset?: string[] },
): void {
  const { ops } = newOps();
  try {
    const edit = buildEdit();
    ops.editEnv({ name, ...edit });
    const changed = edit.set ? Object.entries(edit.set).map(([k, v]) => `${k}=${v}`) : (edit.unset ?? []);
    const c = createColorizer();
    process.stdout.write(
      `${c.ok(`${verb === "set-env" ? "Set" : "Unset"} env of '${name}':`)} ${changed.join(" ")}\n` +
        `${c.dim(`${envEditTakesEffect(edit)} See 'tea-rags projects info --name ${name}'.`)}\n`,
    );
  } catch (err) {
    process.stderr.write(`${stderrColorizer().alert(`projects ${verb} failed: ${(err as Error).message}`)}\n`);
    process.exit(1);
  }
}

export async function runUnregister(args: UnregisterArgs, qdrant?: PurgeQdrantClient): Promise<void> {
  const { registry, ops } = newOps();
  const address = {
    ...(args.name !== undefined ? { name: args.name } : {}),
    ...(args.path !== undefined ? { path: args.path } : {}),
    ...(args.collection !== undefined ? { collection: args.collection } : {}),
  };
  const requested = args.name ?? args.path ?? args.collection ?? "";
  let entry: CollectionEntry | null;
  let children: CollectionEntry[] = [];
  let removed: boolean;
  let leftover: string | null = null;
  try {
    // Capture the entry before it is removed — the purge addresses its collection.
    entry = ops.findEntry(address);
    // Same for its sub-collection children: `unregister` takes them with the
    // parent, and once their entries are gone nothing names them.
    if (entry) children = registry.childrenOf(entry.collectionName);
    ({ removed } = await ops.unregister(address));
    if (!entry && args.purge) leftover = ops.unclaimedCollectionFor(address);
  } catch (err) {
    process.stderr.write(`${stderrColorizer().alert(`projects unregister failed: ${(err as Error).message}`)}\n`);
    process.exit(1);
  }
  const c = createColorizer();
  if (!removed || !entry) {
    // No entry, but `--purge` may still have a footprint to tear down: the one a
    // plain unregister left behind, addressed the way its hint said to.
    if (leftover !== null) {
      const purged = await purgeFootprint(
        { name: requested, collectionName: leftover, registry, ...(args.path ? { path: args.path } : {}) },
        qdrant,
        "leftover",
      );
      if (purged) return;
    }
    process.stdout.write(`${c.warn(`'${requested}' was not registered`)}\n`);
    return;
  }
  const label = unregisterLabel(entry);
  const { collectionName } = entry;
  if (args.purge) {
    // Children first, each on its own: one child's failed purge must not leave
    // its siblings or the parent behind.
    for (const child of children) await purgeChildFootprint(child, registry, qdrant);
    await purgeFootprint(
      { name: label, collectionName, registry, ...(entry.path ? { path: entry.path } : {}) },
      qdrant,
      "registered",
    );
    return;
  }
  process.stdout.write(
    `${c.ok(`Removed '${label}' from registry.`)} ${c.warn(`Note: Qdrant collection '${collectionName}' is still present. Run 'tea-rags projects unregister ${leftoverAddressFlag(ops, entry)} --purge' to remove it.`)}\n`,
  );
  for (const child of children) {
    process.stdout.write(
      `${c.warn(`Note: sub-collection '${child.collectionName}' is still present. Run 'tea-rags projects unregister --collection ${child.collectionName} --purge' to remove it.`)}\n`,
    );
  }
}

/**
 * How an unregister message names the project. `index-codebase <path>`
 * registers WITHOUT an alias (bd tea-rags-mcp-usbb5), so a nameless entry is
 * named by the directory it was registered at — what the user typed.
 */
function unregisterLabel(entry: CollectionEntry): string {
  return entry.name ?? (entry.path || entry.collectionName);
}

/**
 * The flag that reaches this entry's footprint AFTER the entry is gone — never
 * `--name`, which dies with the entry. Which address survives is the op's call
 * (`ProjectRegistryOps#leftoverAddress`), so the hint and the purge that
 * follows it read the same rule.
 */
function leftoverAddressFlag(ops: ProjectRegistryOps, entry: CollectionEntry): string {
  const address = ops.leftoverAddress(entry);
  return "path" in address ? `--path ${shellQuote(address.path)}` : `--collection ${address.collection}`;
}

/** Quote a path for a copy-pasteable hint only when the shell would split or expand it. */
function shellQuote(value: string): string {
  return /^[\w@%+=:,./-]+$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`;
}

export function runList(args: ListArgs): void {
  const { registry } = newOps();
  const list = registry.list();
  if (args.json) {
    process.stdout.write(`${JSON.stringify(list, null, 2)}\n`);
    return;
  }
  if (list.length === 0) {
    process.stdout.write("(no projects registered)\n");
    return;
  }
  const colorizer = createColorizer();
  process.stdout.write(formatProjectsTable(list, { now: new Date(), colorizer, home: homedir() }));
}

/**
 * List the project groups `register_group` writes (bd tea-rags-mcp-v7yya). JSON
 * is the `{ <group>: [members] }` map `list_projects` answers; text marks a
 * member no registered project carries — unregistering a project never
 * rewrites a group, so a stale member is a real state.
 */
export function runGroups(args: GroupsArgs): void {
  const { registry } = newOps();
  const groups: Record<string, string[]> = {};
  for (const name of registry.groupNames()) groups[name] = [...(registry.groupMembers(name) ?? [])];
  if (args.json) {
    process.stdout.write(`${JSON.stringify(groups, null, 2)}\n`);
    return;
  }
  const names = Object.keys(groups);
  if (names.length === 0) {
    process.stdout.write("(no project groups)\n");
    return;
  }
  const label = (member: string): string =>
    registry.findByName(member) === null ? `${member} (not registered)` : member;
  for (const name of names) process.stdout.write(`${name}: ${groups[name].map(label).join(", ")}\n`);
}

export function runInfo(args: InfoArgs): void {
  const { registry } = newOps();
  const entry: CollectionEntry | null = registry.findByName(args.name);
  if (!entry) {
    process.stderr.write(`${stderrColorizer().alert(`'${args.name}' was not registered`)}\n`);
    process.exit(1);
    return;
  }

  // Compute live realpath. Missing on disk → null sentinel rendered as
  // "(missing on disk)" in text mode and omitted from JSON. Audit #13.
  let realpath: string | null;
  try {
    realpath = realpathSync(entry.path);
  } catch {
    realpath = null;
  }
  const realpathDiffers = realpath !== null && realpath !== entry.path;

  if (args.json) {
    const payload: Record<string, unknown> = { ...entry };
    if (realpathDiffers) {
      payload.realpath = realpath;
    }
    process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
    return;
  }

  process.stdout.write(formatProjectInfo(entry, realpath, createColorizer()));
}

/**
 * List Qdrant collections that are not represented in the project registry.
 * Read-only — does not mutate either side. Audit #8 listing half.
 *
 * `qdrant` is an injection point: production code constructs a real
 * QdrantManager via parseAppConfig + resolveQdrantUrl; tests pass a mock.
 */
export async function runOrphans(args: OrphansArgs, qdrant?: QdrantSurface): Promise<void> {
  const { registry, ops } = newOps();
  const client = qdrant ?? (await defaultQdrant());
  const registered = new Set(registry.list().map((e) => e.collectionName));

  // Aliased-to physical collections must NOT appear as orphans — they back a
  // registered (or unregistered) alias and removing them destroys live data.
  // Qdrant's listCollections returns physical names (e.g. `code_8b243ffe_v2`);
  // the registry stores alias names (e.g. `code_8b243ffe`). Subtract the alias
  // targets so the user is never told a live backing collection is "orphaned".
  let aliasedTargets = new Set<string>();
  try {
    const aliases = (await client.aliases?.listAliases()) ?? [];
    aliasedTargets = new Set(aliases.map((a) => a.collectionName));
  } catch {
    // Best-effort fallback — older Qdrant servers without alias support fall
    // back to pre-fix behaviour (all physical names visible).
  }

  const physicalCollectionNames = await client.listCollections();
  const orphanPhysicalCollectionNames = await listOrphanPhysicalCollections(
    ops.isCollectionBuildInFlight.bind(ops),
    client,
    physicalCollectionNames,
    (physicalCollectionName) => registered.has(physicalCollectionName) || aliasedTargets.has(physicalCollectionName),
  );

  const rows = await Promise.all(
    orphanPhysicalCollectionNames.map(async (physicalCollectionName) => ({
      collectionName: physicalCollectionName,
      chunksCount: await safeCount(client, physicalCollectionName),
    })),
  );

  if (args.json) {
    process.stdout.write(`${JSON.stringify(rows, null, 2)}\n`);
    return;
  }

  if (rows.length === 0) {
    process.stdout.write("(no orphan collections)\n");
    return;
  }

  process.stdout.write(formatOrphansTable(rows, createColorizer()));
}

/** One stale entry as a line: collection, alias, path, chunks, what happens to it. */
function staleLine(entry: StaleProjectEntry, status: string): string {
  return `${entry.collectionName}\t${entry.name ?? "(no alias)"}\t${entry.path}\t${entry.chunksCount}\t${status}\n`;
}

/**
 * How to deal with a stale entry the sweep will not remove.
 *
 * A worktree clone gets its own route: `worktree remove` additionally drops the
 * git worktree admin entry in the source repo, which `unregister --purge` would
 * leave dangling, and it is the teardown the worktree domain sanctions. The
 * directory is already gone, hence `--force`. Everything else is a plain alias,
 * which `register` re-points the moment it is registered at its new path — the
 * index behind it survives the move, so removing it would be the destructive
 * answer to a recoverable situation.
 */
function keptEntryHint(entry: StaleProjectEntry): string {
  const alias = entry.name ?? entry.collectionName;
  if (entry.worktreeOf !== undefined) {
    return `kept — worktree clone; run 'tea-rags worktree remove ${entry.worktreeName ?? alias} --force'`;
  }
  return `kept — re-register the alias at its new path, or run 'tea-rags projects unregister --name ${alias} --purge'`;
}

/**
 * `tea-rags projects prune` — sweep the registry entries whose project
 * directory is gone (removed worktrees, deleted fixtures). The inverse of
 * `projects orphans`, which lists collections without an entry.
 *
 * DRY RUN by default: it prints what it would do and changes nothing. With
 * `--purge` it tears down the Qdrant/codegraph footprint of each PRUNABLE
 * stale entry FIRST and removes the registry entry only when that succeeded,
 * so a failed purge leaves the entry pointing at what is left and the sweep
 * can be retried. One entry's failure never aborts the others.
 *
 * WHICH entries may go is never decided here — `listStale` stamps `prunable`
 * on each entry and this reads it, so the purge and the removal can never
 * disagree about what the sweep is taking.
 *
 * `qdrant` is an injection point, as in `runOrphans`.
 */
export async function runPrune(args: PruneArgs, qdrant?: PurgeQdrantClient): Promise<void> {
  const { registry, ops } = newOps();
  const stale = ops.listStale();

  if (!args.purge) {
    if (args.json) {
      // A dry run decides nothing, so it claims nothing: `removed` and `kept`
      // stay empty, and each stale entry carries `prunable` — the verdict on
      // what --purge would take.
      process.stdout.write(`${JSON.stringify({ stale, removed: [], kept: [] }, null, 2)}\n`);
      return;
    }
    if (stale.length === 0) {
      process.stdout.write("(no stale registry entries)\n");
      return;
    }
    for (const entry of stale) {
      process.stdout.write(staleLine(entry, entry.prunable ? "would remove" : keptEntryHint(entry)));
    }
    const prunable = stale.filter((entry) => entry.prunable).length;
    if (prunable > 0) {
      const noun = prunable === 1 ? "entry" : "entries";
      const pronoun = prunable === 1 ? "it" : "them";
      process.stdout.write(
        `Dry run — nothing removed. Re-run 'tea-rags projects prune --purge' to remove ${prunable} prunable ${noun} and the Qdrant/codegraph footprint behind ${pronoun}.\n`,
      );
    }
    return;
  }

  if (stale.length === 0) {
    process.stdout.write(
      args.json ? `${JSON.stringify({ stale, removed: [], kept: [] }, null, 2)}\n` : "(no stale registry entries)\n",
    );
    return;
  }

  const removed: StaleProjectEntry[] = [];
  const kept: StaleProjectEntry[] = [];
  let attempted = 0;
  let failed = 0;
  let client = qdrant;
  for (const entry of stale) {
    let reason: string | undefined;
    if (entry.prunable) {
      // Resolved lazily: a sweep with nothing to purge must not spin up Qdrant.
      client ??= await defaultQdrant();
      attempted += 1;
      reason = await purgeWithChildren(entry, registry, client);
      if (reason !== undefined) failed += 1;
    }
    // One entry at a time, so the decision — and its line — lands while the
    // sweep is still running rather than after the last purge.
    const step = ops.pruneStale({
      stale: [entry],
      ...(reason !== undefined ? { blocked: new Set([entry.collectionName]) } : {}),
    });
    removed.push(...step.removed);
    kept.push(...step.kept);
    if (args.json) continue;
    const status =
      step.removed.length > 0
        ? "removed"
        : reason !== undefined
          ? `kept — purge failed: ${reason}`
          : keptEntryHint(entry);
    process.stdout.write(staleLine(entry, status));
  }

  if (args.json) {
    process.stdout.write(`${JSON.stringify({ stale, removed, kept }, null, 2)}\n`);
    return;
  }
  const failures = failed > 0 ? ` (${failed} purge failed)` : "";
  // Every attempt failing is the Qdrant-is-down shape: without this the command
  // exits 0 having removed nothing, and the per-entry reasons are easy to read
  // as N unrelated problems.
  const allFailed = attempted > 0 && failed === attempted ? " — every purge failed; is Qdrant reachable?" : "";
  process.stdout.write(`Removed ${removed.length} · kept ${kept.length}${failures}${allFailed}\n`);
}

/**
 * Tear down one entry's footprint. Returns the reason it must be kept, or
 * `undefined` when the teardown is complete enough to drop the registry entry.
 *
 * The purger collects its own failures, but a THROW — one unguarded line inside
 * it, or a composition that cannot be built at all — would otherwise abort the
 * whole sweep with entries already purged but still registered and nothing
 * printed. Either way the entry stays as the handle for a retry.
 */
/**
 * Purge a stale entry's sub-collection children, then the entry itself — the
 * children leave the registry with their parent (`pruneStale`), so they are
 * read now. Every footprint is attempted; the first failure is the reason the
 * parent, and with it its children, stays registered for a retry.
 */
async function purgeWithChildren(
  entry: StaleProjectEntry,
  registry: CollectionRegistry,
  client: PurgeQdrantClient,
): Promise<string | undefined> {
  const reasons: (string | undefined)[] = [];
  for (const child of registry.childrenOf(entry.collectionName)) {
    reasons.push(await purgeOneFootprint(child, registry, client));
  }
  reasons.push(await purgeOneFootprint(entry, registry, client));
  return reasons.find((reason) => reason !== undefined);
}

async function purgeOneFootprint(
  entry: Pick<StaleProjectEntry, "collectionName" | "path">,
  registry: CollectionRegistry,
  client: PurgeQdrantClient,
): Promise<string | undefined> {
  try {
    const report = await purgeCollectionFootprint(
      { collectionName: entry.collectionName, registry, ...(entry.path ? { path: entry.path } : {}) },
      client,
    );
    const [failure] = report.failures;
    return failure ? `${failure.artifact} ${failure.target} — ${failure.reason}` : undefined;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

/**
 * `tea-rags projects [register|set-env|unset-env|list|unregister|info|orphans|prune]` — grouped
 * subcommands for project registry management. `list` is the default when no
 * subcommand is given.
 */
export const projectsCommand: CommandModule = {
  command: "projects",
  describe:
    "Manage registered projects (register | set-env | unset-env | list | unregister | info | orphans | prune). Defaults to list.",
  builder: (yargs: Argv) =>
    yargs
      .command<RegisterArgs>(
        "register",
        "Register a project path under an alias name",
        (y) =>
          y
            .option("path", {
              type: "string",
              demandOption: true,
              describe: "Absolute path to the project root",
            })
            .option("name", {
              type: "string",
              demandOption: true,
              describe: `Short name to register (regex ${PROJECT_NAME_RE.source})`,
            })
            .option("env", {
              type: "string",
              array: true,
              describe: "Per-project env the index runs replay, as KEY=VALUE (repeatable)",
            }),
        async (argv) =>
          runRegister({ path: argv.path, name: argv.name, ...(argv.env !== undefined ? { env: argv.env } : {}) }),
      )
      .command<SetEnvArgs>(
        "set-env <assignments..>",
        "Set per-project env (KEY=VALUE...) the project's index runs replay",
        (y) =>
          y
            .option("name", { type: "string", demandOption: true, describe: "Project name" })
            .positional("assignments", { type: "string", array: true, describe: "KEY=VALUE pairs" }),
        (argv) => {
          runSetEnv({ name: argv.name, assignments: argv.assignments.map(String) });
        },
      )
      .command<UnsetEnvArgs>(
        "unset-env <keys..>",
        "Remove per-project env keys, falling back to the default",
        (y) =>
          y
            .option("name", { type: "string", demandOption: true, describe: "Project name" })
            .positional("keys", { type: "string", array: true, describe: "Env keys (any spelling of the family)" }),
        (argv) => {
          runUnsetEnv({ name: argv.name, keys: argv.keys.map(String) });
        },
      )
      .command<UnregisterArgs>(
        "unregister",
        "Remove a registered project by name, path or collection (optionally also delete its footprint)",
        (y) =>
          y
            .option("name", { type: "string", describe: "Project name to remove" })
            .option("path", {
              type: "string",
              describe: "Project root it was registered at — reaches entries `index-codebase <path>` left unnamed",
            })
            .option("collection", {
              type: "string",
              describe: "Logical collection name (code_<hash>) — reaches a footprint no path derives",
            })
            .conflicts("name", ["path", "collection"])
            .conflicts("path", "collection")
            .check((argv) => {
              if (!argv.name && !argv.path && !argv.collection) {
                throw new Error("Pass exactly one of --name or --path (or --collection)");
              }
              return true;
            })
            .option("purge", {
              type: "boolean",
              default: false,
              describe:
                "Also delete the Qdrant/codegraph footprint — also works after a plain unregister, by --path or --collection",
            }),
        async (argv) =>
          runUnregister({
            ...(argv.name !== undefined ? { name: argv.name } : {}),
            ...(argv.path !== undefined ? { path: argv.path } : {}),
            ...(argv.collection !== undefined ? { collection: argv.collection } : {}),
            purge: argv.purge,
          }),
      )
      .command<OrphansArgs>(
        "orphans",
        "List Qdrant collections without a registry entry",
        (y) => y.option("json", { type: "boolean", default: false, describe: "Output as JSON" }),
        async (argv) => {
          await runOrphans({ json: argv.json });
        },
      )
      .command<PruneArgs>(
        "prune",
        "Sweep registry entries whose project directory is gone (dry run unless --purge)",
        (y) =>
          y
            .option("purge", {
              type: "boolean",
              default: false,
              describe: "Remove the entries and delete the Qdrant/codegraph footprint behind them",
            })
            .option("json", { type: "boolean", default: false, describe: "Output as JSON" }),
        async (argv) => {
          await runPrune({ json: argv.json, purge: argv.purge });
        },
      )
      .command<GroupsArgs>(
        "groups",
        "List project groups and their member projects",
        (y) => y.option("json", { type: "boolean", default: false, describe: "Output as JSON" }),
        (argv) => {
          runGroups({ json: argv.json });
        },
      )
      .command<ListArgs>(
        "list",
        "List all registered projects",
        (y) => y.option("json", { type: "boolean", default: false, describe: "Output as JSON" }),
        (argv) => {
          runList({ json: argv.json });
        },
      )
      .command<InfoArgs>(
        "info",
        "Show full info for one registered project",
        (y) =>
          y
            .option("name", { type: "string", demandOption: true, describe: "Project name" })
            .option("json", { type: "boolean", default: false, describe: "Output as JSON" }),
        (argv) => {
          runInfo({ name: argv.name, json: argv.json });
        },
      )
      .command<ListArgs>(
        "$0",
        "List all registered projects (default subcommand)",
        (y) => y.option("json", { type: "boolean", default: false, describe: "Output as JSON" }),
        (argv) => {
          runList({ json: argv.json });
        },
      )
      .demandCommand(0)
      .strict(),
  handler: () => {
    // never reached — yargs delegates to subcommands
  },
};
