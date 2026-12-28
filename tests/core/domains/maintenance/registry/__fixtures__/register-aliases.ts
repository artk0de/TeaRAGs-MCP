/**
 * Child process for `registry-concurrent-writers.test.ts`: one writer of the
 * project registry, in a process of its own. It does what the CLI does for a new
 * project, two flushes back to back: `record` (name null), then `setName`.
 *
 * Protocol: stdout `ready` once loaded; starts when `goFile` appears (a file, so
 * a parent blocked inside a synchronous flush can still give the signal);
 * exit 0 when every alias was written.
 */

import { existsSync } from "node:fs";

import { CollectionRegistry } from "../../../../../../src/core/domains/maintenance/registry/collection-registry.js";

const [dataDir, goFile, ...aliases] = process.argv.slice(2);
if (dataDir === undefined || goFile === undefined || aliases.length === 0) {
  throw new Error("usage: register-aliases <dataDir> <goFile> <alias>...");
}

const pause = new Int32Array(new SharedArrayBuffer(4));
process.stdout.write("ready\n");
while (!existsSync(goFile)) Atomics.wait(pause, 0, 0, 1);

for (const alias of aliases) {
  const registry = new CollectionRegistry(dataDir);
  const collectionName = `code_${alias}`;
  registry.record({
    collectionName,
    path: `/projects/${alias}`,
    embeddingModel: "test-model",
    embeddingDimensions: 8,
    qdrantUrl: "http://localhost:6333",
    teaRagsVersion: "0.0.0",
    indexedAt: "2026-01-01T00:00:00.000Z",
    chunksCount: 1,
  });
  registry.setName(collectionName, alias);
}
