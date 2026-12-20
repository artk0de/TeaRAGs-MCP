/**
 * `DocReferenceBuilder` — a symbol / path delta re-extracts only the docs whose
 * resolution keys it moves (bd tea-rags-mcp-2ni6t).
 *
 * Invariants under test:
 *   - every doc write carries the resolution keys its extraction read, each
 *     with the digest of the answer it saw;
 *   - a moved fingerprint re-extracts exactly the docs one of whose keys now
 *     answers differently, plus the docs whose own content moved;
 *   - DIFFERENTIAL: after ANY sequence of symbol / file / doc mutations the
 *     stored rows (edges, broken references, keys) equal what a fresh full
 *     rebuild produces from the same state.
 */

import { describe, expect, it } from "vitest";

import type { CodegraphCollectionCompletionContext } from "../../../../../../src/core/contracts/types/codegraph-collection-completion.js";
import type {
  DocReferenceFileRow,
  DocReferenceFileWrite,
  DocReferenceMeta,
  DocResolutionKeyRow,
} from "../../../../../../src/core/contracts/types/codegraph-storage.js";
import type { SymbolDefinition } from "../../../../../../src/core/contracts/types/codegraph.js";
import type {
  DocSection,
  DocSectionSplitter,
} from "../../../../../../src/core/contracts/types/doc-section-splitter.js";
import { DocReferenceBuilder } from "../../../../../../src/core/domains/trajectory/codegraph/doc-references/index.js";

/** The doc-reference slice of the graph DB, in memory, key rows included. */
class InMemoryDocGraph {
  files = new Map<string, DocReferenceFileWrite>();
  targetHashes = new Map<string, string>();
  meta: DocReferenceMeta | undefined;
  symbols: SymbolDefinition[] = [];

  asGraphDb(): CodegraphCollectionCompletionContext["graphDb"] {
    return {
      replaceDocReferenceFiles: async (writes: readonly DocReferenceFileWrite[]) => {
        for (const w of writes) this.files.set(w.file.relPath, structuredClone(w));
      },
      deleteDocReferenceFiles: async (relPaths: readonly string[]) => {
        for (const p of relPaths) this.files.delete(p);
      },
      storedDocReferenceFiles: async (): Promise<DocReferenceFileRow[]> => [...this.files.values()].map((w) => w.file),
      storedDocResolutionKeys: async (): Promise<DocResolutionKeyRow[]> =>
        [...this.files.values()].flatMap((w) =>
          (w.resolutionKeys ?? []).map((k) => ({ docRelPath: w.file.relPath, ...k })),
        ),
      readDocReferenceMeta: async () => this.meta,
      writeDocReferenceMeta: async (meta: DocReferenceMeta) => {
        this.meta = meta;
      },
      listAllSymbols: async () => this.symbols,
      // bd tea-rags-mcp-ltqx3: stamps ride on each doc's write; target hashes are a table of their own.
      storedDocSectionStamps: async (docRelPaths?: readonly string[]) =>
        [...this.files.values()]
          .filter((w) => docRelPaths === undefined || docRelPaths.includes(w.file.relPath))
          .flatMap((w) => w.sectionStamps ?? []),
      listDocTargetHashes: async () =>
        [...this.targetHashes].map(([targetKey, targetHash]) => ({ targetKey, targetHash })),
      replaceDocTargetHashes: async (
        rows: readonly { targetKey: string; targetHash: string }[],
        removedKeys: readonly string[],
      ) => {
        for (const key of removedKeys) this.targetHashes.delete(key);
        for (const row of rows) this.targetHashes.set(row.targetKey, row.targetHash);
      },
      // bd tea-rags-mcp-bwilt.2: the snapshot table and the uncited-target GC, out of this suite's scope.
      listDocTargetSnapshotHashes: async () => [],
      writeDocTargetSnapshots: async () => {},
      deleteUncitedDocTargets: async () => ({ targetHashes: 0, snapshots: 0 }),
    } as unknown as CodegraphCollectionCompletionContext["graphDb"];
  }

