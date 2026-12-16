/**
 * Footprint purge + its report, shared by `projects unregister|prune --purge`
 * and `collections remove` (bd tea-rags-mcp-ghdvs.3). Moved verbatim from
 * `projects.ts`.
 */

import { homedir } from "node:os";
import { join } from "node:path";

import type { CollectionRegistry } from "../../core/api/index.js";
import { chunkPointsFilter, QdrantManager, type CollectionEntry } from "../../core/api/public/index.js";
import { createColorizer } from "../infra/color.js";

export function resolveDataDir(): string {
  return process.env.TEA_RAGS_DATA_DIR ?? join(homedir(), ".tea-rags");
}

/**
 * `--purge` removes the FULL per-collection footprint, so it needs more of
 * Qdrant than a single delete: the generation listing and the alias resolution
 * that say which physical collections belong to this project.
 */
export type PurgeQdrantClient = Pick<QdrantManager, "deleteCollection" | "countPoints" | "listCollections"> & {
  aliases: Pick<QdrantManager["aliases"], "listAliases" | "deleteAlias">;
};

/**
 * Purge one sub-collection child of an unregistered parent. A purge that
 * throws is reported the way a failed artifact is — a `failed:` line — and the
 * sweep goes on to the next child and the parent.
 */
export async function purgeChildFootprint(
  entry: CollectionEntry,
  registry: CollectionRegistry,
  qdrant: PurgeQdrantClient | undefined,
): Promise<void> {
  try {
    await purgeFootprint(
      { name: entry.collectionName, collectionName: entry.collectionName, registry, path: entry.path },
      qdrant,
      "registered",
    );
  } catch (err) {
    const c = createColorizer();
    const reason = err instanceof Error ? err.message : String(err);
    process.stdout.write(`  ${c.alert("failed:".padEnd(10))} ${entry.collectionName} — ${reason}\n`);
  }
}

/**
 * Tear down every artifact the collection owns and print what went, what
 * stayed, and what failed.
 *
 * The purge used to be a single `deleteCollection(entry.collectionName)`, and
 * that name is the ALIAS — so the versioned `code_<hash>_v1/_v2` collections,
 * the `~/.tea-rags/codegraph/*.duckdb` files, the snapshot directory and
 * `<collection>.stats.json` all survived it and had to be cleared by hand
 * (2026-08-15 and 2026-08-17). The saga now sweeps all of them; the detail
 * lines are printed whether or not something failed, because a half-completed
 * purge is exactly the case where the user needs to know what is left.
 *
 * `leftover` is the footprint of an entry an earlier plain unregister already
 * removed: the headline says so instead of claiming a registry removal, and
 * when the purge found no generation and failed at nothing it prints nothing
 * and answers false — the caller then says "was not registered", which is the
 * truth when there was nothing to purge.
 */
export async function purgeFootprint(
  target: { name: string; collectionName: string; registry: CollectionRegistry; path?: string },
  qdrant: PurgeQdrantClient | undefined,
  kind: "registered" | "leftover",
): Promise<boolean> {
  const { name, collectionName } = target;
  const client = qdrant ?? (await defaultQdrant());
  const chunkCount = await safeCount(client, collectionName);
  const report = await purgeCollectionFootprint(target, client);
  if (
    kind === "leftover" &&
    report.qdrantCollections.length === 0 &&
    report.codegraphDatabases.length === 0 &&
    report.failures.length === 0
  ) {
    return false;
  }

  const qdrantFailure = report.failures.find((f) => f.artifact === "qdrant");
  const c = createColorizer();
  const subject =
    kind === "registered"
      ? `Removed '${name}' from registry`
      : `'${name}' was already unregistered; purged its leftovers`;
  process.stdout.write(
    qdrantFailure
      ? `${c.alert(`${subject}; failed to delete Qdrant collection '${qdrantFailure.target}': ${qdrantFailure.reason}`)}\n`
      : `${c.ok(`${subject}; deleted Qdrant collection '${collectionName}' (${chunkCount} chunks)`)}\n`,
  );

  const detail = (label: string, value: string, paint: (s: string) => string = c.dim): void => {
    process.stdout.write(`  ${paint(label.padEnd(10))} ${value}\n`);
  };
  if (report.qdrantCollections.length > 0) detail("qdrant:", report.qdrantCollections.join(", "));
  if (report.codegraphDatabases.length > 0) detail("codegraph:", report.codegraphDatabases.join(", "));
  if (report.clearedStores.length > 0) detail("cleared:", [...report.clearedStores].sort().join(", "));
  for (const note of report.kept) detail("kept:", note, c.warn);
  for (const failure of report.failures) {
    detail("failed:", `${failure.artifact} ${failure.target} — ${failure.reason}`, c.alert);
  }
  return true;
}

/**
 * The part of the footprint purge report both callers render. Declared here
 * rather than imported so the CLI stays off `domains/maintenance` — the real
 * `CollectionPurgeReport` is structurally wider and assigns straight into it.
 */
export interface FootprintPurgeOutcome {
  qdrantCollections: string[];
  codegraphDatabases: string[];
  clearedStores: string[];
  kept: string[];
  failures: { artifact: string; target: string; reason: string }[];
}

/**
 * Run the footprint teardown for one collection and hand back what happened.
 * Prints nothing: `unregister --purge` narrates one project, `prune --purge`
 * narrates a sweep, and the purge itself is the same saga either way.
 */
export async function purgeCollectionFootprint(
  target: { collectionName: string; registry: CollectionRegistry; path?: string },
  client: PurgeQdrantClient,
): Promise<FootprintPurgeOutcome> {
  const { createCollectionFootprintPurger } = await import("../../bootstrap/footprint-purge.js");
  const purger = createCollectionFootprintPurger({
    qdrant: client as QdrantManager,
    registry: target.registry,
    appDataDir: resolveDataDir(),
  });
  return purger.purge({
    logicalName: target.collectionName,
    ...(target.path ? { path: target.path } : {}),
  });
}

/** Chunk count of a collection — service points excluded, as get_index_status counts. */
export async function safeCount(client: Pick<QdrantManager, "countPoints">, collectionName: string): Promise<number> {
  try {
    return await client.countPoints(collectionName, chunkPointsFilter());
  } catch {
    return 0;
  }
}

/**
 * Build a QdrantManager pointed at the same URL the MCP server would use.
 * Resolves via parseAppConfig + resolveQdrantUrl so embedded mode is honored.
 */
export async function defaultQdrant(): Promise<QdrantManager> {
  const { parseAppConfig } = await import("../../bootstrap/config/index.js");
  const { resolveQdrantUrl } = await import("../../core/api/public/index.js");
  const config = parseAppConfig();
  const resolution = await resolveQdrantUrl(config.qdrantUrl, config.paths.appData);
  return new QdrantManager(resolution.url, config.qdrantApiKey);
}
