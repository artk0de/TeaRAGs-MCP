/**
 * The historical first stamp of a doc section (bd tea-rags-mcp-ltqx3 follow-up,
 * spec decision 5): a section with no stored stamp is compared against git
 * history, not against the current code, so drift that predates the feature
 * shows. Pure decision, the stamp codec, and how `stampDocSections` applies a
 * first stamp.
 */
import { describe, expect, it } from "vitest";

import type { DocCommit, DocHistory } from "../../../../../../src/core/contracts/types/doc-history.js";
import {
  decodeHistoricalStamp,
  DocHistoricalBaseline,
  encodeDocTargetKey,
  encodeHistoricalStamp,
  historicalFirstStamp,
  stampDocSections,
  type DocSectionTargets,
} from "../../../../../../src/core/domains/trajectory/codegraph/doc-references/index.js";
import { fileContentHash } from "../../../../../../src/core/primitives/ids/index.js";

const commit = (sha: string, time: number): DocCommit => ({ sha, time });
const UNCOMMITTED: DocCommit = { sha: null, time: Number.POSITIVE_INFINITY };
const CURRENT = fileContentHash("current body");

describe("historicalFirstStamp", () => {
  it("stamps a sentinel when the target's newest commit is newer than the section", () => {
    const stamp = historicalFirstStamp(100, commit("a".repeat(40), 200), CURRENT);
    expect(stamp).not.toBe(CURRENT);
    expect(decodeHistoricalStamp(stamp)).toEqual({ targetCommit: "a".repeat(40), targetTime: 200, sectionTime: 100 });
  });

  it("stamps the current hash when the target is older than the section", () => {
    expect(historicalFirstStamp(300, commit("b".repeat(40), 200), CURRENT)).toBe(CURRENT);
  });

  it("stamps the current hash on a tie", () => {
    expect(historicalFirstStamp(200, commit("b".repeat(40), 200), CURRENT)).toBe(CURRENT);
  });

  it("stamps the current hash when the target has no history", () => {
    expect(historicalFirstStamp(100, undefined, CURRENT)).toBe(CURRENT);
  });

  it("an uncommitted target is newer than a committed section; both uncommitted is a tie", () => {
    const stamp = historicalFirstStamp(100, UNCOMMITTED, CURRENT);
    expect(decodeHistoricalStamp(stamp)).toEqual({ targetCommit: null, targetTime: null, sectionTime: 100 });
    expect(historicalFirstStamp(Number.POSITIVE_INFINITY, UNCOMMITTED, CURRENT)).toBe(CURRENT);
  });
});

describe("historical stamp codec", () => {
  it("never equals a real target hash and decodes only its own shape", () => {
    const stamp = encodeHistoricalStamp({ targetCommit: "c".repeat(40), targetTime: 5, sectionTime: 4 });
    expect(stamp).not.toMatch(/^[0-9a-f]+$/u);
    expect(decodeHistoricalStamp(CURRENT)).toBeNull();
    expect(decodeHistoricalStamp("historical:garbage")).toBeNull();
  });
});

const section = (text: string, targetKeys: string[]): DocSectionTargets => ({
  headingPath: ["Guide"],
  sectionOrdinal: 0,
  sectionTextHash: fileContentHash(text),
  targetKeys,
});

