/**
 * An in-memory collection for the recompute's skip-stamp tests (bd
 * tea-rags-mcp-pb435). On top of `MockQdrantManager` it answers a scroll the way
 * Qdrant does — the filter's `must` narrows it and only the projected keys come
 * back, so a decision taken from a key nobody projected fails here too — and it
 * records every payload write in order.
 */
import { MockQdrantManager } from "../../../__helpers__/test-helpers.js";
import { fixturePhysicalCollectionName } from "../../../../../__helpers__/collection-identity.js";
import type { EnrichmentProvider } from "../../../../../../../src/core/domains/ingest/pipeline/enrichment/types.js";

export const STAMPED_COLLECTION = fixturePhysicalCollectionName("stamped");
export const PROJECT_ROOT = "/repo";

type Payload = Record<string, unknown>;

/** One key removed from, or one level written on, one point. */
export interface RecordedPayloadWrite {
  readonly kind: "set" | "delete";
  readonly key: string;
  readonly point: string;
}

function readPath(payload: Payload, path: string): unknown {
  return path
    .split(".")
    .reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], payload);
}

function projected(payload: Payload, keys: readonly string[]): Payload {
  const out: Payload = {};
  for (const key of keys) {
    const value = readPath(payload, key);
    if (value === undefined) continue;
    const parts = key.split(".");
    const leaf = parts.pop() as string;
    let node = out;
    for (const part of parts) node = (node[part] ??= {}) as Payload;
    node[leaf] = structuredClone(value);
  }
  return out;
}

function matches(payload: Payload, condition: any): boolean {
  if (Array.isArray(condition)) return condition.every((c) => matches(payload, c));
  if (condition.must) return matches(payload, condition.must);
  if (condition.should) return condition.should.some((c: unknown) => matches(payload, c));
  if (condition.is_empty) return readPath(payload, condition.is_empty.key) === undefined;
  const value = readPath(payload, condition.key);
  if (condition.match.any) return condition.match.any.includes(value);
  if (condition.match.value !== undefined) return value === condition.match.value;
  return typeof value === "string"; // the text half of a text+value pair
}

export class StampedCollectionQdrant extends MockQdrantManager {
  readonly writes: RecordedPayloadWrite[] = [];
  readonly retireRequests: { points: number; wait: boolean | undefined }[] = [];
  /** Set to lose every write that follows the first retirement — a killed process. */
  dieAfterRetirement = false;
  private dead = false;

  revive(): void {
    this.dead = false;
    this.dieAfterRetirement = false;
  }

  override async scrollFiltered(
    collectionName: string,
    filter: Record<string, unknown>,
    limit: number,
    _offset?: unknown,
    keys?: readonly string[],
  ): Promise<{ id: string | number; payload: Record<string, unknown> }[]> {
    const points = await super.scrollFiltered(collectionName, filter, limit);
    return points
      .filter((p) => matches(p.payload, filter.must ?? []))
      .map((p) => ({ id: p.id, payload: keys ? projected(p.payload, keys) : structuredClone(p.payload) }));
  }

  override async batchSetPayload(
    ...args: Parameters<MockQdrantManager["batchSetPayload"]>
  ): ReturnType<MockQdrantManager["batchSetPayload"]> {
    if (this.dead) return "completed";
    for (const op of args[1]) {
      for (const point of op.points) this.writes.push({ kind: "set", key: op.key ?? "", point: String(point) });
    }
    return super.batchSetPayload(...args);
  }

  override async batchDeletePayload(
    collectionName: string,
    operations: { keys: string[]; points: (string | number)[] }[],
    options?: { wait?: boolean },
  ): ReturnType<MockQdrantManager["batchDeletePayload"]> {
    if (this.dead) return;
    const retires = operations.some((op) => op.keys.some((key) => key.endsWith(".skippedAs")));
    if (retires) {
      this.retireRequests.push({
        points: operations.reduce((sum, op) => sum + op.points.length, 0),
        wait: options?.wait,
      });
    }
    for (const op of operations) {
      for (const key of op.keys) {
        for (const point of op.points) this.writes.push({ kind: "delete", key, point: String(point) });
      }
    }
    await super.batchDeletePayload(collectionName, operations, options);
    if (retires && this.dieAfterRetirement) this.dead = true;
  }

  /** `<provider>.<level>` as stored, `{}` when absent. */
  async level(point: string, levelKey: string): Promise<Payload> {
    const stored = await this.getPoint(STAMPED_COLLECTION, point);
    return (readPath(stored?.payload ?? {}, levelKey) as Payload | undefined) ?? {};
  }
}

export interface StoredChunkSeed {
  readonly id: string;
  readonly relativePath: string;
  readonly payload?: Payload;
}

export async function seedStampedCollection(chunks: readonly StoredChunkSeed[]): Promise<StampedCollectionQdrant> {
  const qdrant = new StampedCollectionQdrant();
  await qdrant.createCollection(STAMPED_COLLECTION, 4);
  await qdrant.addPoints(
    STAMPED_COLLECTION,
    chunks.map(({ id, relativePath, payload }) => ({
      id,
      vector: [0, 0, 0, 0],
      payload: {
        relativePath,
        language: "typescript",
        startLine: 1,
        endLine: 10,
        moduleLines: 10,
        ...structuredClone(payload),
      },
    })),
  );
  return qdrant;
}

/** Both levels stamped with `skippedAs`. */
export function stampedAs(skippedAs: string): { file: Payload; chunk: Payload } {
  return { file: { skippedAs }, chunk: { skippedAs } };
}

/** A provider with an overlay for every file and chunk it is asked about, under the given policy. */
export function provider(
  key: string,
  shouldEnrich?: EnrichmentProvider["shouldEnrich"],
  extra: Partial<EnrichmentProvider> = {},
): EnrichmentProvider {
  return {
    key,
    signals: [],
    derivedSignals: [],
    filters: [],
    presets: [],
    resolveRoot: (p: string) => p,
    buildFileSignals: async (_root: string, options?: { paths?: string[] }) =>
      new Map((options?.paths ?? []).map((path) => [path, { fresh: true }])),
    buildChunkSignals: async (_root: string, chunkMap: Map<string, { chunkId: string }[]>) =>
      new Map(
        [...chunkMap].map(([path, entries]) => [path, new Map(entries.map((e) => [e.chunkId, { fresh: true }]))]),
      ),
    ...(shouldEnrich ? { shouldEnrich } : {}),
    ...extra,
  };
}
