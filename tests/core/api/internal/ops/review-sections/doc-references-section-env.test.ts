/**
 * Env variables in the `docReferences` review section (bd tea-rags-mcp-rgogz):
 * the names the diff starts reading that no live doc or env sample mentions in
 * the working tree, and the env names an edited doc cites that nothing defines.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { DiffScopeRead } from "../../../../../../src/core/api/internal/ops/diff-scope-reader.js";
import { docReferencesSectionProvider } from "../../../../../../src/core/api/internal/ops/review-sections/doc-references-section.js";
import {
  readReviewChangeEdges,
  type ReviewChangeEdges,
  type ReviewGraphDb,
  type ReviewSectionContext,
} from "../../../../../../src/core/api/internal/ops/review-sections/index.js";
import type { DocReferencesSectionResult } from "../../../../../../src/core/api/public/dto/review.js";
import type { EnvVariableReadFact } from "../../../../../../src/core/contracts/types/codegraph-extraction.js";
import type {
  DocBrokenReferenceRow,
  DocReferenceEdgeRow,
  StoredEnvVariableRead,
} from "../../../../../../src/core/contracts/types/codegraph-storage.js";
import type { TrackedEnvNames } from "../../../../../../src/core/contracts/types/tracked-env-names.js";
import {
  collectSymbols,
  DefaultSymbolIdComposer,
  LanguageFactory,
} from "../../../../../../src/core/domains/language/index.js";
import { DOC_REFERENCE_REVISION } from "../../../../../../src/core/domains/trajectory/codegraph/doc-references/index.js";

const CONFIG = "src/config.ts";
const GUIDE = "docs/guide.md";
const read = (name: string, line = 1): EnvVariableReadFact => ({
  name,
  isAlias: false,
  line,
  expression: `process.env.${name}`,
});
const storedRead = (relPath: string, name: string): StoredEnvVariableRead => ({ ...read(name), relPath });

interface EnvCase {
  /** The changed files' reads at the tree and at the merge-base. */
  tree?: Record<string, EnvVariableReadFact[]>;
  base?: Record<string, EnvVariableReadFact[]>;
  stored?: StoredEnvVariableRead[];
  /** Every env name a stored doc's extraction looked up, read or not. */
  citedByDoc?: Record<string, string[]>;
  edges?: DocReferenceEdgeRow[];
  broken?: DocBrokenReferenceRow[];
  /** Tree texts of the changed docs. */
  docs?: Record<string, string>;
  /** Changed files outside the reviewed list: in the change, not in `files`. */
  alsoTouched?: string[];
  texts?: Record<string, string>;
  samples?: Record<string, string>;
  accounted?: string[];
  coverage?: { trackedFiles: number; coveredFiles: number };
  revision?: number;
  noPort?: boolean;
}

