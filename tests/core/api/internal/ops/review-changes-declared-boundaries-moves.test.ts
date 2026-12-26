/**
 * Declared boundaries over a change that moves files (bd tea-rags-mcp-r8hme.55.11):
 * a forbidden edge that only followed its file is not the change's finding,
 * however the base text spelled the file and whichever side of the move the
 * index was built on. Real repositories, git's own rename detection and the
 * real extraction.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  ReviewChangesOps,
  type ReviewChangesOpsDeps,
} from "../../../../../src/core/api/internal/ops/review-changes-ops.js";
import type { BoundaryPolicy } from "../../../../../src/core/contracts/types/boundary-policy.js";
import type { DiffDetectorFinding } from "../../../../../src/core/contracts/types/diff-detector-finding.js";
import type { CollectionEntry } from "../../../../../src/core/contracts/types/registry.js";
import {
  collectSymbols,
  DefaultSymbolIdComposer,
  LanguageFactory,
} from "../../../../../src/core/domains/language/index.js";

type SourceTree = Readonly<Record<string, string>>;

const languageFactory = await LanguageFactory.preloaded({});

const DOMAIN_NEVER_USES_UI: BoundaryPolicy = {
  ruleSets: [
    {
      source: ".tea-rags/boundaries.yml",
      layers: [
        { name: "ui", paths: ["src/ui/**"], mayDependOn: [{ layer: "domain" }] },
        { name: "domain", paths: ["src/domain/**"], mayDependOn: [] },
      ],
      exceptions: [],
    },
  ],
};

const repos: string[] = [];
afterEach(() => {
  for (const repo of repos.splice(0)) rmSync(repo, { recursive: true, force: true });
});

/** A repository whose HEAD holds `base` and whose working tree holds `tree` instead. */
function changedRepo(base: SourceTree, tree: SourceTree): string {
  const repo = realpathSync(mkdtempSync(join(tmpdir(), "review-boundary-moves-")));
  repos.push(repo);
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: repo });
  const write = (files: SourceTree) => {
    for (const [relPath, text] of Object.entries(files)) {
      mkdirSync(dirname(join(repo, relPath)), { recursive: true });
      writeFileSync(join(repo, relPath), text);
    }
  };
  git("init", "-q", "-b", "main");
  write(base);
  git("add", "-A");
  git("commit", "-q", "-m", "base");
  for (const relPath of Object.keys(base)) rmSync(join(repo, relPath));
  write(tree);
  return repo;
}

/** What the index holds: the files of one side of the change and the edges it resolved there. */
interface IndexedSide {
  files: SourceTree;
  edges: readonly (readonly [source: string, target: string])[];
}

function reviewOpsOver(
  repo: string,
  indexed: IndexedSide,
  childOwns: (relPath: string) => boolean = () => false,
): ReviewChangesOps {
  const parent = { collectionName: "code_main", path: repo, name: "proj" } as CollectionEntry;
  const child = {
    ...parent,
    collectionName: "code_kid",
    name: null,
    parent: "code_main",
    childName: "kid",
  } as unknown as CollectionEntry;
  const entries = [parent, child];
  const relPaths = Object.keys(indexed.files).filter((relPath) => !relPath.endsWith(".json"));
  const graphDb = {
    close: async () => undefined,
    readTemporalCochangeGraph: async () => ({ meta: null, edges: [] }),
    readNonPublicMemberEdges: async () => [],
    readTypeNameRows: async () => [],
    listAllSymbols: async () => [],
    listFileContentHashes: async () => relPaths.map((relPath) => ({ relPath, contentHash: relPath })),
    readFileDependencyGraph: async () => ({
      files: relPaths.map((relPath) => ({
        relPath,
        language: relPath.endsWith(".py") ? "python" : "typescript",
        symbolCount: 1,
      })),
      edges: indexed.edges.map(([sourceRelPath, targetRelPath]) => ({
        sourceRelPath,
        targetRelPath,
        callWeight: 1,
        importText: "indexed",
      })),
    }),
  };
  return new ReviewChangesOps({
    pool: {
      acquireReader: async () => ({ graphDb, symbolTable: {} }),
      hasDatabase: () => true,
    } as unknown as ReviewChangesOpsDeps["pool"],
    collectionRegistry: {
      get: (name: string) => entries.find(({ collectionName }) => collectionName === name) ?? null,
      list: () => entries,
      findByName: (name: string) => (name === "proj" ? parent : null),
      findByPath: () => null,
    },
    lexiconOps: { getNamingLexicon: vi.fn() },
    reviewEdgeExtraction: { languageFactory, collectSymbols, composer: new DefaultSymbolIdComposer() },
    windowMonths: 6,
    collectionRoute: (name) => (relPath) => childOwns(relPath) === (name === "code_kid"),
    readBoundaryPolicy: () => ({ state: "declared", policy: DOMAIN_NEVER_USES_UI }),
  });
}