describe("stampDocSections — first stamp", () => {
  const SENTINEL = encodeHistoricalStamp({ targetCommit: "d".repeat(40), targetTime: 9, sectionTime: 1 });

  it("a section with no stored row takes its first stamp from the baseline", () => {
    const stamps = stampDocSections(
      "doc.md",
      [section("v1", ["t"])],
      [],
      () => CURRENT,
      () => SENTINEL,
    );
    expect(stamps.map((s) => s.stampedHash)).toEqual([SENTINEL]);
  });

  it("an unchanged-text section keeps its sentinel stamp (still dirty) until an edit or an ack", () => {
    const first = stampDocSections(
      "doc.md",
      [section("v1", ["t"])],
      [],
      () => CURRENT,
      () => SENTINEL,
    );
    const again = stampDocSections(
      "doc.md",
      [section("v1", ["t"])],
      first,
      () => CURRENT,
      () => CURRENT,
    );
    expect(again.map((s) => s.stampedHash)).toEqual([SENTINEL]);
  });

  it("an edited section is stamped with the current hash, never through the baseline", () => {
    const first = stampDocSections(
      "doc.md",
      [section("v1", ["t"])],
      [],
      () => CURRENT,
      () => SENTINEL,
    );
    const edited = stampDocSections(
      "doc.md",
      [section("v2", ["t"])],
      first,
      () => CURRENT,
      () => SENTINEL,
    );
    expect(edited.map((s) => s.stampedHash)).toEqual([CURRENT]);
  });
});

/** A scripted history: per-path last commit, per-file line blame, call counts. */
function scriptedHistory(
  lastCommits: Record<string, DocCommit>,
  blames: Record<string, DocCommit[]>,
): DocHistory & { calls: { lastCommits: number; blames: string[] } } {
  const calls = { lastCommits: 0, blames: [] as string[] };
  return {
    calls,
    lastCommitByPath: async () => {
      calls.lastCommits++;
      return new Map(Object.entries(lastCommits));
    },
    lastMembershipChangeByDirectory: async () => new Map(),
    blameLines: async (relPath) => {
      calls.blames.push(relPath);
      return blames[relPath];
    },
  };
}

describe("DocHistoricalBaseline", () => {
  const doc = { docRelPath: "doc.md", startLine: 2, endLine: 3 };

  it("blames a target only when its file is newer than the section, each file at most once", async () => {
    const history = scriptedHistory(
      { "doc.md": commit("d1", 50), "old.ts": commit("o1", 10), "new.ts": commit("n2", 90) },
      {
        "doc.md": [commit("d0", 5), commit("d1", 50), commit("d0", 5)],
        "new.ts": [commit("n1", 20), commit("n2", 90), commit("n1", 20), commit("n1", 20)],
      },
    );
    const baseline = new DocHistoricalBaseline(async () => history);
    const decided = await baseline.decide([
      { ...doc, targetKey: "old", targetRelPath: "old.ts", currentHash: "h-old" },
      {
        ...doc,
        targetKey: "changed",
        targetRelPath: "new.ts",
        symbolRanges: [{ startLine: 2, endLine: 2 }],
        currentHash: "h1",
      },
      {
        ...doc,
        targetKey: "same",
        targetRelPath: "new.ts",
        symbolRanges: [{ startLine: 3, endLine: 4 }],
        currentHash: "h2",
      },
    ]);
    expect(decided.get(DocHistoricalBaseline.candidateKey(doc.docRelPath, 2, "old"))).toBe("h-old");
    expect(
      decodeHistoricalStamp(decided.get(DocHistoricalBaseline.candidateKey("doc.md", 2, "changed")) ?? ""),
    ).toEqual({ targetCommit: "n2", targetTime: 90, sectionTime: 50 });
    expect(decided.get(DocHistoricalBaseline.candidateKey("doc.md", 2, "same"))).toBe("h2");
    expect(history.calls).toEqual({ lastCommits: 1, blames: ["doc.md", "new.ts"] });
    expect(baseline.status).toBe("git");
  });

  it("without history every candidate keeps its current hash and the status says so", async () => {
    const baseline = new DocHistoricalBaseline(async () => undefined);
    const decided = await baseline.decide([{ ...doc, targetKey: "t", targetRelPath: "x.ts", currentHash: "h" }]);
    expect(decided.get(DocHistoricalBaseline.candidateKey("doc.md", 2, "t"))).toBe("h");
    expect(baseline.status).toBe("unavailable");
  });

  it("opens no history when there is nothing to decide", async () => {
    let opened = 0;
    const baseline = new DocHistoricalBaseline(async () => {
      opened++;
      return undefined;
    });
    expect((await baseline.decide([])).size).toBe(0);
    expect(opened).toBe(0);
    expect(baseline.status).toBe("unused");
  });
});

