/**
 * What the composition root wires for declared boundaries (bd tea-rags-mcp-r8hme.55):
 * every surface of the real app context over a real `.tea-rags/boundaries.yml`.
 * Only the code graph and Qdrant's alias lookup are stand-ins, so no daemon,
 * Qdrant or embedding server is touched.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { parseAppConfig } from "../../src/bootstrap/config/index.js";
import { createAppContext, type AppContext } from "../../src/bootstrap/factory.js";
import { QdrantAliasManager } from "../../src/core/adapters/qdrant/aliases.js";
import { DaemonLock } from "../../src/core/adapters/qdrant/embedded/daemon-lock.js";
import { createComposition } from "../../src/core/api/index.js";
import { SHARED_LANGUAGE, type LanguageCodeVersions } from "../../src/core/contracts/types/language.js";
import { CollectionRegistry } from "../../src/core/domains/maintenance/registry/index.js";

const COLLECTION = "code_wired";

let base: string;
let repo: string;
let ctx: AppContext | undefined;

/** An app context over a data directory of its own, whose registry holds one project. */
async function openContext(languageVersions?: Record<string, Partial<LanguageCodeVersions>>): Promise<AppContext> {
  const appData = join(base, "app-data");
  vi.stubEnv("TEA_RAGS_DATA_DIR", appData);
  vi.stubEnv("QDRANT_URL", "http://127.0.0.1:1");
  vi.stubEnv("CODEGRAPH_ENABLED", "true");
  const registry = new CollectionRegistry(appData);
  registry.record({
    collectionName: COLLECTION,
    path: repo,
    embeddingModel: "none",
    embeddingDimensions: 1,
    qdrantUrl: "http://127.0.0.1:1",
    chunksCount: 1,
  } as Parameters<CollectionRegistry["record"]>[0]);
  registry.setName(COLLECTION, "wired");
  if (languageVersions) registry.stampLanguageVersions(COLLECTION, languageVersions);
  ctx = await createAppContext(parseAppConfig());
  return ctx;
}

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "boundaries-wiring-")));
  repo = join(base, "repo");
  mkdirSync(repo);
  vi.spyOn(DaemonLock.prototype, "acquire").mockReturnValue(null);
  vi.spyOn(QdrantAliasManager.prototype, "resolveActive").mockImplementation(async (name) => name as never);
});

afterEach(async () => {
  await ctx?.cleanup?.();
  ctx = undefined;
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(base, { recursive: true, force: true });
});

describe("the app context names the languages whose graph an older build walked", () => {
  it("none for the stamp of a fresh index, each one after an upgrade without a recompute", async () => {
    const { languageCodeVersions } = await createComposition();
    const languages = [...languageCodeVersions.keys()].filter((language) => language !== SHARED_LANGUAGE).sort();
    const fresh = Object.fromEntries(languageCodeVersions);
    const older = Object.fromEntries(
      languages.map((language) => [language, { ...languageCodeVersions.get(language), walker: 0 }]),
    );

    const freshContext = await openContext(fresh);
    expect(languages.length).toBeGreaterThan(5);
    expect(freshContext.findOutdatedGraphLanguages(COLLECTION, languages)).toBeUndefined();
    await freshContext.cleanup?.();

    const upgraded = await openContext({ ...fresh, ...older });
    expect(upgraded.findOutdatedGraphLanguages(COLLECTION, languages)?.languages).toEqual(languages);
  });
});
