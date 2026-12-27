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

import { readManifestFiles } from "../../../../../src/core/adapters/filesystem/dependency-manifests.js";
import {
  ReviewChangesOps,
  type ReviewChangesOpsDeps,
} from "../../../../../src/core/api/internal/ops/review-changes-ops.js";
import { extractReviewFile, isWalkedReviewFile } from "../../../../../src/core/api/internal/ops/review-edge-overlay.js";
import type { BoundaryPolicy } from "../../../../../src/core/contracts/types/boundary-policy.js";
import type { SymbolDefinition } from "../../../../../src/core/contracts/types/codegraph.js";
import type { DiffDetectorFinding } from "../../../../../src/core/contracts/types/diff-detector-finding.js";
import type { CollectionEntry } from "../../../../../src/core/contracts/types/registry.js";
import {
  collectSymbols,
  DefaultSymbolIdComposer,
  LanguageFactory,
} from "../../../../../src/core/domains/language/index.js";
import { symbolDefinitionsOf } from "../../../../../src/core/domains/trajectory/codegraph/symbols/index.js";

type SourceTree = Readonly<Record<string, string>>;

// As the composition builds it: Go reads its module path through the manifest reader.
const languageFactory = await LanguageFactory.preloaded({ manifestFilesReader: readManifestFiles });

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

