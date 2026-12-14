/**
 * stableDependencies judges the component pair as the whole-repo detector
 * would judge it AFTER the diff (bd tea-rags-mcp-umliz). The catalog's facts
 * are the index's, which does not hold the edge under judgment: a target
 * nothing depended on reads I = Ce/(0 + Ce) = 1.0 by construction, so its
 * FIRST consumer looked like a stable component leaning on a maximally
 * unstable one. The judged fans are the index's plus the files the diff's own
 * added edges newly count (Ca of the target, Ce of the source).
 */
import { describe, expect, it } from "vitest";

import { catalogOf, graphOf, runWith, type ComponentFact } from "../__helpers__/diff-run-fixtures.js";

function fact(name: string, afferentCount: number, efferentCount: number): ComponentFact {
  const connectionCount = afferentCount + efferentCount;
  return {
    name,
    instability: connectionCount === 0 ? 0 : efferentCount / connectionCount,
    distanceFromMainSequence: 0.2,
    connectionCount,
    afferentCount,
    efferentCount,
  };
}

const SOURCE = "src/pools/production-deps.ts";
const TARGET = "src/registry/gguf-source.ts";

describe("stableDependencies over post-diff fans (bd tea-rags-mcp-umliz)", () => {
  it("does not flag the first consumer of a dependent-less component: its Ca=0 instability is the index's, not the diff's", () => {
    // Index: source I = 6/10 = 0.6, target I = 6/6 = 1.0 (nothing imports it) —
    // a 0.4 delta past the 0.3 band. After the diff the target has Ca 1
    // (I = 6/7) and the source a seventh efferent file (I = 7/11): delta 0.22.
    const catalog = catalogOf(
      new Map([
        [SOURCE, fact("pools", 4, 6)],
        [TARGET, fact("registry", 0, 6)],
      ]),
    );
    const result = runWith({ catalog }, [SOURCE], [[SOURCE, TARGET]]);
    expect(result.findings.filter((f) => f.detector === "stableDependencies")).toEqual([]);
  });

  it("does not flag the lfs8e.3 site: llama-server pools (I 0.75) -> ollama-registry (Ca 0, Ce 2) at the report's 0.2 band", () => {
    // The reported finding: target I 1.0 vs source 0.75, past the report's
    // 0.2 tolerance. The source file is already efferent in the index, so
    // only the target moves: Ca 0 -> 1, I = 2/3 — below the source.
    const sdpTolerance = 0.2;
    const catalog = {
      ...catalogOf(
        new Map([
          [SOURCE, fact("src/core/adapters/llama-server/pools", 2, 6)],
          [TARGET, fact("src/core/adapters/embeddings/ollama-registry", 0, 2)],
          ["src/process-tree/pid-liveness.ts", fact("src/core/adapters/process-tree", 5, 5)],
        ]),
      ),
      isMarkedlyLessStable: (leanOn: number, leanedOn: number) => leanOn - leanedOn > sdpTolerance,
    };
    const graph = graphOf([[SOURCE, "src/process-tree/pid-liveness.ts"]]);
    const result = runWith({ catalog, graph }, [SOURCE], [[SOURCE, TARGET]]);
    expect(result.findings.filter((f) => f.detector === "stableDependencies")).toEqual([]);
  });

  it("still flags a genuinely unstable target, judged at its post-diff instability", () => {
    // Source already efferent in the index (Ce unchanged, I 0.2); target gains
    // one afferent file: I 9/10 -> 9/11 = 0.818, still markedly less stable.
    const catalog = catalogOf(
      new Map([
        [SOURCE, fact("pools", 8, 2)],
        [TARGET, fact("registry", 1, 9)],
        ["src/other/x.ts", fact("other", 5, 5)],
      ]),
    );
    const graph = graphOf([[SOURCE, "src/other/x.ts"]]);
    const result = runWith({ catalog, graph }, [SOURCE], [[SOURCE, TARGET]]);
    const finding = result.findings.find((f) => f.detector === "stableDependencies");
    expect(finding?.subject).toBe(`${SOURCE} -> ${TARGET}`);
    expect(finding?.evidence).toEqual({ sourceInstability: 0.2, targetInstability: 0.818 });
  });

  it("does not count a source file the index already counts in the target's Ca", () => {
    // The index already holds SOURCE -> another registry file, so the new edge
    // moves neither fan: the target stays at I 0.9 and the finding stands.
    const catalog = catalogOf(
      new Map([
        [SOURCE, fact("pools", 8, 2)],
        [TARGET, fact("registry", 1, 9)],
        ["src/registry/errors.ts", fact("registry", 1, 9)],
      ]),
    );
    const graph = graphOf([[SOURCE, "src/registry/errors.ts"]]);
    const result = runWith({ catalog, graph }, [SOURCE], [[SOURCE, TARGET]]);
    const finding = result.findings.find((f) => f.detector === "stableDependencies");
    expect(finding?.evidence).toEqual({ sourceInstability: 0.2, targetInstability: 0.9 });
  });
});