describe("stampDocSections — a new directory key (bd tea-rags-mcp-bwilt, rule b)", () => {
  const SYMBOL = encodeDocTargetKey({ kind: "symbol", relPath: "src/x.ts", symbolId: "X#run" });
  const FILE = encodeDocTargetKey({ kind: "file", relPath: "src/y.ts" });
  const DIRECTORY = encodeDocTargetKey({ kind: "directory", relPath: "src/core" });
  const SENTINEL = encodeHistoricalStamp({ targetCommit: "e".repeat(40), targetTime: 9, sectionTime: 1 });
  const stored = (targetKey: string, stampedHash: string, text = "v1") => ({
    docRelPath: "doc.md",
    headingPath: ["Guide"],
    sectionOrdinal: 0,
    sectionTextHash: fileContentHash(text),
    targetKey,
    stampedHash,
  });

  it("an unchanged section that gains a directory key sends only that key through firstStampOf", () => {
    const asked: string[] = [];
    const previous = [stored(SYMBOL, "acked-symbol"), stored(FILE, "old-file")];
    const stamps = stampDocSections(
      "doc.md",
      [section("v1", [SYMBOL, FILE, DIRECTORY])],
      previous,
      () => CURRENT,
      (_section, targetKey) => {
        asked.push(targetKey);
        return SENTINEL;
      },
    );
    expect(asked).toEqual([DIRECTORY]);
    expect(stamps).toEqual([...previous, stored(DIRECTORY, SENTINEL)]);
  });

  it("a directory key the section already has a stamp for keeps it", () => {
    const previous = [stored(DIRECTORY, "old-directory")];
    const stamps = stampDocSections(
      "doc.md",
      [section("v1", [DIRECTORY])],
      previous,
      () => CURRENT,
      () => SENTINEL,
    );
    expect(stamps).toEqual(previous);
  });

  it("an edited section stamps a new directory key with its current hash — the edit acknowledges it", () => {
    const stamps = stampDocSections(
      "doc.md",
      [section("v2", [SYMBOL, DIRECTORY])],
      [stored(SYMBOL, "old-symbol")],
      () => CURRENT,
      () => SENTINEL,
    );
    expect(stamps).toEqual([stored(SYMBOL, CURRENT, "v2"), stored(DIRECTORY, CURRENT, "v2")]);
  });

  it("an unchanged section that gains a symbol or file key stamps it current, as before", () => {
    const stamps = stampDocSections(
      "doc.md",
      [section("v1", [SYMBOL, FILE])],
      [stored(SYMBOL, "old-symbol")],
      () => CURRENT,
      () => SENTINEL,
    );
    expect(stamps).toEqual([stored(SYMBOL, "old-symbol"), stored(FILE, CURRENT)]);
  });
});

