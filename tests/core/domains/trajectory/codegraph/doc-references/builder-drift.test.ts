/**
 * `DocReferenceBuilder` — doc sections stamp the bodies of the targets they cite
 * (bd tea-rags-mcp-ltqx3, spec decisions 2–4), over a real DuckDB store.
 *
 * DIFFERENTIAL. Two stores replay the same step sequence:
 *
 *   - INCREMENTAL: one store, one completion after every step, exactly as
 *     production runs it.
 *   - FROM SCRATCH: a second fresh store. Before EVERY completion its
 *     doc-reference meta is set to a foreign revision (so every doc
 *     re-extracts, as a full rebuild) and every `cg_doc_target_hashes` row is
 *     dropped (so every cited target is rehashed from the current code). Its
 *     stamps persist between steps — they ARE the acknowledgement history —
 *     and every acknowledgement step is applied to both stores with the same
 *     locator.
 *
 * After every step the dirty sets (`listDirtyDocSections`, with stamped and
 * current hashes) of the two stores are equal. So the incremental path's
 * change detection — the per-file baseline, carry-over on re-extraction, key
 * removal — never diverges from "recompute everything now" under the same
 * history of edits and acknowledgements.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { DuckDbGraphClient } from "../../../../../../src/core/adapters/duckdb/client.js";
import type { CodegraphCollectionCompletionContext } from "../../../../../../src/core/contracts/types/codegraph-collection-completion.js";
import type { DocSectionLocator } from "../../../../../../src/core/contracts/types/codegraph-storage.js";
import type { SymbolDefinition } from "../../../../../../src/core/contracts/types/codegraph.js";
import type {
  DocSection,
  DocSectionSplitter,
} from "../../../../../../src/core/contracts/types/doc-section-splitter.js";
import { DATABASE_MIGRATIONS } from "../../../../../../src/core/domains/maintenance/migration/database/migrations/index.js";
import { runMigrations } from "../../../../../../src/core/domains/maintenance/migration/database/runner.js";
import { DocReferenceBuilder } from "../../../../../../src/core/domains/trajectory/codegraph/doc-references/index.js";
import { fileContentHash } from "../../../../../../src/core/primitives/ids/index.js";

/**
 * `## ` headings → one section each, like `builder-incremental.test.ts`'s
 * splitter: the production chunker merges small sections, which would hide the
 * neighbouring-section cases this suite enumerates.
 */
class HeadingSplitter implements DocSectionSplitter {
  split = async (relPath: string, content: string): Promise<DocSection[]> => {
    const lines = content.split("\n");
    const sections: DocSection[] = [];
    let start = 0;
    for (let i = 1; i <= lines.length; i++) {
      if (i === lines.length || lines[i]?.startsWith("## ")) {
        const heading = lines[start]?.startsWith("## ") ? [lines[start]?.slice(3) ?? ""] : [];
        sections.push({
          relPath,
          headingPath: heading,
          startLine: start + 1,
          endLine: i,
          text: lines.slice(start, i).join("\n"),
        });
        start = i;
      }
    }
    return sections;
  };
}

/** One method of a modelled class: its name and body version. */
interface MethodModel {
  name: string;
  version: number;
}
/** One modelled Ruby file holding one class. */
interface CodeFileModel {
  namespace: string;
  className: string;
  pad: number;
  methods: MethodModel[];
}
interface DriftState {
  code: Map<string, CodeFileModel>;
  docs: Map<string, string>;
}

/** The file's text and the walker's definitions, with 1-based inclusive line ranges. */
function render(relPath: string, file: CodeFileModel): { text: string; symbols: SymbolDefinition[] } {
  const lines: string[] = [];
  for (let i = 0; i < file.pad; i++) lines.push(`# pad ${i}`);
  const classId = `${file.namespace}::${file.className}`;
  const classStart = lines.length + 1;
  lines.push(`class ${file.className}`);
  const symbols: SymbolDefinition[] = [];
  for (const method of file.methods) {
    const start = lines.length + 1;
    lines.push(`  def ${method.name}`, `    ${method.name}_v${method.version}`, "  end");
    const symbolId = `${classId}#${method.name}`;
    symbols.push({
      symbolId,
      fqName: symbolId,
      shortName: method.name,
      relPath,
      scope: [file.namespace, file.className],
      startLine: start,
      endLine: lines.length,
    });
  }
  lines.push("end");
  symbols.unshift({
    symbolId: classId,
    fqName: classId,
    shortName: file.className,
    relPath,
    scope: [file.namespace],
    startLine: classStart,
    endLine: lines.length,
  });
  return { text: `${lines.join("\n")}\n`, symbols };
}

