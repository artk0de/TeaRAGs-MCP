/**
 * A recipes collection declared without env: what its first index records in the
 * registry is enough for the next live run, a query and the env drift axis to
 * stay on the same runtime (bd tea-rags-mcp-in1yu.6).
 */
import { describe, expect, it } from "vitest";

import { buildPinnedRegistryEnvSnapshot } from "../../src/bootstrap/config/env-snapshot.js";
import { parseAppConfigZod } from "../../src/bootstrap/config/parse.js";
import { buildEffectiveIndexEnvSnapshot } from "../../src/bootstrap/effective-index-env-snapshot.js";
import { ProjectIngestFactory } from "../../src/bootstrap/project-ingest-factory.js";
import { resolveDomainEnvCodeDefaults } from "../../src/core/api/index.js";
import type { ProjectConfigEnv } from "../../src/core/contracts/types/project-config.js";
import type { CollectionEntry } from "../../src/core/contracts/types/registry.js";
import { EnvDriftMonitor } from "../../src/core/domains/maintenance/drift/env-drift-monitor.js";
import { projectConfigForEntry } from "../../src/core/domains/maintenance/registry/index.js";

const ONNX = {
  EMBEDDING_PROVIDER: "onnx",
  EMBEDDING_MODEL: "onnx-community/granite-embedding-english-r2-ONNX-fp16",
};

const parent: CollectionEntry = {
  collectionName: "code_alpha",
  path: "/repo/alpha",
  name: "alpha",
  embeddingModel: "model-parent",
  embeddingBaseUrl: "http://ollama:11434",
  embeddingDimensions: 768,
  qdrantUrl: "http://127.0.0.1:6333",
  indexedAt: "2026-12-01T00:00:00Z",
  teaRagsVersion: "1.54.0",
  chunksCount: 10,
  env: { EMBEDDING_PROVIDER: "ollama" },
};
const projectConfig: ProjectConfigEnv = {
  env: { EMBEDDING_PROVIDER: "ollama", EMBEDDING_MODEL: "model-parent" },
  sourceOf: { EMBEDDING_PROVIDER: "config.yml", EMBEDDING_MODEL: "config.yml" },
};

const built: Record<string, string>[] = [];
const factory = new ProjectIngestFactory({
  registry: { findByName: () => null, findByPath: () => parent, list: () => [parent], get: () => null },
  processIngest: { id: "process" } as never,
  buildIngest: (env) => {
    built.push(env);
    return { id: `built-${built.length}` } as never;
  },
  projectConfigOf: () => projectConfig,
  ambientEnv: {},
});

/** The entry a finished run of `env` leaves: identity fields plus the pinned env. */
function stampedChild(env: Record<string, string>): CollectionEntry {
  const config = parseAppConfigZod(env);
  return {
    ...parent,
    collectionName: "code_alpha__recipes",
    name: null,
    parent: "code_alpha",
    childName: "recipes",
    collectionType: "recipes",
    embeddingModel: config.embedding.model ?? "",
    embeddingBaseUrl: config.embedding.baseUrl,
    codegraphEnabled: config.codegraph.enabled,
    env: buildPinnedRegistryEnvSnapshot(config, resolveDomainEnvCodeDefaults()),
  };
}

describe("a recipes collection first indexed without declared env", () => {
  it("keeps its ONNX runtime on the next live run, on query and on the drift axis", async () => {
    await factory.forCollection({ parent, declarationEnv: {}, collectionType: "recipes" }, { mode: "rebuild" });
    const firstRun = built.at(-1) ?? {};
    expect(firstRun).toMatchObject({ ...ONNX, CODEGRAPH_ENABLED: "false" });

    const entry = stampedChild(firstRun);
    expect(entry.env).toMatchObject({ EMBEDDING_PROVIDER: "onnx" });

    const live = { entry, parent, declarationEnv: {} };
    await factory.forCollection(live);
    expect(built.at(-1)).toMatchObject({ ...ONNX, CODEGRAPH_ENABLED: "false" });
    expect(factory.identityDriftForCollection(live)).toEqual([]);
    expect(factory.envForEntry(entry)).toMatchObject(ONNX);

    const monitor = new EnvDriftMonitor(
      { get: () => entry },
      (stored, name) =>
        buildEffectiveIndexEnvSnapshot(stored, name, {}, () => projectConfigForEntry(entry, projectConfig)),
      { CODEGRAPH_ENABLED: "true" },
    );
    expect(monitor.check(entry.collectionName)).toEqual([]);
  });
});
