/**
 * A sub-collection project run (bd tea-rags-mcp-fl2q.2.7): its per-collection
 * outcomes and orphans are facts of THIS run, so the worker carries them from
 * `IndexStats` onto every status message, like the worktree seed.
 */

import { describe, expect, it } from "vitest";

import type { WorkerMessage } from "../../../src/cli/index-progress/ipc-protocol.js";
import { runIndexWorker } from "../../../src/cli/index-progress/worker.js";
import type { CollectionIndexOutcome, IndexStatus } from "../../../src/core/api/public/index.js";

const status: IndexStatus = { isIndexed: true, status: "indexed", collectionName: "code_x", chunksCount: 10 };
const collections: CollectionIndexOutcome[] = [
  { collection: "main", collectionName: "code_x", status: "completed", filesRouted: 3, chunksCount: 10 },
];

describe("runIndexWorker — sub-collection project run", () => {
  it("carries collections and orphanCollections on every status message", async () => {
    const app = {
      indexCodebase: async () => Promise.resolve({ status: "completed", collections, orphanCollections: ["legacy"] }),
      getIndexStatus: async () => Promise.resolve(status),
      whenEnrichmentComplete: async () => Promise.resolve(),
    };
    const sent: WorkerMessage[] = [];

    await runIndexWorker(app as never, "/repo", {}, (m) => sent.push(m));

    const statuses = sent.filter((m): m is Extract<WorkerMessage, { type: "status" }> => m.type === "status");
    expect(statuses).toHaveLength(2);
    for (const message of statuses) {
      expect(message.status.collections).toEqual(collections);
      expect(message.status.orphanCollections).toEqual(["legacy"]);
    }
  });

  it("adds neither field to a single-collection run", async () => {
    const app = {
      indexCodebase: async () => Promise.resolve({ status: "completed" }),
      getIndexStatus: async () => Promise.resolve(status),
      whenEnrichmentComplete: async () => Promise.resolve(),
    };
    const sent: WorkerMessage[] = [];

    await runIndexWorker(app as never, "/repo", {}, (m) => sent.push(m));

    for (const m of sent.filter((x): x is Extract<WorkerMessage, { type: "status" }> => x.type === "status")) {
      expect(m.status).not.toHaveProperty("collections");
      expect(m.status).not.toHaveProperty("orphanCollections");
    }
  });
});