function contextOf(options: EnvCase): ReviewSectionContext {
  const { tree = {}, base = {}, docs = {}, samples = {}, edges = [] } = options;
  const files = [...Object.keys(tree), ...Object.keys(docs)];
  const texts = { ...options.texts, ...docs, ...samples };
  const page = <Row>(rows: Row[]) => ({ rows, total: rows.length });
  const graphDb = {
    docReferenceSummary: async () => ({ docFiles: 2, edges: 1, broken: 0, brokenDocFiles: 0 }),
    docReferencesToSymbols: async () => page([]),
    docReferencesToFiles: async () => page([]),
    docBrokenReferences: async () => page(options.broken ?? []),
    docReferenceEdgesOf: async ({ docRelPaths }: { docRelPaths: string[] }) =>
      page(edges.filter((row) => docRelPaths.includes(row.docRelPath))),
    docReferencesMentioning: async (names: string[]) => edges.filter((row) => names.includes(row.mention)),
    storedDocReferenceFiles: async () => [],
    listAllSymbols: async () => [],
    listFileContentHashes: async () => [],
    listEnvVariableReads: async () => options.stored ?? [],
    getEnvVariableReadCoverage: async () => options.coverage ?? { trackedFiles: 5, coveredFiles: 5 },
    listEnvSampleNames: async () => [],
    readDocReferenceMeta: async () => ({
      revision: options.revision ?? DOC_REFERENCE_REVISION,
      symbolFingerprint: "f",
      builtAt: "t",
    }),
    storedDocResolutionKeys: async () =>
      Object.entries(options.citedByDoc ?? {}).flatMap(([docRelPath, names]) =>
        names.map((name) => ({ docRelPath, resolutionKey: `env\u0000${name}`, answerDigest: "d" })),
      ),
  } as unknown as ReviewGraphDb;
  const trackedEnvNames: TrackedEnvNames = {
    accountedFor: async (_root, names) => new Set(names.filter((name) => options.accounted?.includes(name))),
    sampleFiles: async () => Object.keys(samples),
  };
  return {
    scope: {
      workTree: "/w",
      base: "HEAD",
      mergeBase: "mb",
      notices: [],
      changedFiles: files.length,
      wholeFiles: 0,
      files,
      touchedFiles: new Set([...files, ...(options.alsoTouched ?? [])]),
      addedRanges: new Map(),
      nonProduction: new Set(),
    } satisfies DiffScopeRead,
    graphDb,
    temporalCochange: undefined,
    temporalCochangeError: undefined,
    lexiconOps: undefined,
    reviewEdgeExtraction: undefined,
    readReviewChangeEdges: async () =>
      ({
        overlay: { deleted: new Set() },
        baseEdges: undefined,
        envVariableReads: { tree: new Map(Object.entries(tree)), base: new Map(Object.entries(base)) },
      }) as unknown as ReviewChangeEdges,
    readTreeFileText: (relPath) => texts[relPath],
    docSectionSplitter: {
      split: async (relPath, content) => [
        { relPath, headingPath: ["Doc"], startLine: 1, endLine: content.split("\n").length, text: content },
      ],
    },
    ...(options.noPort ? {} : { trackedEnvNames }),
    addressing: {},
    collectionName: "c",
    windowMonths: 6,
    diffRequest: {},
  };
}

const review = async (options: EnvCase): Promise<DocReferencesSectionResult> =>
  (await docReferencesSectionProvider.run(contextOf(options))) as DocReferencesSectionResult;
const namesOf = async (options: EnvCase): Promise<string[]> =>
  (await review(options)).undocumentedEnv.map((row) => row.name);

