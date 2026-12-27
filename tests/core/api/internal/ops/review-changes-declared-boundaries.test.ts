/**
 * Declared boundaries through `ReviewChangesOps` (bd tea-rags-mcp-r8hme.55.11):
 * the `architecture` section over a real repository and the real extraction.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DEV_ONLY_PACKAGE } from "../../../__helpers__/dev-only-chain-fixture.js";
import { readBoundaryPolicy } from "../../../../../src/bootstrap/boundary-policy-lookup.js";
import {
  ReviewChangesOps,
  type ReviewChangesOpsDeps,
} from "../../../../../src/core/api/internal/ops/review-changes-ops.js";
import type { BoundaryPolicy, BoundaryPolicyRead } from "../../../../../src/core/contracts/types/boundary-policy.js";
import type { FileDependencyEdge } from "../../../../../src/core/contracts/types/codegraph.js";
import type {
  DiffDetectorFinding,
  DiffDetectorStatus,
} from "../../../../../src/core/contracts/types/diff-detector-finding.js";
import type { CollectionEntry } from "../../../../../src/core/contracts/types/registry.js";
import {
  collectSymbols,
  DefaultSymbolIdComposer,
  LanguageFactory,
} from "../../../../../src/core/domains/language/index.js";

const languageFactory = await LanguageFactory.preloaded({});

const BASE: Readonly<Record<string, string>> = {
  "src/ui/button.ts": "export const button = 1;\nexport type Button = number;\n",
  "src/ui/page.ts": "export const page = 1;\n",
  "src/domain/order.ts": 'import type { Button } from "../ui/button.js";\nexport type Order = Button;\n',
  "src/domain/total.ts": 'import { button } from "../ui/button.js";\nexport const total = button;\n',
  "packages/kid/kid.ts": "export const kid = 1;\n",
};

const TYPE_ONLY_POLICY: BoundaryPolicy = {
  ruleSets: [
    {
      source: ".tea-rags/boundaries.yml",
      layers: [
        { name: "ui", paths: ["src/ui/**"], mayDependOn: [] },
        { name: "domain", paths: ["src/domain/**"], mayDependOn: [{ layer: "ui", typeOnly: true }] },
      ],
      exceptions: [],
    },
  ],
};
const GENERATED = ".tea-rags/generated/boundaries.eslint.mjs";

interface ArchitectureAnswer {
  built: boolean;
  findings: (DiffDetectorFinding & { collection?: string })[];
  detectors: DiffDetectorStatus[];
  change: { introducedCount: number; persisting: unknown[] };
}

interface ReviewerOptions {
  withChild?: boolean;
  withoutGraph?: string;
  indexedEdges?: FileDependencyEdge[];
}

describe("ReviewChangesOps — declared boundaries", () => {
  let repo: string;

  function write(relPath: string, text: string): void {
    mkdirSync(dirname(join(repo, relPath)), { recursive: true });
    writeFileSync(join(repo, relPath), text);
  }

  beforeEach(() => {
    repo = realpathSync(mkdtempSync(join(tmpdir(), "review-declared-boundaries-")));
    const git = (...args: string[]) =>
      execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: repo });
    git("init", "-q", "-b", "main");
    for (const [relPath, text] of Object.entries(BASE)) write(relPath, text);
    git("add", "-A");
    git("commit", "-q", "-m", "base");
    // One new breach, one reference that turned runtime, one old breach in a touched file.
    write("src/ui/page.ts", 'import { total } from "../domain/total.js";\nexport const page = total;\n');
    write("src/domain/order.ts", 'import { button } from "../ui/button.js";\nexport const order = button;\n');
    write("src/domain/total.ts", 'import { button } from "../ui/button.js";\nexport const total = button + 1;\n');
  });

  afterEach(() => {
    rmSync(repo, { recursive: true, force: true });
  });

  function reviewer(deps: Partial<ReviewChangesOpsDeps>, options: ReviewerOptions = {}) {
    const parent = { collectionName: "code_main", path: repo, name: "proj" } as CollectionEntry;
    const child = { ...parent, collectionName: "code_kid", name: null, parent: "code_main", childName: "kid" };
    const entries = options.withChild ? [parent, child as unknown as CollectionEntry] : [parent];
    const graphDb = {
      close: async () => undefined,
      readTemporalCochangeGraph: async () => ({ meta: null, edges: [] }),
      readNonPublicMemberEdges: async () => [],
      readTypeNameRows: async () => [],
      readFileDependencyGraph: async () => ({
        files: Object.keys(BASE).map((relPath) => ({ relPath, language: "typescript", symbolCount: 1 })),
        edges: options.indexedEdges ?? [],
      }),
    };
    return new ReviewChangesOps({
      pool: {
        acquireReader: async (collection: string) => {
          if (collection === options.withoutGraph) throw new Error("no such database");
          return { graphDb, symbolTable: {} };
        },
        hasDatabase: (collection: string) => collection !== options.withoutGraph,
      } as unknown as ReviewChangesOpsDeps["pool"],
      collectionRegistry: {
        get: (name: string) => entries.find((entry) => entry.collectionName === name) ?? null,
        list: () => entries,
        findByName: (name: string) => (name === "proj" ? parent : null),
        findByPath: () => null,
      },
      lexiconOps: { getNamingLexicon: vi.fn() },
      reviewEdgeExtraction: { languageFactory, collectSymbols, composer: new DefaultSymbolIdComposer() },
      windowMonths: 6,
      collectionRoute: (name) => (relPath) => relPath.startsWith("packages/kid/") === (name === "code_kid"),
      ...deps,
    });
  }

  async function review(deps: Partial<ReviewChangesOpsDeps>, options?: ReviewerOptions) {
    const result = await reviewer(deps, options).reviewChanges({
      project: "proj",
      path: repo,
      sections: ["architecture"],
    });
    const section = result.review.sections.architecture as unknown as ArchitectureAnswer;
    const ofFamily = <Row extends { detector: string }>(rows: readonly Row[]) =>
      rows.filter(({ detector }) => detector === "declaredBoundaries");
    return { result, section, findings: ofFamily(section.findings), rows: ofFamily(section.detectors) };
  }

  const declared = (): BoundaryPolicyRead => ({ state: "declared", policy: TYPE_ONLY_POLICY });

  it("lists what the change broke, as introduced, and not the breach a touched file already had", async () => {
    const readBoundaryPolicy = vi.fn(declared);

    const { findings, rows, section } = await review({ readBoundaryPolicy });

    expect(findings.map(({ subject }) => subject).sort()).toEqual([
      "src/domain/order.ts -> src/ui/button.ts",
      "src/ui/page.ts -> src/domain/total.ts",
    ]);
    expect(findings.map(({ evidence }) => evidence)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ breach: "typeOnlyBreach" }),
        expect.objectContaining({ breach: "forbidden", sourceLayer: "ui", targetLayer: "domain" }),
      ]),
    );
    expect(rows).toEqual([{ detector: "declaredBoundaries", built: true, findingCount: 2 }]);
    expect(section.change.introducedCount).toBeGreaterThanOrEqual(2);
    expect(readBoundaryPolicy).toHaveBeenCalledWith(repo);
  });

  it("lists a new forbidden import in a layer file inferred as test support (bd tea-rags-mcp-r8hme.55.15)", async () => {
    const { findings } = await review({
      readBoundaryPolicy: declared,
      readIndexedFileImports: async () =>
        new Map([
          ["tests/page.test.ts", { isTest: true, specifiers: ["../src/ui/page.js", "eslint"] }],
          ["src/ui/page.ts", { isTest: false, specifiers: ["eslint"] }],
        ]),
      readDeclaredTestDependencies: () => ({ developmentOnly: ["eslint"], runtime: [] }),
    });

    expect(findings.map(({ subject }) => subject).sort()).toEqual([
      "src/domain/order.ts -> src/ui/button.ts",
      "src/ui/page.ts -> src/domain/total.ts",
    ]);
  });

  it("does not list an indexed breach of a layer file inferred as test support when its base text cannot be read", async () => {
    const UNREADABLE = "unreadable-at-base";
    const breach = 'import { total } from "../domain/total.js";\n';
    write("src/domain/order.ts", BASE["src/domain/order.ts"]);
    write("src/domain/total.ts", BASE["src/domain/total.ts"]);
    write("src/ui/page.ts", `${breach}// ${UNREADABLE}\nexport const page = total;\n`);
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qam", "breach"], {
      cwd: repo,
    });
    write("src/ui/page.ts", `${breach}export const page = total + 1;\n`);
    let threw = false;

    const { findings } = await review(
      {
        readBoundaryPolicy: declared,
        readIndexedFileImports: async () =>
          new Map([
            ["tests/page.test.ts", { isTest: true, specifiers: ["../src/ui/page.js", DEV_ONLY_PACKAGE] }],
            ["src/ui/page.ts", { isTest: false, specifiers: [DEV_ONLY_PACKAGE] }],
          ]),
        readDeclaredTestDependencies: () => ({ developmentOnly: [DEV_ONLY_PACKAGE], runtime: [] }),
        reviewEdgeExtraction: {
          languageFactory,
          composer: new DefaultSymbolIdComposer(),
          collectSymbols: (...args) => {
            if (args[0].rootNode.text.includes(UNREADABLE)) {
              threw = true;
              throw new Error("base text cannot be read");
            }
            return collectSymbols(...args);
          },
        },
      },
      {
        indexedEdges: [
          {
            sourceRelPath: "src/ui/page.ts",
            targetRelPath: "src/domain/total.ts",
            callWeight: 1,
            importText: "../domain/total.js",
          },
        ],
      },
    );

    expect(threw).toBe(true);
    expect(findings).toEqual([]);
  });

  it("answers byte for byte as before when nothing is declared", async () => {
    const staleGeneratedFiles = vi.fn(async () => [{ relPaths: [GENERATED] }]);

    const unwired = await review({});
    const absent = await review({ readBoundaryPolicy: () => ({ state: "absent" }), staleGeneratedFiles });

    expect(JSON.stringify(absent.result)).toBe(JSON.stringify(unwired.result));
    expect(JSON.stringify(absent.result)).not.toContain("declaredBoundaries");
    expect(staleGeneratedFiles).not.toHaveBeenCalled();
  });

  it("answers the invalid declaration's message on the family's row and every other family as before", async () => {
    const message = ".tea-rags/boundaries.yml: layers is not a list";
    const unwired = await review({});

    const { section, rows } = await review({ readBoundaryPolicy: () => ({ state: "invalid", message }) });

    expect(rows).toEqual([{ detector: "declaredBoundaries", built: false, reason: message, findingCount: 0 }]);
    expect({
      ...section,
      detectors: section.detectors.filter(({ detector }) => detector !== "declaredBoundaries"),
    }).toEqual(unwired.section);
  });

  it("lists a generated linter file that fell behind the declaration", async () => {
    const staleGeneratedFiles = vi.fn(async () => [{ relPaths: [GENERATED] }]);

    const { findings, rows } = await review({ readBoundaryPolicy: declared, staleGeneratedFiles });

    expect(findings.filter(({ evidence }) => "kind" in evidence && evidence.kind === "staleLinterFile")).toEqual([
      expect.objectContaining({ subject: GENERATED, endpoints: { kind: "file", relPath: GENERATED } }),
    ]);
    expect(rows).toEqual([expect.objectContaining({ findingCount: 3 })]);
    expect(staleGeneratedFiles).toHaveBeenCalledWith(repo, TYPE_ONLY_POLICY);
  });

  describe("a generated linter file the tree does not have", () => {
    const missing = async () => [{ relPaths: [GENERATED], missingRelPaths: [GENERATED] }];
    const git = (...args: string[]) =>
      execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: repo });

    it("is not listed when the project never rendered it", async () => {
      const { findings } = await review({ readBoundaryPolicy: declared, staleGeneratedFiles: missing });

      expect(findings.map(({ subject }) => subject)).not.toContain(GENERATED);
    });

    it("is listed when the change deleted it", async () => {
      write(GENERATED, "export default [];\n");
      git("add", GENERATED);
      git("commit", "-q", "-m", "render the linter file");
      rmSync(join(repo, GENERATED));

      const { findings } = await review({ readBoundaryPolicy: declared, staleGeneratedFiles: missing });

      expect(findings.map(({ subject }) => subject)).toContain(GENERATED);
    });
  });

  it("lists a stale generated file though the first owning collection has no graph to judge", async () => {
    write("packages/kid/kid.ts", "export const kid = 2;\n");

    const { findings } = await review(
      { readBoundaryPolicy: declared, staleGeneratedFiles: async () => [{ relPaths: [GENERATED] }] },
      { withChild: true, withoutGraph: "code_main" },
    );

    expect(findings.map(({ subject }) => subject)).toEqual([GENERATED]);
  });

  it("answers a failed read of the declaration on the family's row alone", async () => {
    const unwired = await review({});

    mkdirSync(join(repo, ".tea-rags", "boundaries.yml"), { recursive: true });
    const { section, rows } = await review({ readBoundaryPolicy });

    expect(rows).toEqual([
      {
        detector: "declaredBoundaries",
        built: false,
        reason: expect.stringMatching(/\.tea-rags\/boundaries\.yml: cannot be read — EISDIR/),
        findingCount: 0,
      },
    ]);
    expect(section.findings).toEqual(unwired.section.findings);
  });

  it("keeps the forbidden edges when the generated files could not be checked", async () => {
    const { findings, rows } = await review({
      readBoundaryPolicy: declared,
      staleGeneratedFiles: async () => Promise.reject(new Error("EACCES: eslint.config.mjs")),
    });

    expect(findings).toHaveLength(2);
    expect(rows).toEqual([
      {
        detector: "declaredBoundaries",
        built: false,
        reason: "checking the generated linter files failed: EACCES: eslint.config.mjs",
        findingCount: 2,
      },
    ]);
  });

  it("lists a stale generated file once, however many collections own the changed files", async () => {
    write("packages/kid/kid.ts", "export const kid = 2;\n");

    const { result, findings } = await review(
      { readBoundaryPolicy: declared, staleGeneratedFiles: async () => [{ relPaths: [GENERATED] }] },
      { withChild: true },
    );

    expect(result.review.collections).toHaveLength(2);
    expect(findings.filter(({ subject }) => subject === GENERATED)).toHaveLength(1);
  });
});