async function forbiddenEdgesOf(ops: ReviewChangesOps, repo: string): Promise<string[]> {
  const { review } = await ops.reviewChanges({ project: "proj", path: repo, sections: ["architecture"] });
  const { findings } = review.sections.architecture as unknown as { findings: DiffDetectorFinding[] };
  return findings
    .filter(({ detector }) => detector === "declaredBoundaries")
    .map(({ subject }) => subject)
    .sort();
}

async function forbiddenEdges(
  repo: string,
  indexed: IndexedSide,
  childOwns?: (relPath: string) => boolean,
): Promise<string[]> {
  return forbiddenEdgesOf(reviewOpsOver(repo, indexed, childOwns), repo);
}

const BUTTON_TS = "export const button = 1;\nexport const label = 'button';\nexport const width = 100;\n";
const BUTTON_PY = "BUTTON = 1\nLABEL = 'button'\nWIDTH = 100\n";
const TSCONFIG = JSON.stringify({ compilerOptions: { baseUrl: ".", paths: { "@/*": ["src/*"] } } });

interface MovedTarget {
  oldTarget: string;
  newTarget: string;
  target: string;
  importer: string;
  /** The importer's other file, which imports nothing at the merge-base. */
  bystander: string;
  importOf: (side: "base" | "tree") => string;
  bystanderText: string;
  unchanged?: SourceTree;
  /** Files the move brings with it, on the tree side only. */
  added?: SourceTree;
}

const typescriptMove = (
  paths: Pick<MovedTarget, "oldTarget" | "newTarget" | "importOf" | "unchanged">,
): MovedTarget => ({
  ...paths,
  target: BUTTON_TS,
  importer: "src/domain/order.ts",
  bystander: "src/domain/total.ts",
  bystanderText: "export const total = 1;\n",
});

const MOVES: Readonly<Record<string, MovedTarget>> = {
  "a .tsx file that changed directory": typescriptMove({
    oldTarget: "src/ui/button.tsx",
    newTarget: "src/ui/widgets/button.tsx",
    importOf: (side) => `import { button } from "../ui/${side === "base" ? "" : "widgets/"}button.js";\n`,
  }),
  "a .ts file that became .tsx": typescriptMove({
    oldTarget: "src/ui/button.ts",
    newTarget: "src/ui/button.tsx",
    importOf: () => 'import { button } from "../ui/button";\n',
  }),
  "a .tsx file that became .ts": typescriptMove({
    oldTarget: "src/ui/button.tsx",
    newTarget: "src/ui/button.ts",
    importOf: () => 'import { button } from "../ui/button";\n',
  }),
  "a directory's index.ts": typescriptMove({
    oldTarget: "src/ui/button/index.ts",
    newTarget: "src/ui/widgets/button/index.ts",
    importOf: (side) => `import { button } from "../ui/${side === "base" ? "" : "widgets/"}button";\n`,
  }),
  "a file behind an @/ alias": typescriptMove({
    oldTarget: "src/ui/button.tsx",
    newTarget: "src/ui/widgets/button.tsx",
    importOf: (side) => `import { button } from "@/ui/${side === "base" ? "" : "widgets/"}button";\n`,
    unchanged: { "tsconfig.json": TSCONFIG },
  }),
  "a Python module": {
    oldTarget: "src/ui/button.py",
    newTarget: "src/ui/widgets/button.py",
    target: BUTTON_PY,
    importer: "src/domain/order.py",
    bystander: "src/domain/total.py",
    bystanderText: "TOTAL = 1\n",
    importOf: (side) => `from ui.${side === "base" ? "" : "widgets."}button import BUTTON\n`,
    unchanged: { "src/ui/__init__.py": "", "src/domain/__init__.py": "" },
    added: { "src/ui/widgets/__init__.py": "WIDGETS = True\n" },
  },
};

function sidesOf(move: MovedTarget): { base: SourceTree; tree: SourceTree } {
  const { unchanged, bystander, bystanderText, importer, importOf } = move;
  return {
    base: { ...unchanged, [move.oldTarget]: move.target, [bystander]: bystanderText, [importer]: importOf("base") },
    tree: {
      ...unchanged,
      ...move.added,
      [move.newTarget]: move.target,
      [bystander]: bystanderText,
      [importer]: `${importOf("tree")}\n`,
    },
  };
}