function initialState(): DriftState {
  return {
    code: new Map([
      [
        "app/shop/cart.rb",
        {
          namespace: "Shop",
          className: "Cart",
          pad: 0,
          methods: [
            { name: "total", version: 0 },
            { name: "tax", version: 0 },
          ],
        },
      ],
      ["app/shop/tax.rb", { namespace: "Shop", className: "Tax", pad: 2, methods: [{ name: "rate", version: 0 }] }],
    ]),
    docs: new Map([
      [
        "docs/shop.md",
        [
          "# Shop",
          "",
          "## Cart",
          "",
          "Totals via `Shop::Cart#total`.",
          "",
          "## Tax",
          "",
          "Rates via `Shop::Tax#rate`.",
          "",
          "## Cart",
          "",
          "Again `Shop::Cart#tax`.",
          "",
        ].join("\n"),
      ],
      [
        "docs/notes.md",
        [
          "# Notes",
          "",
          "## Overview",
          "",
          "Prose only.",
          "",
          "## Usage",
          "",
          "Use `Shop::Tax#rate` and `Shop::Cart`.",
          "",
          "## Files",
          "",
          "See [cart](../app/shop/cart.rb) and [tax](../app/shop/tax.rb) and [dir](../app/shop/).",
          "",
        ].join("\n"),
      ],
    ]),
  };
}

/** The project as the run sees it: texts, content hashes and the symbol table. */
function snapshotOf(state: DriftState) {
  const texts = new Map<string, string>(state.docs);
  const symbols: SymbolDefinition[] = [];
  for (const [relPath, file] of state.code) {
    const rendered = render(relPath, file);
    texts.set(relPath, rendered.text);
    symbols.push(...rendered.symbols);
  }
  const hashes = new Map([...texts].map(([relPath, text]) => [relPath, fileContentHash(text)]));
  return { texts, symbols, hashes };
}

/** A step: mutate the state, or acknowledge a section (applied to both stores). */
type Step =
  | { name: string; kind: "mutate"; apply: (state: DriftState) => void }
  | { name: string; kind: "ack"; pick: (dirty: DocSectionLocator[]) => DocSectionLocator | undefined };

const bodyEdit = (relPath: string, method: string): Step => ({
  name: `body edit ${relPath}#${method}`,
  kind: "mutate",
  apply: (s) => {
    const m = s.code.get(relPath)?.methods.find((x) => x.name === method);
    if (m) m.version++;
  },
});
const lineShift = (relPath: string): Step => ({
  name: `line shift ${relPath}`,
  kind: "mutate",
  apply: (s) => {
    const file = s.code.get(relPath);
    if (file) file.pad += 3;
  },
});
let editCounter = 0;
/** Append a prose line to the `nth` section headed `heading` (0-based among same headings). */
const editSection = (relPath: string, heading: string, nth = 0): Step => ({
  name: `edit section ${relPath} "${heading}"[${nth}]`,
  kind: "mutate",
  apply: (s) => {
    const text = s.docs.get(relPath);
    if (text === undefined) return;
    const lines = text.split("\n");
    let seen = -1;
    const at = lines.findIndex((line) => line === `## ${heading}` && ++seen === nth);
    if (at >= 0) lines.splice(at + 2, 0, `Edited prose ${++editCounter}.`);
    s.docs.set(relPath, lines.join("\n"));
  },
});
const renameMethod = (relPath: string, from: string, to: string): Step => ({
  name: `rename ${relPath}#${from} → ${to}`,
  kind: "mutate",
  apply: (s) => {
    const m = s.code.get(relPath)?.methods.find((x) => x.name === from);
    if (m) m.name = to;
  },
});
const removeMethod = (relPath: string, method: string): Step => ({
  name: `remove ${relPath}#${method}`,
  kind: "mutate",
  apply: (s) => {
    const file = s.code.get(relPath);
    if (file) file.methods = file.methods.filter((x) => x.name !== method);
  },
});
const removeFile = (relPath: string): Step => ({
  name: `remove file ${relPath}`,
  kind: "mutate",
  apply: (s) => void s.code.delete(relPath),
});
const ackFirstDirty = (): Step => ({ name: "ack first dirty section", kind: "ack", pick: (dirty) => dirty[0] });

