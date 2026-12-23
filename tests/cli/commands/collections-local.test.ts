/**
 * Machine-local and disabled sub-collections on the surfaces that name them
 * (bd tea-rags-mcp-qcd28): `collections list|remove`, the prime digest catalog
 * and the `list_projects` catalog.
 */
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { readDeclaredCollections } from "../../../src/bootstrap/collection-declarations.js";
import { resolvePrimeAgentProject } from "../../../src/bootstrap/prime-agent.js";
import { runCollectionsList, runCollectionsRemove } from "../../../src/cli/commands/collections.js";
import { ProjectRegistryOps } from "../../../src/core/api/internal/ops/project-registry-ops.js";
import { CollectionRegistry } from "../../../src/core/domains/maintenance/registry/collection-registry.js";

const LOCAL = [
  "collections:",
  "  docs:",
  "    enabled: false",
  "  scratch:",
  "    description: My notes",
  "    type: docs",
  '    include: ["scratch/**"]',
].join("\n");

describe("local and disabled sub-collections on the CLI and in catalogs", () => {
  let dataDir: string;
  let repo: string;
  let out: string;
  let err: string;

  beforeEach(() => {
    dataDir = realpathSync(mkdtempSync(join(tmpdir(), "cli-collections-local-")));
    repo = join(dataDir, "repo");
    mkdirSync(join(repo, ".tea-rags"), { recursive: true });
    writeFileSync(
      join(repo, ".tea-rags/collections.yml"),
      ["collections:", "  docs:", "    description: Docs", "    type: docs", '    include: ["docs/**"]'].join("\n"),
    );
    writeFileSync(join(repo, ".tea-rags/collections.local.yml"), LOCAL);
    vi.stubEnv("TEA_RAGS_DATA_DIR", dataDir);
    vi.stubEnv("HOME", dataDir);
    out = "";
    err = "";
    vi.spyOn(process.stdout, "write").mockImplementation((chunk) => Boolean((out += String(chunk))));
    vi.spyOn(process.stderr, "write").mockImplementation((chunk) => Boolean((err += String(chunk))));
    const registry = new CollectionRegistry(dataDir);
    const base = {
      path: repo,
      embeddingModel: "m",
      embeddingDimensions: 1,
      qdrantUrl: "http://q",
      indexedAt: "2026-12-17T00:00:00.000Z",
      teaRagsVersion: "",
      chunksCount: 9,
    };
    registry.record({ ...base, collectionName: "code_p" });
    registry.setName("code_p", "proj");
    for (const childName of ["docs", "scratch"]) {
      registry.record({ ...base, collectionName: `code_p__${childName}`, parent: "code_p", childName });
    }
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    process.exitCode = undefined;
    rmSync(dataDir, { recursive: true, force: true });
  });

  it("list marks the disabled collection and the machine-local one", () => {
    runCollectionsList({ project: "proj", json: true });
    const { collections } = JSON.parse(out) as { collections: { name: string; state: string; localOnly?: true }[] };
    expect(collections.map(({ name, state, localOnly }) => [name, state, localOnly])).toEqual([
      ["main", "indexed", undefined],
      ["docs", "disabled", undefined],
      ["scratch", "indexed", true],
    ]);
  });

  it("remove refuses a machine-local collection and keeps its declaration and index entry", async () => {
    await runCollectionsRemove({ project: "proj", name: "scratch" });
    expect(process.exitCode).toBe(1);
    expect(err).toContain("declared in collections.local.yml");
    expect(new CollectionRegistry(dataDir).get("code_p__scratch")).toBeTruthy();
    expect(readFileSync(join(repo, ".tea-rags/collections.local.yml"), "utf-8")).toBe(LOCAL);
  });

  it("the prime digest and the project catalog leave the disabled collection out", async () => {
    expect(resolvePrimeAgentProject({ project: "proj" }, dataDir)?.collections?.map((row) => row.name)).toEqual([
      "main",
      "scratch",
    ]);
    const ops = new ProjectRegistryOps({
      registry: new CollectionRegistry(dataDir),
      declaredCollectionsOf: readDeclaredCollections,
    });
    const { collections } = await ops.listing({ project: "proj" });
    expect(collections).toContain("scratch [");
    expect(collections).not.toContain("docs [");
  });
});