describe("docReferences — env variables the diff adds", () => {
  it("lists an added read no doc mentions, with where it is read", async () => {
    const result = await review({
      tree: { [CONFIG]: [read("POOL_SIZE", 3), read("POOL_TTL", 7), read("POOL_TTL", 9)] },
      base: { [CONFIG]: [read("POOL_SIZE", 3)] },
      stored: [storedRead(CONFIG, "POOL_SIZE")],
      citedByDoc: { [GUIDE]: ["POOL_SIZE"] },
    });
    expect(result.undocumentedEnv).toEqual([
      {
        name: "POOL_TTL",
        familyDocumented: true,
        reads: [
          { relPath: CONFIG, line: 7 },
          { relPath: CONFIG, line: 9 },
        ],
      },
    ]);
    expect(result.counts.undocumentedEnv).toBe(1);
    expect(result.notJudged).toBeUndefined();
  });

  it("a read the change moves, or one another file already had, is not added", async () => {
    expect(
      await namesOf({
        tree: { [CONFIG]: [], "src/pool.ts": [read("POOL_TTL"), read("POOL_SIZE")] },
        base: { [CONFIG]: [read("POOL_TTL")], "src/pool.ts": [] },
        stored: [storedRead(CONFIG, "POOL_TTL"), storedRead("src/other.ts", "POOL_SIZE")],
      }),
    ).toEqual([]);
  });

  it("an index that already holds the edit does not hide the added read", async () => {
    expect(
      await namesOf({
        tree: { [CONFIG]: [read("POOL_TTL")] },
        base: { [CONFIG]: [] },
        stored: [storedRead(CONFIG, "POOL_TTL")],
      }),
    ).toEqual(["POOL_TTL"]);
  });

  it("documenting the name in the same diff clears it: a doc, one outside the reviewed list, an env sample", async () => {
    const added = { tree: { [CONFIG]: [read("POOL_TTL")] }, base: { [CONFIG]: [] } };
    expect(await namesOf({ ...added, docs: { [GUIDE]: "# G\n\nSet `POOL_TTL`.\n" } })).toEqual([]);
    expect(
      await namesOf({
        ...added,
        alsoTouched: ["docs/b.md"],
        texts: { "docs/b.md": "```sh\nexport POOL_TTL=1\n```\n" },
      }),
    ).toEqual([]);
    expect(await namesOf({ ...added, samples: { ".env.example": "# POOL_TTL=5\n" } })).toEqual([]);
  });

  it("an unedited live doc that already named it clears it; its archive copy, and a mention the diff deletes, do not", async () => {
    const added = { tree: { [CONFIG]: [read("POOL_TTL")] }, base: { [CONFIG]: [] } };
    expect(await namesOf({ ...added, citedByDoc: { [GUIDE]: ["POOL_TTL"] } })).toEqual([]);
    expect(await namesOf({ ...added, citedByDoc: { "docs/superpowers/plans/x.md": ["POOL_TTL"] } })).toEqual([
      "POOL_TTL",
    ]);
    expect(
      await namesOf({ ...added, citedByDoc: { [GUIDE]: ["POOL_TTL"] }, docs: { [GUIDE]: "# G\n\nPlain.\n" } }),
    ).toEqual(["POOL_TTL"]);
  });

  it("skips platform names, aliases and test files", async () => {
    expect(
      await namesOf({
        tree: {
          [CONFIG]: [read("HOME"), { ...read("OLD_NAME"), isAlias: true }],
          "tests/config.test.ts": [read("TEST_ONLY")],
        },
        base: { [CONFIG]: [], "tests/config.test.ts": [] },
      }),
    ).toEqual([]);
  });

  it("without a whole inventory answers notJudged for the files adding reads, never 'all documented'", async () => {
    const added = { tree: { [CONFIG]: [read("POOL_TTL")], "src/plain.ts": [] }, base: { [CONFIG]: [] } };
    const unbuilt = await review({ ...added, revision: 1 });
    expect(unbuilt.undocumentedEnv).toEqual([]);
    expect(unbuilt.notJudged).toEqual([{ relPath: CONFIG, reason: "envVariableReadsNotBuilt" }]);
    const partial = await review({ ...added, coverage: { trackedFiles: 5, coveredFiles: 4 } });
    expect(partial.undocumentedEnv).toEqual([]);
    expect(partial.notJudged).toEqual([{ relPath: CONFIG, reason: "envVariableReadsIncomplete" }]);
  });
});