const ENUMERATED: Step[] = [
  bodyEdit("app/shop/cart.rb", "total"), // cited body → "Cart"[0] dirty (method + class + file targets)
  lineShift("app/shop/cart.rb"), // pure shift: the dirty set stays the same
  lineShift("app/shop/tax.rb"), // pure shift of a clean target: nothing turns dirty
  editSection("docs/shop.md", "Tax"), // neighbouring section edit: "Cart"[0] stays dirty
  ackFirstDirty(), // acknowledgement clears one section
  bodyEdit("app/shop/tax.rb", "rate"), // two docs' sections turn dirty
  editSection("docs/notes.md", "Usage"), // editing the cited section clears it implicitly
  editSection("docs/notes.md", "Overview"), // neighbour edit in a doc with a clean cited section
  bodyEdit("app/shop/cart.rb", "tax"), // "Cart"[1] (same heading, ordinal 1) dirty
  editSection("docs/shop.md", "Cart", 1), // ordinal 1 edited: only it is cleared
  ackFirstDirty(),
  ackFirstDirty(),
  renameMethod("app/shop/cart.rb", "total", "sum"), // cited symbol renamed away
  bodyEdit("app/shop/cart.rb", "sum"),
  removeMethod("app/shop/cart.rb", "tax"), // cited symbol removed
  removeFile("app/shop/tax.rb"), // cited file removed
  editSection("docs/shop.md", "Cart"),
  ackFirstDirty(),
];

function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const HEADINGS: Record<string, string[]> = {
  "docs/shop.md": ["Cart", "Tax"],
  "docs/notes.md": ["Overview", "Usage", "Files"],
};

function randomStep(next: () => number, state: DriftState): Step {
  const pick = <T>(xs: readonly T[]): T | undefined => xs[Math.floor(next() * xs.length)];
  const files = [...state.code.keys()];
  const file = pick(files);
  const method = file === undefined ? undefined : pick(state.code.get(file)?.methods ?? [])?.name;
  const roll = next();
  if (roll < 0.25 && file && method) return bodyEdit(file, method);
  if (roll < 0.4 && file) return lineShift(file);
  if (roll < 0.6) {
    const doc = pick(Object.keys(HEADINGS)) ?? "docs/shop.md";
    return editSection(doc, pick(HEADINGS[doc] ?? []) ?? "Cart", next() < 0.2 ? 1 : 0);
  }
  if (roll < 0.78) return { name: "ack a random dirty section", kind: "ack", pick: (dirty) => pick(dirty) };
  if (roll < 0.86 && file && method) return renameMethod(file, method, `${method}x`);
  if (roll < 0.94 && file && method) return removeMethod(file, method);
  if (roll < 0.97 && file) return removeFile(file);
  // Bring a removed piece back, so targets also reappear.
  return {
    name: "restore the initial code",
    kind: "mutate",
    apply: (s) => {
      s.code = initialState().code;
    },
  };
}