  /** Every stored row, order-normalised, for an equality check against another graph. */
  snapshot(): Record<string, { hash: string; edges: string[]; broken: string[]; keys: string[] }> {
    const out: Record<string, { hash: string; edges: string[]; broken: string[]; keys: string[] }> = {};
    for (const [relPath, w] of [...this.files.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      out[relPath] = {
        hash: w.file.contentHash,
        edges: w.edges.map((e) => JSON.stringify(e)).sort(),
        broken: w.broken.map((b) => JSON.stringify(b)).sort(),
        keys: (w.resolutionKeys ?? []).map((k) => `${k.resolutionKey}=${k.answerDigest}`).sort(),
      };
    }
    return out;
  }
}

/** `## ` headings → sections, like the production splitter's heading cut. */
class HeadingSplitter implements DocSectionSplitter {
  calls: string[] = [];
  split = async (relPath: string, content: string): Promise<DocSection[]> => {
    this.calls.push(relPath);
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

const sym = (symbolId: string, relPath: string, extra: Partial<SymbolDefinition> = {}): SymbolDefinition => {
  const shortName = symbolId.split(/::|\.|#/u).pop() ?? symbolId;
  return { symbolId, fqName: symbolId, shortName, relPath, scope: [], startLine: 1, ...extra };
};

/** Mutable project state the two builders read. */
interface ProjectState {
  symbols: SymbolDefinition[];
  /** Every indexed file → content hash; doc text lives in `docs`. */
  hashes: Map<string, string>;
  docs: Map<string, string>;
}

const BASE_DOCS: Record<string, string> = {
  "docs/guide.md": [
    "# Guide",
    "Calls `Billing::Charge#perform` and `perform` and `Charge.perform`.",
    "## Links",
    "See [x](../src/core/x.ts), [gone](../src/missing.ts) and `contracts/types/x.ts`.",
    "Route [model](./data-model) and dir [ingest](../src/core/domains/ingest/).",
  ].join("\n"),
  "docs/other.md": [
    "# Other",
    "Nothing but `Jobs::Sync#missing` and `Refund` and `refund_all`.",
    "## Files",
    "Read SKILL.md and [abbr](types/y.ts) and [dir](domains/ingest/).",
  ].join("\n"),
  "app/billing/docs/notes.md": [
    "# Notes",
    "Local `perform` and `Gateway` and [charge](../charge.rb).",
    "## More",
    "`Billing::Gateway.connect` then `Audit::Log`.",
  ].join("\n"),
  "docs/plain.md": "# Plain\nJust prose with no code at all.",
  // Embedded in `lib/shop`: whether code lies there decides the bare `Settle` edge.
  "lib/shop/docs/notes.md": "# Shop\nA bare `Settle` here.",
};

function initialState(): ProjectState {
  const docs = new Map(Object.entries(BASE_DOCS));
  const hashes = new Map<string, string>([
    ["src/core/x.ts", "x1"],
    ["src/core/contracts/types/x.ts", "t1"],
    ["src/core/domains/ingest/run.ts", "r1"],
    ["app/billing/charge.rb", "c1"],
    ["app/jobs/sync.rb", "s1"],
    ["plugins/a/SKILL.md", "k1"],
  ]);
  for (const relPath of docs.keys()) hashes.set(relPath, `${relPath}@0`);
  return {
    docs,
    hashes,
    symbols: [
      sym("Billing::Charge#perform", "app/billing/charge.rb"),
      sym("Billing::Charge", "app/billing/charge.rb"),
      sym("Jobs::Sync", "app/jobs/sync.rb"),
      sym("Jobs::Sync#run", "app/jobs/sync.rb"),
      sym("runIngest", "src/core/domains/ingest/run.ts"),
      sym("Settle", "app/other/settle.rb"),
    ],
  };
}

function builderFor(state: ProjectState, splitter = new HeadingSplitter()) {
  const builder = new DocReferenceBuilder({
    splitter,
    readProjectFile: (_root, relPath) => state.docs.get(relPath),
    now: () => Date.parse("2026-12-19T00:00:00Z"),
  });
  return { builder, splitter };
}

async function complete(builder: DocReferenceBuilder, graph: InMemoryDocGraph, state: ProjectState) {
  graph.symbols = state.symbols.map((s) => ({ ...s }));
  return builder.onCollectionComplete({
    projectRoot: "/repo",
    graphDb: graph.asGraphDb(),
    fileContentHashes: new Map(state.hashes),
    runCoversCorpus: true,
  });
}

/** One named mutation of the project state. */
type Mutation = [name: string, apply: (state: ProjectState) => void];

let editCounter = 0;
const editDoc = (relPath: string, text: string): Mutation => [
  `edit ${relPath}`,
  (s) => {
    s.docs.set(relPath, text);
    s.hashes.set(relPath, `${relPath}@${++editCounter}`);
  },
];
const addSymbol = (symbolId: string, relPath: string, extra: Partial<SymbolDefinition> = {}): Mutation => [
  `add symbol ${symbolId} @ ${relPath}`,
  (s) => {
    s.symbols.push(sym(symbolId, relPath, extra));
    if (!s.hashes.has(relPath)) s.hashes.set(relPath, `${relPath}@code`);
  },
];
const removeSymbol = (symbolId: string): Mutation => [
  `remove symbol ${symbolId}`,
  (s) => {
    s.symbols = s.symbols.filter((x) => x.symbolId !== symbolId);
  },
];
const addFile = (relPath: string): Mutation => [`add file ${relPath}`, (s) => void s.hashes.set(relPath, "f")];
const removeFile = (relPath: string): Mutation => [
  `remove file ${relPath}`,
  (s) => {
    s.hashes.delete(relPath);
    s.symbols = s.symbols.filter((x) => x.relPath !== relPath);
  },
];
const renameFile = (from: string, to: string): Mutation => [
  `rename ${from} → ${to}`,
  (s) => {
    const hash = s.hashes.get(from);
    s.hashes.delete(from);
    if (hash !== undefined) s.hashes.set(to, hash);
    s.symbols = s.symbols.map((x) => (x.relPath === from ? { ...x, relPath: to } : x));
  },
];
const flipSchemaColumn = (symbolId: string): Mutation => [
  `schema-column flip ${symbolId}`,
  (s) => {
    s.symbols = s.symbols.map((x) =>
      x.symbolId === symbolId ? { ...x, isSchemaColumn: x.isSchemaColumn !== true } : x,
    );
  },
];

/** The enumerated delta cases the bead names, in one sequence. */
const ENUMERATED: Mutation[] = [
  addSymbol("Billing::Refund", "app/billing/refund.rb"), // new short name a doc mentions
  addSymbol("Jobs::Sync#perform", "app/jobs/sync.rb"), // same short name → `perform` turns ambiguous
  removeSymbol("Billing::Charge#perform"), // the only full definition gone → qualified edge broken
  addSymbol("Jobs::Sync#missing", "app/jobs/sync.rb"), // broken qualified mention resolves
  addFile("src/missing.ts"), // broken link resolves
  addFile("lib/contracts/types/x.ts"), // suffix match turns ambiguous
  renameFile("src/core/x.ts", "src/core/x2.ts"), // exact link target renamed away
  flipSchemaColumn("Jobs::Sync#run"), // schema-column flip
  flipSchemaColumn("Jobs::Sync#run"),
  addSymbol("Audit::Log", "lib/audit/log.rb"), // qualified container appears
  addSymbol("Billing::Gateway", "app/billing/gateway.rb"), // container of a member mention appears
  addSymbol("Billing::Gateway.connect", "app/billing/gateway.rb"),
  addFile("docs/data-model.md"), // docs-site route resolves
  addFile("other/SKILL.md"), // file-name mention turns ambiguous
  removeFile("plugins/a/SKILL.md"),
  addFile("src/core/types/y.ts"), // abbreviated suffix resolves
  removeFile("app/billing/charge.rb"), // locality root loses its code
  addSymbol("Charge", "app/billing/charge.rb"),
  addFile("src/core/domains/x/domains/ingest/z.ts"), // abbreviated dir turns ambiguous
  addSymbol("Shop::Cart", "lib/shop/cart.rb"), // code appears under a doc's locality root
  removeSymbol("Shop::Cart"), // …and leaves it
  editDoc("docs/plain.md", "# Plain\nNow names `Refund` and [g](../src/core/x2.ts)."),
  addSymbol("refund_all", "app/billing/refund.rb"),
  removeSymbol("Billing::Refund"),
  editDoc("docs/new.md", "# New\n`Jobs::Sync#perform` and [x](../src/core/x2.ts)."),
  addSymbol("unrelatedHelper", "src/core/helpers.ts"), // touches no doc's key
];

/** Docs-site routes, ancestor-relative paths and example paths, against file adds and removals. */
const ROUTE_DELTAS: Mutation[] = [
  editDoc(
    "website/docs/usage/y.md",
    [
      "# Y",
      "[m](/agent-integration/mental-model), [c](../config/foo), [home](/) and `skills/ddg/SKILL.md`.",
      "## Examples",
      "Put it in `CODEX_HOME/plugins/cache/`; [r](/agent-integration/gone).",
    ].join("\n"),
  ),
  addFile("website/docs/agent-integration/search.md"), // the route's directory exists → its misses are broken
  addFile("website/docs/agent-integration/mental-model.md"), // absolute route resolves through an ancestor
  addFile("website/docs/config/foo.mdx"), // relative route resolves as .mdx
  addFile("website/docs/index.md"), // site root resolves to the nearest index page
  addFile("website/skills/ddg/SKILL.md"), // ancestor-relative path resolves
  addFile("CODEX_HOME/run.sh"), // an example path's first directory appears → it turns broken
  removeFile("CODEX_HOME/run.sh"), // …and turns back into an example
  renameFile("website/docs/index.md", "website/docs/index.mdx"),
  addFile("website/docs/usage/agent-integration/mental-model.md"), // a nearer ancestor wins
  removeFile("website/docs/agent-integration/mental-model.md"),
  removeFile("website/docs/usage/agent-integration/mental-model.md"), // edge → broken
];

async function expectIncrementalEqualsFull(steps: readonly Mutation[]): Promise<void> {
  const state = initialState();
  const graph = new InMemoryDocGraph();
  const { builder } = builderFor(state);
  await complete(builder, graph, state);
  for (const [name, apply] of steps) {
    apply(state);
    // A doc text added by a mutation joins the hash map.
    for (const relPath of state.docs.keys()) {
      if (!state.hashes.has(relPath)) state.hashes.set(relPath, `${relPath}@new`);
    }
    await complete(builder, graph, state);
    const fresh = new InMemoryDocGraph();
    await complete(builderFor(state).builder, fresh, state);
    expect(graph.snapshot(), `after: ${name}`).toEqual(fresh.snapshot());
  }
}

/** Deterministic PRNG (mulberry32), so a failing seed reproduces. */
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

const NAMES = ["perform", "Refund", "refund_all", "Gateway", "missing", "Log", "run", "connect", "Charge", "Sync"];
const OWNERS = ["Billing::Charge", "Jobs::Sync", "Billing::Gateway", "Audit", "Billing", "Jobs"];
const PATHS = [
  "app/billing/charge.rb",
  "app/billing/gateway.rb",
  "app/jobs/sync.rb",
  "lib/audit/log.rb",
  "src/core/x.ts",
  "src/missing.ts",
  "src/core/types/y.ts",
  "lib/contracts/types/x.ts",
  "docs/data-model.md",
  "other/SKILL.md",
  "plugins/a/SKILL.md",
  "src/core/domains/ingest/run.ts",
];

function randomMutation(next: () => number, state: ProjectState): Mutation {
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(next() * xs.length)];
  const roll = next();
  if (roll < 0.3) {
    const name = pick(NAMES);
    const owner = pick(OWNERS);
    const sep = pick(["#", ".", "::"]);
    return addSymbol(next() < 0.3 ? name : `${owner}${sep}${name}`, pick(PATHS));
  }
  if (roll < 0.5 && state.symbols.length > 0) return removeSymbol(pick(state.symbols).symbolId);
  if (roll < 0.6) return addFile(pick(PATHS));
  if (roll < 0.7) return removeFile(pick(PATHS));
  if (roll < 0.78) return renameFile(pick(PATHS), pick(PATHS));
  if (roll < 0.86 && state.symbols.length > 0) return flipSchemaColumn(pick(state.symbols).symbolId);
  const doc = pick([...state.docs.keys()]);
  const mention = pick(NAMES);
  const target = pick(PATHS);
  return editDoc(doc, `${state.docs.get(doc) ?? ""}\n## Edit\n\`${pick(OWNERS)}#${mention}\` [t](${target})`);
}

describe("DocReferenceBuilder — symbol delta re-extracts only touched docs (bd tea-rags-mcp-2ni6t)", () => {
  it("stores, per doc, the resolution keys its extraction read with the answer digests", async () => {
    const state = initialState();
    const graph = new InMemoryDocGraph();
    await complete(builderFor(state).builder, graph, state);

    const guideKeys = (graph.files.get("docs/guide.md")?.resolutionKeys ?? []).map((k) => k.resolutionKey);
    expect(guideKeys).toEqual(expect.arrayContaining(["short\u0000perform", "file\u0000src/core/x.ts"]));
    for (const k of graph.files.get("docs/guide.md")?.resolutionKeys ?? []) expect(k.answerDigest).not.toBe("");
    expect(graph.files.get("docs/plain.md")?.resolutionKeys).toEqual([]);
  });

  it("an added symbol with a short name one doc mentions re-extracts that doc alone", async () => {
    const state = initialState();
    const graph = new InMemoryDocGraph();
    const { builder, splitter } = builderFor(state);
    await complete(builder, graph, state);
    splitter.calls = [];

    addSymbol("Billing::Refund", "app/billing/refund.rb")[1](state);
    const outcome = await complete(builder, graph, state);

    expect(splitter.calls).toEqual(["docs/other.md"]);
    expect(outcome).toMatchObject({ status: "built", fullRebuild: false, docsRebuilt: 1 });
  });

  it("a symbol no doc can resolve to re-extracts nothing and still records the new fingerprint", async () => {
    const state = initialState();
    const graph = new InMemoryDocGraph();
    const { builder, splitter } = builderFor(state);
    await complete(builder, graph, state);
    const before = graph.meta?.symbolFingerprint;
    splitter.calls = [];

    addSymbol("unrelatedHelper", "src/core/helpers.ts")[1](state);
    const outcome = await complete(builder, graph, state);

    expect(splitter.calls).toEqual([]);
    expect(outcome).toMatchObject({ status: "built", fullRebuild: false, docsRebuilt: 0 });
    expect(graph.meta?.symbolFingerprint).not.toBe(before);
    // The next run with nothing moved is fresh again.
    expect((await complete(builder, graph, state)).status).toBe("fresh");
  });

  it("DIFFERENTIAL: every enumerated delta leaves the rows a full rebuild would write", async () => {
    await expectIncrementalEqualsFull(ENUMERATED);
  });

  it("DIFFERENTIAL: site routes, ancestor paths and example paths follow file adds and removals", async () => {
    await expectIncrementalEqualsFull(ROUTE_DELTAS);
  });

  it("a route target added later flips the doc's broken link into an edge incrementally", async () => {
    const state = initialState();
    const graph = new InMemoryDocGraph();
    const { builder } = builderFor(state);
    for (const [, apply] of ROUTE_DELTAS.slice(0, 2)) apply(state);
    await complete(builder, graph, state);
    const routeDoc = (): DocReferenceFileWrite | undefined => graph.files.get("website/docs/usage/y.md");
    expect(routeDoc()?.broken.map((b) => b.mention)).toContain("/agent-integration/mental-model");
    // An example path of another project is never broken.
    expect(routeDoc()?.broken.map((b) => b.mention)).not.toContain("CODEX_HOME/plugins/cache/");
    addFile("website/docs/agent-integration/mental-model.md")[1](state);
    const outcome = await complete(builder, graph, state);
    expect(outcome).toMatchObject({ status: "built", fullRebuild: false });
    expect(routeDoc()?.broken.map((b) => b.mention)).not.toContain("/agent-integration/mental-model");
    expect(routeDoc()?.edges.map((e) => e.targetRelPath)).toContain("website/docs/agent-integration/mental-model.md");
  });

  it.each([1, 2, 3, 4, 5, 6, 7, 8])(
    "DIFFERENTIAL: a random mutation sequence (seed %i) leaves the rows a full rebuild would write",
    async (seed) => {
      const next = prng(seed);
      const probe = initialState();
      const steps: Mutation[] = [];
      for (let i = 0; i < 40; i++) {
        const mutation = randomMutation(next, probe);
        mutation[1](probe);
        steps.push(mutation);
      }
      // Replay the same mutations on a fresh state (randomMutation read the probe's evolving state).
      await expectIncrementalEqualsFull(steps);
    },
  );
});