describe("ReviewChangesOps — a second review by the same server", () => {
  const importer = 'import { page } from "../ui/page";\nexport const order = page;\n';
  const base = { "src/domain/order.ts": "export const order = 1;\n", "src/ui/button.ts": BUTTON_TS };

  it("sees an import's target created since the first review", async () => {
    const repo = changedRepo(base, { ...base, "src/domain/order.ts": importer });
    const ops = reviewOpsOver(repo, { files: base, edges: [] });
    expect(await forbiddenEdgesOf(ops, repo)).toEqual([]);

    writeFileSync(join(repo, "src/ui/page.tsx"), "export const page = 1;\n");

    expect(await forbiddenEdgesOf(ops, repo)).toEqual(["src/domain/order.ts -> src/ui/page.tsx"]);
  });

  it("sees an import's target renamed from .ts to .tsx since the first review", async () => {
    const page = { "src/ui/page.ts": "export const page = 1;\n" };
    const repo = changedRepo({ ...base, ...page }, { ...base, ...page, "src/domain/order.ts": importer });
    const ops = reviewOpsOver(repo, { files: { ...base, ...page }, edges: [] });
    expect(await forbiddenEdgesOf(ops, repo)).toEqual(["src/domain/order.ts -> src/ui/page.ts"]);

    renameSync(join(repo, "src/ui/page.ts"), join(repo, "src/ui/page.tsx"));

    expect(await forbiddenEdgesOf(ops, repo)).toEqual(["src/domain/order.ts -> src/ui/page.tsx"]);
  });
});

describe("ReviewChangesOps — declared boundaries across a move", () => {
  describe.each(Object.entries(MOVES))("%s", (_name, move) => {
    const { base, tree } = sidesOf(move);
    const indexedSides: Record<string, IndexedSide> = {
      "older than the move": { files: base, edges: [[move.importer, move.oldTarget]] },
      "already holding the move": { files: tree, edges: [[move.importer, move.newTarget]] },
    };

    it.each(Object.entries(indexedSides))("keeps the old breach out, the index %s", async (_index, indexed) => {
      expect(await forbiddenEdges(changedRepo(base, tree), indexed)).toEqual([]);
    });

    it.each(Object.entries(indexedSides))(
      "reports an edge added beside the move, the index %s",
      async (_i, indexed) => {
        const withNewEdge = { ...tree, [move.bystander]: `${move.importOf("tree")}${move.bystanderText}` };

        expect(await forbiddenEdges(changedRepo(base, withNewEdge), indexed)).toEqual([
          `${move.bystander} -> ${move.newTarget}`,
        ]);
      },
    );
  });

  it("keeps an old breach out when importer and target both moved, whichever collection owns the target", async () => {
    const move = MOVES["a .tsx file that changed directory"];
    // Git calls it a move only when enough of the file stays.
    const importerBody = "export const order = button;\nexport const total = 1;\nexport const discount = 2;\n";
    const base = { ...sidesOf(move).base, [move.importer]: `${move.importOf("base")}${importerBody}` };
    const tree = {
      [move.newTarget]: move.target,
      [move.bystander]: move.bystanderText,
      "src/domain/sales/order.ts": `import { button } from "../../ui/widgets/button.js";\n${importerBody}`,
    };
    const indexed = { files: tree, edges: [["src/domain/sales/order.ts", move.newTarget] as const] };

    expect(await forbiddenEdges(changedRepo(base, tree), indexed)).toEqual([]);
    expect(await forbiddenEdges(changedRepo(base, tree), indexed, (relPath) => relPath.startsWith("src/ui/"))).toEqual(
      [],
    );
  });

  it("keeps an old breach out when another collection owns the moved .ts target", async () => {
    const move = typescriptMove({
      oldTarget: "src/ui/button.ts",
      newTarget: "src/ui/widgets/button.ts",
      importOf: (side) => `import { button } from "../ui/${side === "base" ? "" : "widgets/"}button.js";\n`,
    });
    const { base, tree } = sidesOf(move);
    const ownedByChild = (relPath: string) => relPath.startsWith("src/ui/");
    const indexed = { files: base, edges: [[move.importer, move.oldTarget] as const] };

    expect(await forbiddenEdges(changedRepo(base, tree), indexed, ownedByChild)).toEqual([]);
    expect(
      await forbiddenEdges(
        changedRepo(base, { ...tree, [move.bystander]: move.importOf("tree") }),
        indexed,
        ownedByChild,
      ),
    ).toEqual([`${move.bystander} -> ${move.newTarget}`]);
  });

  // The report judges an import by path before its target exists, so the breach is as old as the import.
  it("does not blame the change for an old import whose target it creates", async () => {
    const importer = 'import { page } from "../ui/page.js";\nexport const order = page;\n';
    const base = { "src/domain/order.ts": importer, "src/ui/button.ts": BUTTON_TS };
    const tree = { ...base, "src/domain/order.ts": `${importer}\n`, "src/ui/page.ts": "export const page = 1;\n" };

    expect(await forbiddenEdges(changedRepo(base, tree), { files: base, edges: [] })).toEqual([]);
  });
});