describe("DocReferenceBuilder — doc sections stamp cited target bodies (bd tea-rags-mcp-ltqx3)", () => {
  let dir: string;
  let incremental: DuckDbGraphClient;
  let scratch: DuckDbGraphClient;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "cg-doc-drift-"));
    incremental = new DuckDbGraphClient({ path: join(dir, "inc.duckdb") });
    scratch = new DuckDbGraphClient({ path: join(dir, "scratch.duckdb") });
    for (const db of [incremental, scratch]) {
      await db.init();
      await runMigrations(db, DATABASE_MIGRATIONS);
    }
  });

  afterEach(async () => {
    await incremental.close();
    await scratch.close();
    rmSync(dir, { recursive: true, force: true });
  });

  /** One completion of `db` over the state, through a symbol table the state renders. */
  async function complete(db: DuckDbGraphClient, state: DriftState) {
    const { texts, symbols, hashes } = snapshotOf(state);
    const graphDb = new Proxy(db, {
      get(target, property, receiver) {
        if (property === "listAllSymbols") return async () => symbols;
        const value: unknown = Reflect.get(target, property, receiver);
        return typeof value === "function" ? (value as (...a: unknown[]) => unknown).bind(target) : value;
      },
    }) as unknown as CodegraphCollectionCompletionContext["graphDb"];
    const builder = new DocReferenceBuilder({
      splitter: new HeadingSplitter(),
      readProjectFile: (_root, relPath) => texts.get(relPath),
    });
    return builder.onCollectionComplete({
      projectRoot: "/repo",
      graphDb,
      fileContentHashes: hashes,
      runCoversCorpus: true,
    });
  }

  /** The from-scratch completion: foreign revision + empty target-hash table, stamps kept. */
  async function completeFromScratch(state: DriftState) {
    await scratch.writeDocReferenceMeta({ revision: -1, symbolFingerprint: "", builtAt: "1970-01-01T00:00:00Z" });
    const keys = (await scratch.listDocTargetHashes()).map((row) => row.targetKey);
    await scratch.replaceDocTargetHashes([], keys);
    return complete(scratch, state);
  }

  const ALL = { excludeGlobs: [], limit: 10_000, offset: 0 };
  async function dirtyOf(db: DuckDbGraphClient): Promise<string[]> {
    const page = await db.listDirtyDocSections(ALL);
    return page.rows.flatMap((row) =>
      row.changedTargets.map(
        (t) =>
          `${row.docRelPath} ${JSON.stringify(row.headingPath)}[${row.sectionOrdinal}] ${t.targetKey.replaceAll("\u0000", "|")} ${t.stampedHash.slice(0, 8)}→${t.currentHash.slice(0, 8)}`,
      ),
    );
  }
  async function dirtyLocators(db: DuckDbGraphClient): Promise<DocSectionLocator[]> {
    const page = await db.listDirtyDocSections(ALL);
    return page.rows.map(({ docRelPath, headingPath, sectionOrdinal }) => ({
      docRelPath,
      headingPath,
      sectionOrdinal,
    }));
  }

  /** Replay steps drawn by `nextStep` (against the evolving state) on both stores, comparing after each. */
  async function replay(
    nextStep: (state: DriftState, index: number) => Step | undefined,
    state = initialState(),
  ): Promise<string[][]> {
    await complete(incremental, state);
    await completeFromScratch(state);
    const history: string[][] = [];
    const names: string[] = [];
    for (let step = nextStep(state, 0); step !== undefined; step = nextStep(state, history.length)) {
      names.push(step.name);
      if (step.kind === "ack") {
        const locator = step.pick(await dirtyLocators(incremental));
        if (locator) {
          await incremental.acknowledgeDocSections([locator]);
          await scratch.acknowledgeDocSections([locator]);
        }
      } else {
        step.apply(state);
        await complete(incremental, state);
        await completeFromScratch(state);
      }
      const dirty = await dirtyOf(incremental);
      expect(dirty, `after: ${names.join(" → ")}`).toEqual(await dirtyOf(scratch));
      history.push(dirty);
    }
    return history;
  }
  const listed =
    (steps: readonly Step[]) =>
    (_state: DriftState, index: number): Step | undefined =>
      steps[index];

  it("the first completion stamps every cited symbol and code file, all clean", async () => {
    await complete(incremental, initialState());
    const stamps = await incremental.storedDocSectionStamps();
    const keys = new Set(stamps.map((s) => s.targetKey.replaceAll("\u0000", "|")));
    expect(keys).toEqual(
      new Set([
        "symbol|app/shop/cart.rb|Shop::Cart#total",
        "symbol|app/shop/cart.rb|Shop::Cart#tax",
        "symbol|app/shop/cart.rb|Shop::Cart",
        "symbol|app/shop/tax.rb|Shop::Tax#rate",
        "file|app/shop/cart.rb",
        "file|app/shop/tax.rb",
        "directory|app/shop",
      ]),
    );
    expect(new Set(stamps.filter((s) => s.headingPath.at(-1) === "Cart").map((s) => s.sectionOrdinal))).toEqual(
      new Set([0, 1]),
    );
    expect(await dirtyOf(incremental)).toEqual([]);
  });

  it("a body edit dirties the citing section; a pure line shift dirties only the file link", async () => {
    const history = await replay(listed([lineShift("app/shop/cart.rb"), bodyEdit("app/shop/cart.rb", "total")]));
    // A file target hashes content, so the shift dirties the section linking the file — and no symbol.
    expect(history[0]?.map((line) => line.split(" ").slice(0, 3).join(" "))).toEqual([
      'docs/notes.md ["Files"][0] file|app/shop/cart.rb',
    ]);
    const symbolLines = history[1]?.filter((line) => line.includes(" symbol|")) ?? [];
    expect(symbolLines.map((line) => line.split(" ").slice(0, 3).join(" "))).toEqual([
      'docs/notes.md ["Usage"][0] symbol|app/shop/cart.rb|Shop::Cart',
      'docs/shop.md ["Cart"][0] symbol|app/shop/cart.rb|Shop::Cart#total',
    ]);
  });

  it("a completion with no code change writes no target hash", async () => {
    const state = initialState();
    await complete(incremental, state);
    const before = await incremental.listDocTargetHashes();
    const edit = editSection("docs/notes.md", "Overview");
    if (edit.kind === "mutate") edit.apply(state);
    await complete(incremental, state);
    expect(await incremental.listDocTargetHashes()).toEqual(before);
  });

  it("DIFFERENTIAL: the enumerated sequence keeps incremental and from-scratch dirty sets equal", async () => {
    const history = await replay(listed(ENUMERATED));
    // Not vacuous: the sequence passes through dirty and clean states.
    expect(history.some((dirty) => dirty.length > 0)).toBe(true);
    // The acknowledgement (step 4) cleared a section; editing "Usage" (step 6) cleared it implicitly.
    expect(history[4]?.length).toBeLessThan(history[3]?.length ?? 0);
    expect(history[5]?.some((line) => line.startsWith('docs/notes.md ["Usage"]'))).toBe(true);
    expect(history[6]?.some((line) => line.startsWith('docs/notes.md ["Usage"]'))).toBe(false);
    // The pure line shift dirtied no symbol target.
    const symbolsOf = (dirty: string[] | undefined) => dirty?.filter((line) => line.includes(" symbol|"));
    expect(symbolsOf(history[1])).toEqual(symbolsOf(history[0]));
  });

  it.each([1, 2, 3, 4, 5, 6, 7, 8])(
    "DIFFERENTIAL: a random sequence (seed %i) keeps incremental and from-scratch dirty sets equal",
    async (seed) => {
      const next = prng(seed);
      await replay((state, index) => (index < 25 ? randomStep(next, state) : undefined));
    },
  );
});