describe("DocHistoricalBaseline — directory targets (bd tea-rags-mcp-bwilt)", () => {
  const doc = { docRelPath: "doc.md", startLine: 1, endLine: 2 };
  /** A scripted history with a membership map and call counts for both git-pass reads. */
  function membershipHistory(
    lastCommits: Record<string, DocCommit>,
    memberships: Record<string, DocCommit>,
    blames: Record<string, DocCommit[]>,
  ): DocHistory & { calls: { lastCommits: number; memberships: number; blames: string[] } } {
    const calls = { lastCommits: 0, memberships: 0, blames: [] as string[] };
    return {
      calls,
      lastCommitByPath: async () => {
        calls.lastCommits++;
        return new Map(Object.entries(lastCommits));
      },
      lastMembershipChangeByDirectory: async () => {
        calls.memberships++;
        return new Map(Object.entries(memberships));
      },
      blameLines: async (relPath) => {
        calls.blames.push(relPath);
        return blames[relPath];
      },
    };
  }
  const directory = (relPath: string, currentHash: string) => ({
    ...doc,
    targetKey: `dir:${relPath}`,
    targetKind: "directory" as const,
    targetRelPath: relPath,
    currentHash,
  });

  it("a membership change newer than the section stamps it dirty with targetCommit; an older one stamps it clean", async () => {
    const history = membershipHistory(
      // The directory's own path has no file commit: the lookup must use the membership map.
      { "doc.md": commit("d1", 50) },
      { "src/new": commit("m2", 90), "src/old": commit("m0", 10) },
      { "doc.md": [commit("d1", 50), commit("d0", 5)] },
    );
    const baseline = new DocHistoricalBaseline(async () => history);
    const decided = await baseline.decide([directory("src/new", "h-new"), directory("src/old", "h-old")]);
    expect(
      decodeHistoricalStamp(decided.get(DocHistoricalBaseline.candidateKey("doc.md", 1, "dir:src/new")) ?? ""),
    ).toEqual({ targetCommit: "m2", targetTime: 90, sectionTime: 50 });
    expect(decided.get(DocHistoricalBaseline.candidateKey("doc.md", 1, "dir:src/old"))).toBe("h-old");
    expect(history.calls).toEqual({ lastCommits: 1, memberships: 1, blames: ["doc.md"] });
  });

  it("an uncommitted membership change stamps a committed section dirty with a null targetCommit", async () => {
    const history = membershipHistory(
      { "doc.md": commit("d1", 50) },
      { "src/fresh": UNCOMMITTED },
      { "doc.md": [commit("d1", 50), commit("d1", 50)] },
    );
    const decided = await new DocHistoricalBaseline(async () => history).decide([directory("src/fresh", "h")]);
    expect(
      decodeHistoricalStamp(decided.get(DocHistoricalBaseline.candidateKey("doc.md", 1, "dir:src/fresh")) ?? ""),
    ).toEqual({ targetCommit: null, targetTime: null, sectionTime: 50 });
  });

  it("a directory with no membership history keeps its current hash and blames nothing", async () => {
    const history = membershipHistory({ "doc.md": commit("d1", 50), "src/none": commit("x", 99) }, {}, {});
    const decided = await new DocHistoricalBaseline(async () => history).decide([directory("src/none", "h-none")]);
    expect(decided.get(DocHistoricalBaseline.candidateKey("doc.md", 1, "dir:src/none"))).toBe("h-none");
    expect(history.calls.blames).toEqual([]);
  });

  it("a symbol or file candidate is decided from lastCommitByPath exactly as before", async () => {
    const history = membershipHistory(
      { "doc.md": commit("d1", 50), "src/y.ts": commit("y1", 10), "src/z.ts": commit("z2", 80) },
      // Same paths as membership keys with the opposite verdict: a file candidate must never read them.
      { "src/y.ts": commit("m9", 99), "src/z.ts": commit("m0", 1) },
      { "doc.md": [commit("d1", 50), commit("d0", 5)], "src/z.ts": [commit("z2", 80)] },
    );
    const decided = await new DocHistoricalBaseline(async () => history).decide([
      { ...doc, targetKey: "file-y", targetKind: "file", targetRelPath: "src/y.ts", currentHash: "h-y" },
      {
        ...doc,
        targetKey: "symbol-z",
        targetKind: "symbol",
        targetRelPath: "src/z.ts",
        symbolRanges: [{ startLine: 1, endLine: 1 }],
        currentHash: "h-z",
      },
    ]);
    expect(decided.get(DocHistoricalBaseline.candidateKey("doc.md", 1, "file-y"))).toBe("h-y");
    expect(
      decodeHistoricalStamp(decided.get(DocHistoricalBaseline.candidateKey("doc.md", 1, "symbol-z")) ?? ""),
    ).toEqual({ targetCommit: "z2", targetTime: 80, sectionTime: 50 });
  });
});
