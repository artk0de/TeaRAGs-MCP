import { describe, expect, it } from "vitest";

import type { CallRef, SymbolDefinition } from "../../../../../src/core/contracts/types/codegraph.js";
import { buildDispatchCascade } from "../../../../../src/core/domains/language/kernel/dispatch-cascade.js";
import {
  ArityNarrower,
  BlockNarrower,
  DuckVocabularyNarrower,
  KwargNarrower,
  LiteralReceiverNarrower,
  VisibilityNarrower,
} from "../../../../../src/core/domains/language/kernel/dispatch-narrowing.js";

const def = (id: string): SymbolDefinition => ({
  symbolId: id,
  fqName: id,
  shortName: id.split("#")[1] ?? id,
  relPath: `${id}.rb`,
  scope: ["String"],
});
const call = (member: string, receiver: string | null = "x"): CallRef => ({
  callText: `${receiver ?? ""}.${member}`,
  receiver,
  member,
  startLine: 1,
});
const ctx = {} as never;

/** Run the whole cascade the way `resolveNarrowedFanout` does. */
const survivors = (
  cascade: readonly { narrow: (c: CallRef, s: SymbolDefinition[], x: never) => SymbolDefinition[] }[],
  c: CallRef,
  candidates: SymbolDefinition[],
): SymbolDefinition[] => cascade.reduce((s, n) => n.narrow(c, s, ctx), candidates);

