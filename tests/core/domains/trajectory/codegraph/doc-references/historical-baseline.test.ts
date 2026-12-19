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
