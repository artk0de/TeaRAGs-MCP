import { describe, expect, it } from "vitest";

import type { ProjectTerm } from "../../../../src/core/contracts/types/project-terms.js";
import { findDeclaredPhrases, isSamePhrase, splitTextWords } from "../../../../src/core/primitives/terms/index.js";

function term(name: string, extra: Partial<ProjectTerm> = {}): ProjectTerm {
  return { category: "technical", term: name, means: `${name} means`, aliases: [], avoid: [], paths: [], ...extra };
}

const found = (text: string, terms: ProjectTerm[]): [string, string, string][] =>
  findDeclaredPhrases(text, terms).map((hit) => [hit.term.term, hit.kind, hit.words.join(" ")]);

describe("findDeclaredPhrases", () => {
  const derived = term("derived signal", { aliases: ["rerank signal"] });

  it.each([
    "a derived signal here",
    "DerivedSignal",
    "derivedSignal",
    "derived_signal",
    "derived-signal",
    "DERIVED_SIGNAL",
    "Foo::DerivedSignal#compute",
  ])("finds the phrase in %s", (text) => {
    expect(found(text, [derived])).toEqual([["derived signal", "term", "derived signal"]]);
  });

  it("says whether the term, an alias or an avoid phrase matched", () => {
    const signals = term("signals", { aliases: ["chunk metrics"], avoid: ["metadata"] });
    expect(found("signals, ChunkMetrics and file_metadata", [signals])).toEqual([
      ["signals", "term", "signals"],
      ["signals", "alias", "chunk metrics"],
      ["signals", "avoid", "metadata"],
    ]);
  });

  it.each([
    ["signals", "one signal", "signal"],
    ["descriptor", "two descriptors", "descriptors"],
    ["registry", "both registries", "registries"],
    ["cache", "two caches", "caches"],
    ["alias", "two aliases", "aliases"],
  ])("matches %s against the other number", (name, text, words) => {
    expect(found(text, [term(name)])).toEqual([[name, "term", words]]);
  });

  it("changes number on the last word only", () => {
    expect(found("derived signals", [derived])).toEqual([["derived signal", "term", "derived signals"]]);
    expect(found("deriveds signal", [derived])).toEqual([]);
  });

  it("does not match inside a word", () => {
    expect(found("chunker chunked rechunk", [term("chunk")])).toEqual([]);
  });

  it("requires the words of a phrase to be adjacent", () => {
    expect(found("derived rerank value of a signal", [derived])).toEqual([]);
  });

  it("takes the longest match and lets no match overlap it", () => {
    const terms = [term("overlay"), term("overlay mask"), term("mask value")];
    expect(found("the overlay mask value and an overlay", terms)).toEqual([
      ["overlay mask", "term", "overlay mask"],
      ["overlay", "term", "overlay"],
    ]);
  });

  it("prefers a longer phrase that starts later over a shorter earlier one", () => {
    const terms = [term("derived signal"), term("signal source file")];
    expect(found("derived signal source file", terms)).toEqual([["signal source file", "term", "signal source file"]]);
  });

  it("returns hits in text order", () => {
    const terms = [term("silo"), term("derived signal")];
    expect(found("silo then derived signal then silo", terms).map(([name]) => name)).toEqual([
      "silo",
      "derived signal",
      "silo",
    ]);
  });

  it("returns every entry that declares the same words", () => {
    const terms = [term("signals", { avoid: ["metadata"] }), term("descriptor", { avoid: ["metadata"] })];
    expect(found("metadata", terms)).toEqual([
      ["signals", "avoid", "metadata"],
      ["descriptor", "avoid", "metadata"],
    ]);
  });

  it("reports one hit for an entry whose term and alias spell the same words", () => {
    expect(found("metrics", [term("metrics", { aliases: ["metric"] })])).toEqual([["metrics", "term", "metrics"]]);
  });

  it("looks only for the chosen kinds", () => {
    const signals = term("signals", { avoid: ["metadata"] });
    const derivedMetadata = term("derived metadata");
    const hits = findDeclaredPhrases("DerivedMetadata signals", [signals, derivedMetadata], ["avoid"]);
    expect(hits).toEqual([{ term: signals, kind: "avoid", words: ["metadata"] }]);
  });

  it("finds nothing in an empty text or with no terms", () => {
    expect(findDeclaredPhrases("", [derived])).toEqual([]);
    expect(findDeclaredPhrases("derived signal", [])).toEqual([]);
  });

  it("keeps every word of a text that carries decorations", () => {
    expect(splitTextWords("self.fileMetadata is valid? @store $stats to self.")).toEqual([
      "self",
      "file",
      "metadata",
      "is",
      "valid",
      "store",
      "stats",
      "to",
      "self",
    ]);
  });
});

describe("isSamePhrase", () => {
  it("ignores case style and the number of the last word", () => {
    expect(isSamePhrase("DerivedSignals", "derived signal")).toBe(true);
    expect(isSamePhrase("derived signal", "derived signal source")).toBe(false);
    expect(isSamePhrase("signal derived", "derived signal")).toBe(false);
  });
});