/** What {@link DOMAIN_NEVER_USES_UI} declares, plus a layer domain may use. */
const DOMAIN_USES_DATA: BoundaryPolicy = {
  ruleSets: DOMAIN_NEVER_USES_UI.ruleSets.map((ruleSet) => ({
    ...ruleSet,
    layers: [
      { name: "ui", paths: ["src/ui/**"], mayDependOn: [{ layer: "domain" }] },
      { name: "data", paths: ["src/data/**"], mayDependOn: [] },
      { name: "domain", paths: ["src/domain/**"], mayDependOn: [{ layer: "data" }] },
    ],
  })),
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

const reviewEdgeExtraction = { languageFactory, collectSymbols, composer: new DefaultSymbolIdComposer() };

/** The definitions the index holds of a file. */
function definitionsIn(relPath: string, text: string): SymbolDefinition[] {
  const walked = extractReviewFile(reviewEdgeExtraction, relPath, text, {});
  return isWalkedReviewFile(walked) ? symbolDefinitionsOf(walked) : [];
}

function reviewOpsOver(
  repo: string,
  indexed: IndexedSide,
  childOwns: (relPath: string) => boolean = () => false,
  policy: BoundaryPolicy = DOMAIN_NEVER_USES_UI,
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
  const relPaths = Object.keys(indexed.files).filter((relPath) => !/\.(json|mod)$/.test(relPath));
  const graphDb = {
    close: async () => undefined,
    readTemporalCochangeGraph: async () => ({ meta: null, edges: [] }),
    readNonPublicMemberEdges: async () => [],
    readTypeNameRows: async () => [],
    listAllSymbols: async () => relPaths.flatMap((relPath) => definitionsIn(relPath, indexed.files[relPath])),
    listFileContentHashes: async () => relPaths.map((relPath) => ({ relPath, contentHash: relPath })),
    listPass1Aggregates: async () => [],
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
    reviewEdgeExtraction,
    windowMonths: 6,
    collectionRoute: (name) => (relPath) => childOwns(relPath) === (name === "code_kid"),
    readBoundaryPolicy: () => ({ state: "declared", policy }),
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

/** The findings over an index of the merge-base and over one of the tree, neither of which may change them. */
async function forbiddenEdgesUnderEitherIndex(
  base: SourceTree,
  tree: SourceTree,
  edges: { base: IndexedSide["edges"]; tree: IndexedSide["edges"] },
  policy: BoundaryPolicy = DOMAIN_USES_DATA,
): Promise<{ indexOfBase: string[]; indexOfTree: string[] }> {
  const repo = changedRepo(base, tree);
  const over = async (indexed: IndexedSide) => forbiddenEdgesOf(reviewOpsOver(repo, indexed, undefined, policy), repo);
  return {
    indexOfBase: await over({ files: base, edges: edges.base }),
    indexOfTree: await over({ files: tree, edges: edges.tree }),
  };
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

interface UnchangedImport {
  base: SourceTree;
  tree: SourceTree;
  /** The importer's edge on each side of the change. */
  edge: { base: readonly [string, string]; tree: readonly [string, string] };
}

const ORDER_TS = 'import { button } from "../ui/button";\nexport const order = button;\n';
const ORDER_PY = "from ui.button import BUTTON\nORDER = BUTTON\n";
const ORDER_RB = "class Order\n  def call\n    Button.new\n  end\nend\n";
/** The same export in a text git does not recognise as the old file. */
const REWRITTEN_BUTTON_TS = "function render(): string {\n  return document.title;\n}\nexport { render as button };\n";
const BUTTON_RB = "class Button\n  def draw\n    1\n  end\nend\n";
const REWRITTEN_BUTTON_RB =
  "class Button\n  include Comparable\n\n  attr_reader :title, :width\n\n  def initialize(title: nil, width: 80)\n" +
  "    @title = title\n    @width = width\n  end\nend\n";
const PYTHON_PACKAGES = { "src/ui/__init__.py": "", "src/domain/__init__.py": "" };

const typescriptOrder = (sides: { base: SourceTree; tree: SourceTree; from: string; to: string }): UnchangedImport => ({
  base: { ...sides.base, "src/domain/order.ts": ORDER_TS },
  tree: { ...sides.tree, "src/domain/order.ts": `${ORDER_TS}export const touched = 1;\n` },
  edge: { base: ["src/domain/order.ts", sides.from], tree: ["src/domain/order.ts", sides.to] },
});

const rubyOrder = (from: string, to: string): UnchangedImport => ({
  base: { [from]: BUTTON_RB, "src/domain/order.rb": ORDER_RB },
  tree: { [to]: REWRITTEN_BUTTON_RB, "src/domain/order.rb": `${ORDER_RB}\nTOUCHED = 1\n` },
  edge: { base: ["src/domain/order.rb", from], tree: ["src/domain/order.rb", to] },
});

const reviewUnchangedImport = async ({ base, tree, edge }: UnchangedImport) =>
  forbiddenEdgesUnderEitherIndex(base, tree, { base: [edge.base], tree: [edge.tree] });

describe("ReviewChangesOps — an unchanged import whose target changed", () => {
  it.each<[string, UnchangedImport]>([
    [
      "a component that became a directory with a barrel",
      typescriptOrder({
        base: { "src/ui/button.tsx": BUTTON_TS },
        tree: { "src/ui/button/button.tsx": BUTTON_TS, "src/ui/button/index.ts": 'export * from "./button";\n' },
        from: "src/ui/button.tsx",
        to: "src/ui/button/index.ts",
      }),
    ],
    [
      "a Python module that became a package",
      {
        base: { ...PYTHON_PACKAGES, "src/ui/button.py": BUTTON_PY, "src/domain/order.py": ORDER_PY },
        tree: {
          ...PYTHON_PACKAGES,
          "src/ui/button/core.py": BUTTON_PY,
          "src/ui/button/__init__.py": "from ui.button.core import BUTTON\n",
          "src/domain/order.py": `${ORDER_PY}TOUCHED = 1\n`,
        },
        edge: {
          base: ["src/domain/order.py", "src/ui/button.py"],
          tree: ["src/domain/order.py", "src/ui/button/__init__.py"],
        },
      },
    ],
    [
      "a file rewritten under another extension",
      typescriptOrder({
        base: { "src/ui/button.ts": BUTTON_TS },
        tree: { "src/ui/button.tsx": REWRITTEN_BUTTON_TS },
        from: "src/ui/button.ts",
        to: "src/ui/button.tsx",
      }),
    ],
    ["a Ruby class rewritten into another file of its layer", rubyOrder("src/ui/button.rb", "src/ui/w/button.rb")],
  ])("is silent on %s", async (_name, change) => {
    expect(await reviewUnchangedImport(change)).toEqual({ indexOfBase: [], indexOfTree: [] });
  });

  it("reports a Ruby class rewritten from an allowed layer into a forbidden one", async () => {
    const reported = ["src/domain/order.rb -> src/ui/button.rb"];

    expect(await reviewUnchangedImport(rubyOrder("src/data/button.rb", "src/ui/button.rb"))).toEqual({
      indexOfBase: reported,
      indexOfTree: reported,
    });
  });

  it("reports a Ruby class extracted from its user's own file into a forbidden layer", async () => {
    const base = { "src/domain/order.rb": `${BUTTON_RB}\n${ORDER_RB}`, "src/ui/page.rb": "class Page\nend\n" };
    const tree = { ...base, "src/domain/order.rb": ORDER_RB, "src/ui/button.rb": BUTTON_RB };
    const reported = ["src/domain/order.rb -> src/ui/button.rb"];

    expect(
      await forbiddenEdgesUnderEitherIndex(base, tree, {
        base: [],
        tree: [["src/domain/order.rb", "src/ui/button.rb"]],
      }),
    ).toEqual({ indexOfBase: reported, indexOfTree: reported });
  });

  // One alias, two roots: the same text names another layer's barrel once that barrel exists.
  const WIDGETS_TSCONFIG = JSON.stringify({
    compilerOptions: { baseUrl: ".", paths: { "@/*": ["src/ui/*", "src/data/*", "src/domain/*"] } },
  });
  const aliasOrder = 'import { button } from "@/button";\nexport const order = button;\n';

  it("reports a target that became a barrel in another, forbidden layer", async () => {
    const base = {
      "tsconfig.json": WIDGETS_TSCONFIG,
      "src/data/button.ts": BUTTON_TS,
      "src/domain/order.ts": aliasOrder,
    };
    const tree = {
      "tsconfig.json": WIDGETS_TSCONFIG,
      "src/ui/button/index.ts": REWRITTEN_BUTTON_TS,
      "src/domain/order.ts": `${aliasOrder}export const touched = 1;\n`,
    };
    const reported = ["src/domain/order.ts -> src/ui/button/index.ts"];

    expect(
      await forbiddenEdgesUnderEitherIndex(base, tree, {
        base: [["src/domain/order.ts", "src/data/button.ts"]],
        tree: [["src/domain/order.ts", "src/ui/button/index.ts"]],
      }),
    ).toEqual({ indexOfBase: reported, indexOfTree: reported });
  });

  it("reports a created file that shadows the allowed target of an alias", async () => {
    const base = {
      "tsconfig.json": WIDGETS_TSCONFIG,
      "src/domain/button.ts": BUTTON_TS,
      "src/domain/order.ts": aliasOrder,
    };
    const tree = {
      ...base,
      "src/ui/button.ts": REWRITTEN_BUTTON_TS,
      "src/domain/order.ts": `${aliasOrder}export const touched = 1;\n`,
    };
    const reported = ["src/domain/order.ts -> src/ui/button.ts"];

    expect(
      await forbiddenEdgesUnderEitherIndex(base, tree, {
        base: [["src/domain/order.ts", "src/domain/button.ts"]],
        tree: [["src/domain/order.ts", "src/ui/button.ts"]],
      }),
    ).toEqual({ indexOfBase: reported, indexOfTree: reported });
  });

  it("is silent when one of two imports of the target was there, and reports the one it adds", async () => {
    const { base, tree, edge } = typescriptOrder({
      base: { "src/ui/button.tsx": BUTTON_TS, "src/ui/page.ts": "export const page = 1;\n" },
      tree: {
        "src/ui/button/index.ts": REWRITTEN_BUTTON_TS,
        "src/ui/page.ts": "export const page = 1;\n",
      },
      from: "src/ui/button.tsx",
      to: "src/ui/button/index.ts",
    });
    const twice = { ...tree, "src/domain/order.ts": `${ORDER_TS}import { button as b } from "../ui/button/index";\n` };
    const withPage = { ...tree, "src/domain/order.ts": `${ORDER_TS}import { page } from "../ui/page";\n` };
    const reported = ["src/domain/order.ts -> src/ui/page.ts"];

    expect(await reviewUnchangedImport({ base, tree: twice, edge })).toEqual({ indexOfBase: [], indexOfTree: [] });
    expect(await reviewUnchangedImport({ base, tree: withPage, edge })).toEqual({
      indexOfBase: reported,
      indexOfTree: reported,
    });
  });
});

describe("ReviewChangesOps — a file created beside the moved target's old path", () => {
  it.each([
    ["a file", "src/ui/button.tsx", "src/ui/widgets/button.tsx"],
    ["a directory's index", "src/ui/button/index.tsx", "src/ui/widgets/button/index.tsx"],
  ])("does not turn the old breach into a new one: %s", async (_name, from, to) => {
    const importer = "src/domain/order.ts";
    const base = { [from]: BUTTON_TS, [importer]: ORDER_TS };
    const tree = {
      [to]: BUTTON_TS,
      "src/ui/button.ts": 'export * from "./widgets/button";\n',
      [importer]: ORDER_TS.replace("../ui/button", "../ui/widgets/button"),
    };

    expect(
      await forbiddenEdgesUnderEitherIndex(base, tree, { base: [[importer, from]], tree: [[importer, to]] }),
    ).toEqual({ indexOfBase: [], indexOfTree: [] });
  });
});

describe("ReviewChangesOps — an old import that found nothing before the change", () => {
  const CONSTANTS_PY = "WIDTH = 100\nHEIGHT = 50\nDEPTH = 10\n";
  const pythonOrder = "from ui.a import WIDTH\nORDER = WIDTH\n";
  const typescriptPageOrder = 'import { page } from "../ui/page";\nexport const order = page;\n';

  it.each<[string, { base: SourceTree; tree: SourceTree; importer: string; target: string }]>([
    [
      "a namespace package that gets an empty __init__.py",
      {
        base: {
          ...PYTHON_PACKAGES,
          "src/ui/w/a.py": CONSTANTS_PY,
          "src/domain/order.py": "from ui.w import a\nORDER = a\n",
        },
        tree: {
          ...PYTHON_PACKAGES,
          "src/ui/w/a.py": CONSTANTS_PY,
          "src/ui/w/__init__.py": "",
          "src/domain/order.py": "from ui.w import a\nORDER = a\nTOUCHED = 1\n",
        },
        importer: "src/domain/order.py",
        target: "src/ui/w/__init__.py",
      },
    ],
    [
      "a created Python module that declares constants only",
      {
        base: { ...PYTHON_PACKAGES, "src/domain/order.py": pythonOrder },
        tree: {
          ...PYTHON_PACKAGES,
          "src/ui/a.py": CONSTANTS_PY,
          "src/domain/order.py": `${pythonOrder}TOUCHED = 1\n`,
        },
        importer: "src/domain/order.py",
        target: "src/ui/a.py",
      },
    ],
    [
      "a Python module moved there from another layer",
      {
        base: {
          ...PYTHON_PACKAGES,
          "src/data/__init__.py": "",
          "src/data/a.py": CONSTANTS_PY,
          "src/domain/order.py": pythonOrder,
        },
        tree: {
          ...PYTHON_PACKAGES,
          "src/data/__init__.py": "",
          "src/ui/a.py": CONSTANTS_PY,
          "src/domain/order.py": `${pythonOrder}TOUCHED = 1\n`,
        },
        importer: "src/domain/order.py",
        target: "src/ui/a.py",
      },
    ],
    [
      "a TypeScript module moved there from another layer",
      {
        base: { "src/data/page.ts": BUTTON_TS, "src/domain/order.ts": typescriptPageOrder },
        tree: {
          "src/ui/page.ts": BUTTON_TS,
          "src/domain/order.ts": `${typescriptPageOrder}export const touched = 1;\n`,
        },
        importer: "src/domain/order.ts",
        target: "src/ui/page.ts",
      },
    ],
  ])("is silent on %s", async (_name, { base, tree, importer, target }) => {
    expect(await forbiddenEdgesUnderEitherIndex(base, tree, { base: [], tree: [[importer, target]] })).toEqual({
      indexOfBase: [],
      indexOfTree: [],
    });
  });
});

/** Domain may use data alone; a barrel in ui may stand in front of any other layer. */
const DOMAIN_USES_DATA_ONLY: BoundaryPolicy = {
  ruleSets: DOMAIN_NEVER_USES_UI.ruleSets.map((ruleSet) => ({
    ...ruleSet,
    layers: [
      { name: "ui", paths: ["src/ui/**"], mayDependOn: [{ layer: "domain" }, { layer: "data" }, { layer: "infra" }] },
      { name: "infra", paths: ["src/infra/**"], mayDependOn: [] },
      { name: "data", paths: ["src/data/**"], mayDependOn: [] },
      { name: "domain", paths: ["src/domain/**"], mayDependOn: [{ layer: "data" }] },
    ],
  })),
};

interface RewrittenImport {
  base: SourceTree;
  tree: SourceTree;
  /** The importers' edges on each side of the change. */
  edges: { base: IndexedSide["edges"]; tree: IndexedSide["edges"] };
}

const reviewRewrittenImport = async ({ base, tree, edges }: RewrittenImport) =>
  forbiddenEdgesUnderEitherIndex(base, tree, edges, DOMAIN_USES_DATA_ONLY);

const underEitherIndex = (findings: readonly string[]) => ({ indexOfBase: findings, indexOfTree: findings });

const ORDER = "src/domain/order.ts";
const importing = (...specifiers: string[]) =>
  `${specifiers.map((specifier, i) => `import { button as button${i} } from "${specifier}";\n`).join("")}export const order = 1;\n`;
const BUTTON_BARREL = 'export * from "./button.js";\n';
const PAGE_TS = "export function button(): string {\n  return document.title;\n}\n";

/** `ui/button.ts` became a directory with a barrel, and each importer names the barrel's file now. */
const buttonDirectory = (...importers: string[]): RewrittenImport => ({
  base: {
    "src/ui/button.ts": BUTTON_TS,
    ...Object.fromEntries(importers.map((importer) => [importer, importing("../ui/button.js")])),
  },
  tree: {
    "src/ui/button/button.ts": BUTTON_TS,
    "src/ui/button/index.ts": BUTTON_BARREL,
    ...Object.fromEntries(importers.map((importer) => [importer, importing("../ui/button/index.js")])),
  },
  edges: {
    base: importers.map((importer) => [importer, "src/ui/button.ts"] as const),
    tree: importers.map((importer) => [importer, "src/ui/button/index.ts"] as const),
  },
});

describe("ReviewChangesOps — an import rewritten to the barrel in front of its moved target", () => {
  it.each<[string, RewrittenImport]>([
    ["one importer", buttonDirectory(ORDER)],
    ["two importers", buttonDirectory(ORDER, "src/domain/total.ts")],
    [
      "a Python package in front of the moved module",
      {
        base: { ...PYTHON_PACKAGES, "src/ui/button.py": BUTTON_PY, "src/domain/order.py": ORDER_PY },
        tree: {
          ...PYTHON_PACKAGES,
          "src/ui/widgets/core.py": BUTTON_PY,
          "src/ui/widgets/__init__.py": "from ui.widgets.core import BUTTON\n",
          "src/domain/order.py": ORDER_PY.replace("ui.button", "ui.widgets"),
        },
        edges: {
          base: [["src/domain/order.py", "src/ui/button.py"]],
          tree: [["src/domain/order.py", "src/ui/widgets/__init__.py"]],
        },
      },
    ],
  ])("keeps the old breach out: %s", async (_name, change) => {
    expect(await reviewRewrittenImport(change)).toEqual(underEitherIndex([]));
  });

  it("keeps the old breach out when another collection owns the barrel", async () => {
    const { base, tree, edges } = buttonDirectory(ORDER);

    expect(
      await forbiddenEdges(changedRepo(base, tree), { files: base, edges: edges.base }, (relPath) =>
        relPath.startsWith("src/ui/"),
      ),
    ).toEqual([]);
  });

  it("reports a barrel in another layer the importer may not use", async () => {
    const change: RewrittenImport = {
      base: { "src/infra/button.ts": BUTTON_TS, [ORDER]: importing("../infra/button.js") },
      tree: {
        "src/infra/button/button.ts": BUTTON_TS,
        "src/ui/index.ts": 'export * from "../infra/button/button.js";\n',
        [ORDER]: importing("../ui/index.js"),
      },
      edges: { base: [[ORDER, "src/infra/button.ts"]], tree: [[ORDER, "src/ui/index.ts"]] },
    };

    expect(await reviewRewrittenImport(change)).toEqual(underEitherIndex([`${ORDER} -> src/ui/index.ts`]));
  });

  it("reports the rewrite of an allowed import into a forbidden layer", async () => {
    const change: RewrittenImport = {
      base: { "src/data/button.ts": BUTTON_TS, [ORDER]: importing("../data/button.js") },
      tree: {
        "src/data/button/button.ts": BUTTON_TS,
        "src/ui/index.ts": 'export * from "../data/button/button.js";\n',
        [ORDER]: importing("../ui/index.js"),
      },
      edges: { base: [[ORDER, "src/data/button.ts"]], tree: [[ORDER, "src/ui/index.ts"]] },
    };

    expect(await reviewRewrittenImport(change)).toEqual(underEitherIndex([`${ORDER} -> src/ui/index.ts`]));
  });

  it("lets one lost import cover one of two new breaches", async () => {
    const { base, tree, edges } = buttonDirectory(ORDER);
    const change: RewrittenImport = {
      base,
      tree: {
        ...tree,
        "src/ui/button/compact.ts": 'export { button } from "./button.js";\nexport const compact = true;\n',
        [ORDER]: importing("../ui/button/index.js", "../ui/button/compact.js"),
      },
      edges: { ...edges, tree: [...edges.tree, [ORDER, "src/ui/button/compact.ts"]] },
    };

    expect(await reviewRewrittenImport(change)).toEqual(underEitherIndex([`${ORDER} -> src/ui/button/compact.ts`]));
  });

  it("does not count an import that is still there as lost", async () => {
    const { base, tree } = buttonDirectory(ORDER);
    const barrel = [ORDER, "src/ui/button/index.ts"] as const;
    const movedFile = [ORDER, "src/ui/button/button.ts"] as const;
    const besideMovedFile = { ...tree, [ORDER]: importing("../ui/button/button.js", "../ui/button/index.js") };

    expect(
      await reviewRewrittenImport({
        base,
        tree: besideMovedFile,
        edges: { base: [[ORDER, "src/ui/button.ts"]], tree: [movedFile, barrel] },
      }),
    ).toEqual(underEitherIndex([barrel.join(" -> ")]));

    const compact = [ORDER, "src/ui/button/compact.ts"] as const;
    const besideUnchangedText = {
      ...tree,
      "src/ui/button/compact.ts": 'export { button } from "./button.js";\nexport const compact = true;\n',
      [ORDER]: importing("../ui/button", "../ui/button/compact.js"),
    };

    expect(
      await reviewRewrittenImport({
        base: { ...base, [ORDER]: importing("../ui/button") },
        tree: besideUnchangedText,
        edges: { base: [[ORDER, "src/ui/button.ts"]], tree: [barrel, compact] },
      }),
    ).toEqual(underEitherIndex([compact.join(" -> ")]));
  });

  it.each<[string, { base: SourceTree; tree: SourceTree }]>([
    [
      "a swap where both files stay",
      {
        base: { "src/ui/button.ts": BUTTON_TS, "src/ui/page.ts": PAGE_TS },
        tree: { "src/ui/button.ts": BUTTON_TS, "src/ui/page.ts": PAGE_TS },
      },
    ],
    [
      "a created file when the old target was deleted",
      { base: { "src/ui/button.ts": BUTTON_TS }, tree: { "src/ui/page.ts": PAGE_TS } },
    ],
    [
      "a created file that does not lead to the moved target",
      {
        base: { "src/ui/button.ts": BUTTON_TS },
        tree: { "src/ui/widgets/button.ts": BUTTON_TS, "src/ui/page.ts": PAGE_TS },
      },
    ],
  ])("reports %s", async (_name, { base, tree }) => {
    const change: RewrittenImport = {
      base: { ...base, [ORDER]: importing("../ui/button.js") },
      tree: { ...tree, [ORDER]: importing("../ui/page.js") },
      edges: { base: [[ORDER, "src/ui/button.ts"]], tree: [[ORDER, "src/ui/page.ts"]] },
    };

    expect(await reviewRewrittenImport(change)).toEqual(underEitherIndex([`${ORDER} -> src/ui/page.ts`]));
  });
});

describe("ReviewChangesOps — a Go import, which names a package and not a file", () => {
  const GO_MOD = { "go.mod": "module shop\n\ngo 1.22\n" };
  const ORDER_GO = "src/domain/order.go";
  const goFunction = (name: string) =>
    `// ${name} draws the ${name} part of a page and answers its width.\nfunc ${name}() int {\n\twidth := len("${name}")\n\treturn width * 2\n}\n`;
  const uiFile = (...names: string[]) => `package ui\n\n${names.map(goFunction).join("\n")}`;
  const orderUsing = (...names: string[]) =>
    `package domain\n\nimport "shop/src/ui"\n\nfunc Order() int {\n\treturn ${names.map((name) => `ui.${name}()`).join(" + ")}\n}\n`;
  const ORDER_WITHOUT_UI = "package domain\n\nfunc Order() int {\n\treturn 1\n}\n";
  const touched = (text: string) => `${text}\nconst Touched = 1\n`;

  const reviewGoChange = async (
    base: SourceTree,
    tree: SourceTree,
    targets: { base: readonly string[]; tree: readonly string[] },
  ) =>
    forbiddenEdgesUnderEitherIndex(
      { ...GO_MOD, ...base },
      { ...GO_MOD, ...tree },
      {
        base: targets.base.map((target) => [ORDER_GO, target] as const),
        tree: targets.tree.map((target) => [ORDER_GO, target] as const),
      },
    );

  it("reports an import the change adds, and is silent on one that was there", async () => {
    const ui = { "src/ui/button.go": uiFile("Button") };
    const importing = orderUsing("Button");

    expect(
      await reviewGoChange(
        { ...ui, [ORDER_GO]: ORDER_WITHOUT_UI },
        { ...ui, [ORDER_GO]: importing },
        { base: [], tree: ["src/ui/button.go"] },
      ),
    ).toEqual(underEitherIndex([`${ORDER_GO} -> src/ui/button.go`]));
    expect(
      await reviewGoChange(
        { ...ui, [ORDER_GO]: importing },
        { ...ui, [ORDER_GO]: touched(importing) },
        { base: ["src/ui/button.go"], tree: ["src/ui/button.go"] },
      ),
    ).toEqual(underEitherIndex([]));
  });

  it.each<[string, { baseUi: SourceTree; treeUi: SourceTree; base: string; tree: string }]>([
    [
      "the file that declares the name was renamed",
      {
        baseUi: { "src/ui/button.go": uiFile("Button") },
        treeUi: { "src/ui/widget.go": uiFile("Button") },
        base: orderUsing("Button"),
        tree: touched(orderUsing("Button")),
      },
    ],
    [
      "the file that declares the names was split",
      {
        baseUi: { "src/ui/parts.go": uiFile("Button", "Panel") },
        treeUi: { "src/ui/button.go": uiFile("Button"), "src/ui/panel.go": uiFile("Panel") },
        base: orderUsing("Button", "Panel"),
        tree: touched(orderUsing("Button", "Panel")),
      },
    ],
    [
      "the importer uses one more name of the package",
      {
        baseUi: { "src/ui/button.go": uiFile("Button") },
        treeUi: { "src/ui/button.go": uiFile("Button"), "src/ui/panel.go": uiFile("Panel") },
        base: orderUsing("Button"),
        tree: orderUsing("Button", "Panel"),
      },
    ],
  ])("is silent on an old import when %s", async (_name, { baseUi, treeUi, base, tree }) => {
    expect(
      await reviewGoChange(
        { ...baseUi, [ORDER_GO]: base },
        { ...treeUi, [ORDER_GO]: tree },
        { base: Object.keys(baseUi), tree: Object.keys(treeUi) },
      ),
    ).toEqual(underEitherIndex([]));
  });
});