describe("docReferences — env mentions of an edited doc", () => {
  const stored = [storedRead(CONFIG, "POOL_SIZE"), storedRead(CONFIG, "POOL_TTL")];
  const docs = { [GUIDE]: "# G\n\n`POOL_SIZE` and `POOL_SZIE`.\n" };
  const brokenOf = async (options: EnvCase) =>
    (await review(options)).brokenIntroduced.map((row) => [row.kind, row.mention, row.cause]);

  it("reports a family name nothing defines as broken", async () => {
    expect(await brokenOf({ stored, docs })).toEqual([["env", "POOL_SZIE", "docEdited"]]);
  });

  it("does not report one the tree reads, tracked text spells, or an untracked changed file spells", async () => {
    expect(await brokenOf({ stored, docs, tree: { "src/new.ts": [read("POOL_SZIE")] } })).toEqual([]);
    expect(await brokenOf({ stored, docs, accounted: ["POOL_SZIE"] })).toEqual([]);
    expect(
      await brokenOf({ stored, docs, alsoTouched: ["compose.yml"], texts: { "compose.yml": "POOL_SZIE: 1" } }),
    ).toEqual([]);
    expect(await brokenOf({ stored, docs, noPort: true })).toEqual([]);
  });

  it("does not repeat a mention the index already holds as broken", async () => {
    const known: DocBrokenReferenceRow = {
      docRelPath: GUIDE,
      sectionStart: 1,
      sectionEnd: 3,
      headingPath: ["Doc"],
      kind: "env",
      mention: "POOL_SZIE",
    };
    expect(await brokenOf({ stored, docs, broken: [known] })).toEqual([]);
  });

  it("reports a stored env mention whose read the diff removes", async () => {
    const edge: DocReferenceEdgeRow = {
      docRelPath: GUIDE,
      sectionStart: 1,
      sectionEnd: 3,
      headingPath: ["Doc"],
      kind: "env",
      mention: "POOL_TTL",
      targetSymbolId: null,
      targetRelPath: CONFIG,
      resolution: "exact",
    };
    expect(
      await brokenOf({
        stored: [...stored, storedRead("src/b.ts", "POOL_MAX")],
        edges: [edge],
        docs: { [GUIDE]: "# G\n\n`POOL_TTL`, edited.\n" },
        tree: { [CONFIG]: [read("POOL_SIZE")] },
        base: { [CONFIG]: [read("POOL_SIZE"), read("POOL_TTL")] },
      }),
    ).toEqual([["env", "POOL_TTL", "docEdited"]]);
  });

  it("answers the doc notJudged when no env reads were ever stored", async () => {
    const result = await review({ docs, revision: 1 });
    expect(result.brokenIntroduced).toEqual([]);
    expect(result.notJudged).toEqual([{ relPath: GUIDE, reason: "envVariableReadsNotBuilt" }]);
  });
});

describe("readReviewChangeEdges — env variable reads of both sides", () => {
  let workTree: string;
  const git = (...args: string[]): string =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@x", ...args], {
      cwd: workTree,
      encoding: "utf8",
    }).trim();

  beforeEach(() => {
    workTree = mkdtempSync(join(tmpdir(), "review-env-"));
    mkdirSync(join(workTree, "src"));
  });
  afterEach(() => {
    rmSync(workTree, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  it("answers the tree's facts and the merge-base's, a file the diff created reading none before", async () => {
    git("init", "-q");
    writeFileSync(join(workTree, CONFIG), "export const size = process.env.POOL_SIZE;\n");
    git("add", ".");
    git("commit", "-qm", "base");
    const mergeBase = git("rev-parse", "HEAD");
    writeFileSync(join(workTree, CONFIG), "export const ttl = process.env.POOL_TTL;\n");
    writeFileSync(join(workTree, "src/new.ts"), "export const max = process.env.POOL_MAX;\n");
    const files = [CONFIG, "src/new.ts"];

    const { envVariableReads } = await readReviewChangeEdges(
      { workTree, mergeBase, files, touchedFiles: new Set(files) },
      {
        languageFactory: await LanguageFactory.preloaded({}),
        collectSymbols,
        composer: new DefaultSymbolIdComposer(),
      },
    );

    const names = (side: ReadonlyMap<string, readonly EnvVariableReadFact[]> | undefined) =>
      [...(side ?? [])].map(([relPath, facts]) => [relPath, facts.map((fact) => fact.name)]);
    expect(names(envVariableReads?.tree)).toEqual([
      [CONFIG, ["POOL_TTL"]],
      ["src/new.ts", ["POOL_MAX"]],
    ]);
    expect(names(envVariableReads?.base)).toEqual([
      [CONFIG, ["POOL_SIZE"]],
      ["src/new.ts", []],
    ]);
  });
});
