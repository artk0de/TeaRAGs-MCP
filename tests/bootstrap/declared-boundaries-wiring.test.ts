/**
 * What the composition root wires for declared boundaries (bd tea-rags-mcp-r8hme.55):
 * every surface of the real app context over a real `.tea-rags/boundaries.yml`.
 * Only the code graph and Qdrant's reads are stand-ins, so no daemon,
 * Qdrant or embedding server is touched.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { parseAppConfig } from "../../src/bootstrap/config/index.js";
import { createAppContext, type AppContext, type AppContextOptions } from "../../src/bootstrap/factory.js";
import { GraphDbClientPool } from "../../src/core/adapters/duckdb/pool.js";
import { QdrantAliasManager } from "../../src/core/adapters/qdrant/aliases.js";
import { QdrantCollectionAdmin } from "../../src/core/adapters/qdrant/collection-admin.js";
import { DaemonLock } from "../../src/core/adapters/qdrant/embedded/daemon-lock.js";
import { QdrantScroller } from "../../src/core/adapters/qdrant/scroller.js";
import { createComposition } from "../../src/core/api/index.js";
import { SHARED_LANGUAGE, type LanguageCodeVersions } from "../../src/core/contracts/types/language.js";
import { CollectionRegistry } from "../../src/core/domains/maintenance/registry/index.js";

const COLLECTION = "code_wired";

let base: string;
let repo: string;
let ctx: AppContext | undefined;

/** An app context over a data directory of its own, whose registry holds one project. */
async function openContext(
  languageVersions?: Record<string, Partial<LanguageCodeVersions>>,
  options?: AppContextOptions,
): Promise<AppContext> {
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
  ctx = await createAppContext(parseAppConfig(), options);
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

describe("the app context reads the tree's boundaries.yml on every surface", () => {
  const YML = ".tea-rags/boundaries.yml";
  const GENERATED = ".tea-rags/generated/boundaries.eslint.mjs";
  const FILES = ["src/ui/button.ts", "src/domain/order.ts", "src/domain/total.ts"];

  const write = (relPath: string, text: string): void => {
    mkdirSync(dirname(join(repo, relPath)), { recursive: true });
    writeFileSync(join(repo, relPath), text);
  };

  beforeEach(() => {
    const git = (...args: string[]) =>
      execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: repo });
    git("init", "-q", "-b", "main");
    write("src/ui/button.ts", "export const button = 1;\n");
    write("src/domain/order.ts", 'import { button } from "../ui/button.js";\nexport const order = button;\n');
    write("src/domain/total.ts", "export const total = 1;\n");
    write("eslint.config.mjs", "export default [];\n");
    write(GENERATED, "// rendered from an older declaration\n");
    write(
      YML,
      [
        "version: 1",
        "layers:",
        '  ui: { paths: ["src/ui/**"], mayDependOn: [domain] }',
        '  domain: { paths: ["src/domain/**"], mayDependOn: [] }',
        "",
      ].join("\n"),
    );
    git("add", "-A");
    git("commit", "-q", "-m", "base");

    const graphDb = {
      close: async () => undefined,
      readFileDependencyGraph: async () => ({
        files: FILES.map((relPath) => ({ relPath, language: "typescript", symbolCount: 1 })),
        edges: [{ sourceRelPath: FILES[1], targetRelPath: FILES[0], callWeight: 1, importText: "../ui/button.js" }],
      }),
      readNonPublicMemberEdges: async () => [],
      readTemporalCochangeGraph: async () => ({ meta: null, edges: [] }),
      readTypeNameRows: async () => [],
    };
    vi.spyOn(QdrantCollectionAdmin.prototype, "collectionExists").mockResolvedValue(true);
    // The index holds no payload.
    vi.spyOn(QdrantScroller.prototype, "scrollPayloadPages").mockImplementation(async function* () {});
    vi.spyOn(GraphDbClientPool.prototype, "hasDatabase").mockReturnValue(true);
    vi.spyOn(GraphDbClientPool.prototype, "acquireReader").mockResolvedValue({ graphDb, symbolTable: {} } as never);
  });

  it("judges the report's edges", async () => {
    const { app } = await openContext();

    const report = await app.getArchitectureReport({ path: repo, detectors: ["declaredBoundaries"] });

    expect(report.summary.declaredBoundaries).toMatchObject({ built: true, violationCount: 1 });
  });

  it("judges the report by the draft alone when the caller asks for it (bd tea-rags-mcp-sb7uw)", async () => {
    write(YML, "layers: 7\n");
    write(
      ".tea-rags/boundaries.draft.yml",
      `version: 1\nlayers:\n  shop: { paths: ["src/domain/**"], mayDependOn: [] }\n  view: { paths: ["src/ui/**"], mayDependOn: [] }\n`,
    );
    const { app } = await openContext(undefined, { judgeBoundaryDraft: true });

    const report = await app.getArchitectureReport({ path: repo, detectors: ["declaredBoundaries"] });

    expect(report.violations.declaredBoundaries).toMatchObject([
      { sourceLayer: "shop", targetLayer: "view", ruleSource: ".tea-rags/boundaries.draft.yml" },
    ]);
  });

  it("judges planned edges", async () => {
    const { app } = await openContext();

    const { plannedEdgeVerdicts } = await app.judgePlannedArchitectureEdges({
      path: repo,
      plannedEdges: [{ source: FILES[2], target: FILES[0] }],
    });

    expect(JSON.stringify(plannedEdgeVerdicts)).toContain(YML);
  });

  it("judges the edges a review's change adds", async () => {
    expect(await reviewedSubjects()).toContain(`${FILES[2]} -> ${FILES[0]}`);
  });

  it("lists the generated linter file a review finds out of date", async () => {
    expect(await reviewedSubjects()).toContain(GENERATED);
  });

  /** The subjects of the declared-boundaries findings on a change that adds one forbidden import. */
  async function reviewedSubjects(): Promise<string[]> {
    write("src/domain/total.ts", 'import { button } from "../ui/button.js";\nexport const total = button;\n');
    const { app } = await openContext();
    const { review } = await app.reviewChanges({ path: repo, sections: ["architecture"] });
    const { findings } = review.sections.architecture as unknown as {
      findings: { detector: string; subject: string }[];
    };
    return findings.filter(({ detector }) => detector === "declaredBoundaries").map(({ subject }) => subject);
  }
});