describe("DocReferenceBuilder — a section citing a directory (bd tea-rags-mcp-bwilt)", () => {
  let dir: string;
  let db: DuckDbGraphClient;
  const DOC = "docs/pkg.md";
  const DOC_TEXT = "## Pkg\nThe package lives in [pkg](../pkg/).\n";

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "cg-doc-dir-drift-"));
    db = new DuckDbGraphClient({ path: join(dir, "dir.duckdb") });
    await db.init();
    await runMigrations(db, DATABASE_MIGRATIONS);
  });

  afterEach(async () => {
    await db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  /** One complete completion over `codeFiles` plus the unchanged doc. */
  async function complete(codeFiles: readonly string[]) {
    const texts = new Map<string, string>([[DOC, DOC_TEXT], ...codeFiles.map((p) => [p, `// ${p}\n`] as const)]);
    const graphDb = new Proxy(db, {
      get(target, property, receiver) {
        if (property === "listAllSymbols") return async (): Promise<SymbolDefinition[]> => [];
        const value: unknown = Reflect.get(target, property, receiver);
        return typeof value === "function" ? (value as (...a: unknown[]) => unknown).bind(target) : value;
      },
    }) as unknown as CodegraphCollectionCompletionContext["graphDb"];
    const builder = new DocReferenceBuilder({
      splitter: new HeadingSplitter(),
      readProjectFile: (_root, relPath) => texts.get(relPath),
    });
    return builder.onCollectionComplete({
      projectRoot: "/repo",
      graphDb,
      fileContentHashes: new Map([...texts].map(([relPath, text]) => [relPath, fileContentHash(text)])),
      runCoversCorpus: true,
    });
  }
  async function dirtyKeys(): Promise<string[]> {
    const page = await db.listDirtyDocSections({ excludeGlobs: [], limit: 100, offset: 0 });
    return page.rows.flatMap((row) => row.changedTargets.map((t) => t.targetKey.replaceAll("\u0000", "|")));
  }
  const BASE = ["pkg/a.ts", "pkg/sub/old.ts"];

  it("no doc changed and pkg/new.ts added: the section citing pkg/ turns dirty", async () => {
    await complete(BASE);
    expect(await dirtyKeys()).toEqual([]);
    await complete([...BASE, "pkg/new.ts"]);
    expect(await dirtyKeys()).toEqual(["directory|pkg"]);
  });

  it("no doc changed and pkg/sub/deep.ts added: the section citing pkg/ stays clean", async () => {
    await complete(BASE);
    await complete([...BASE, "pkg/sub/deep.ts"]);
    expect(await dirtyKeys()).toEqual([]);
  });
});