describe("buildDispatchCascade", () => {
  it("with no language data → the four signature narrowers, in order", () => {
    const cascade = buildDispatchCascade();
    expect(cascade).toHaveLength(4);
    expect(cascade[0]).toBeInstanceOf(ArityNarrower);
    expect(cascade[1]).toBeInstanceOf(KwargNarrower);
    expect(cascade[2]).toBeInstanceOf(VisibilityNarrower);
    expect(cascade[3]).toBeInstanceOf(BlockNarrower);
  });

  it("a duck vocabulary prepends DuckVocabularyNarrower FIRST", () => {
    const cascade = buildDispatchCascade({ duckVocabulary: new Set(["each"]) });
    expect(cascade).toHaveLength(5);
    expect(cascade[0]).toBeInstanceOf(DuckVocabularyNarrower);
    expect(cascade[1]).toBeInstanceOf(ArityNarrower);
  });

  it("a literal classifier alone prepends LiteralReceiverNarrower FIRST", () => {
    const cascade = buildDispatchCascade({ classifyLiteralReceiver: () => null });
    expect(cascade).toHaveLength(5);
    expect(cascade[0]).toBeInstanceOf(LiteralReceiverNarrower);
    expect(cascade[1]).toBeInstanceOf(ArityNarrower);
  });

  it("both injections → Ruby's exact six, duck before literal before the signature four", () => {
    const cascade = buildDispatchCascade({
      duckVocabulary: new Set(["each"]),
      classifyLiteralReceiver: () => null,
    });
    expect(cascade.map((n) => n.constructor.name)).toEqual([
      "DuckVocabularyNarrower",
      "LiteralReceiverNarrower",
      "ArityNarrower",
      "KwargNarrower",
      "VisibilityNarrower",
      "BlockNarrower",
    ]);
  });

  it("empties the candidate set for a member in the injected duck vocabulary", () => {
    const cascade = buildDispatchCascade({ duckVocabulary: new Set(["each"]) });
    expect(survivors(cascade, call("each"), [def("A#each")])).toEqual([]);
    expect(survivors(cascade, call("perform"), [def("A#perform")])).toHaveLength(1);
  });

  it("keeps only candidates reopening the literal receiver's core type", () => {
    const cascade = buildDispatchCascade({
      classifyLiteralReceiver: (receiver) => (receiver === '"s"' ? "String" : null),
    });
    const candidates = [def("String#m"), { ...def("Other#m"), scope: ["Other"] }];
    expect(survivors(cascade, call("m", '"s"'), candidates).map((c) => c.symbolId)).toEqual(["String#m"]);
    expect(survivors(cascade, call("m", "obj"), candidates)).toHaveLength(2);
  });

  // bd tea-rags-mcp-jwjyr.1 — the visibility access rule is language data, not
  // kernel semantics: the injected policy decides, the cascade keeps its shape.
  it("threads an injected visibility access policy into the VisibilityNarrower, same position", () => {
    const cascade = buildDispatchCascade({ visibilityAccess: { canReach: () => true } });
    expect(cascade.map((n) => n.constructor.name)).toEqual([
      "ArityNarrower",
      "KwargNarrower",
      "VisibilityNarrower",
      "BlockNarrower",
    ]);
    const priv = { ...def("String#m"), visibility: "private" as const };
    expect(survivors(cascade, call("m"), [priv])).toHaveLength(1);
    expect(survivors(buildDispatchCascade(), call("m"), [priv])).toHaveLength(0);
  });

  // bd tea-rags-mcp-m99j1.2.3 — a receiver the language evidences to be a value
  // of a CORE class (the callee is Ruby's own `keys`, the receiver a framework
  // value) keeps only the candidates that reopen a core class. The language
  // supplies the evidence and the class set; the kernel owns the filter.
  it("core-typed receiver ports add CoreTypedReceiverNarrower after duck, before literal", () => {
    const cascade = buildDispatchCascade({
      duckVocabulary: new Set(["each"]),
      isReceiverCoreTyped: () => false,
      coreClasses: new Set(["Hash"]),
      classifyLiteralReceiver: () => null,
    });
    expect(cascade.map((n) => n.constructor.name)).toEqual([
      "DuckVocabularyNarrower",
      "CoreTypedReceiverNarrower",
      "LiteralReceiverNarrower",
      "ArityNarrower",
      "KwargNarrower",
      "VisibilityNarrower",
      "BlockNarrower",
    ]);
    // One port without the other adds nothing: evidence with no class set, or a
    // class set with no evidence, filters no candidate.
    expect(buildDispatchCascade({ isReceiverCoreTyped: () => true })).toHaveLength(4);
    expect(buildDispatchCascade({ coreClasses: new Set(["Hash"]) })).toHaveLength(4);
  });

  it("under core-typed evidence keeps only the candidates reopening a core class; without it every candidate stands", () => {
    const cascade = buildDispatchCascade({
      isReceiverCoreTyped: (c) => c.member === "keys",
      coreClasses: new Set(["Hash"]),
    });
    const candidates = [
      { ...def("Hash#keys"), scope: ["Hash"] },
      { ...def("Settings#keys"), scope: ["Settings"] },
    ];
    expect(survivors(cascade, call("keys"), candidates).map((c) => c.symbolId)).toEqual(["Hash#keys"]);
    expect(survivors(cascade, call("load"), candidates)).toHaveLength(2);
  });

  // Found by the codex validation of 2026-12-01: both narrowers compared the LAST
  // scope segment, so `Project::Hash` passed for a reopen of `Hash`. A core class
  // lives at the top level; a reopen is a class whose whole scope is that name.
  describe("a reopen of a core class is TOP-LEVEL", () => {
    const namespacedHash = { ...def("Project::Hash#keys"), scope: ["Project", "Hash"] };
    const namespacedString = { ...def("Project::String#m"), scope: ["Project", "String"] };

    it("under core-typed evidence a namespaced namesake of the core class is no reopen", () => {
      const cascade = buildDispatchCascade({ isReceiverCoreTyped: () => true, coreClasses: new Set(["Hash"]) });
      expect(
        survivors(cascade, call("keys"), [{ ...def("Hash#keys"), scope: ["Hash"] }, namespacedHash]).map(
          (c) => c.symbolId,
        ),
      ).toEqual(["Hash#keys"]);
      expect(survivors(cascade, call("keys"), [namespacedHash])).toEqual([]);
    });

    it("for a literal receiver: only a top-level reopen of the literal's core type survives", () => {
      const cascade = buildDispatchCascade({
        classifyLiteralReceiver: (receiver) => (receiver === '"s"' ? "String" : null),
      });
      expect(survivors(cascade, call("m", '"s"'), [def("String#m"), namespacedString]).map((c) => c.symbolId)).toEqual([
        "String#m",
      ]);
      expect(survivors(cascade, call("m", '"s"'), [namespacedString])).toEqual([]);
    });
  });
});
