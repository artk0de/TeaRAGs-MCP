/** What `.tea-rags/terms.yml` adds to a naming answer (bd tea-rags-mcp-in1yu.2). */
import { describe, expect, it } from "vitest";

import type { NamingVerdict, TermAlternative } from "../../../../../src/core/contracts/types/naming-lexicon.js";
import type { ProjectTerm } from "../../../../../src/core/contracts/types/project-terms.js";
import {
  declaredTermsInConcept,
  declaredTermsInTypeNames,
  withDeclaredAlternatives,
} from "../../../../../src/core/domains/explore/naming-lexicon/index.js";

const entry = (term: string, extra: Partial<ProjectTerm> = {}): ProjectTerm => ({
  category: "technical",
  term,
  means: `meaning of ${term}`,
  aliases: [],
  avoid: [],
  paths: [],
  ...extra,
});
const meaning = (term: string) => ({ term, means: `meaning of ${term}` });
const signals = entry("signals", { avoid: ["metadata"], paths: ["src/trajectory/**"] });
const conforms: NamingVerdict = { verdict: "CONFORMS" };

const declaredWords = (verdict: NamingVerdict): [string, string | undefined][] =>
  verdict.verdict === "CONFORMS" || verdict.verdict === "NEW_TERM"
    ? (verdict.alternatives ?? []).filter((a) => a.source === "declared").map((a) => [a.word, a.replaces])
    : [];

describe("declaredTermsInTypeNames", () => {
  it("hands over each entry once, across names and in singular", () => {
    const terms = [entry("signals"), entry("mapper")];
    expect(declaredTermsInTypeNames(["SignalMapper", "ImportPathMapper"], terms)).toEqual([
      meaning("signals"),
      meaning("mapper"),
    ]);
  });

  it("does not list a word a longer term covers", () => {
    expect(declaredTermsInTypeNames(["DerivedSignalLookup"], [entry("signals"), entry("derived signal")])).toEqual([
      meaning("derived signal"),
    ]);
  });

  it("offers business and technical terms, never misc", () => {
    const terms = [entry("envelope", { category: "business" }), entry("DDG", { category: "misc" })];
    expect(declaredTermsInTypeNames(["DDGEnvelope"], terms)).toEqual([meaning("envelope")]);
  });

  it("reads the term only: an alias or a rejected word is not the term", () => {
    expect(declaredTermsInTypeNames(["Metadata"], [signals])).toEqual([]);
  });
});

describe("withDeclaredAlternatives", () => {
  const git = { name: "GitFileMetadata", path: "src/trajectory/git/types.ts" };

  it("offers the declared term for the rejected word and keeps the verdict", () => {
    const expected = [
      {
        word: "signals",
        replaces: "metadata",
        source: "declared",
        means: "meaning of signals",
        heads: [],
        domains: [],
        lift: 0,
      },
    ];
    expect(withDeclaredAlternatives(conforms, git, [signals])).toEqual({ verdict: "CONFORMS", alternatives: expected });
    expect(withDeclaredAlternatives({ verdict: "NEW_TERM", topTerms: [] }, git, [signals])).toEqual({
      verdict: "NEW_TERM",
      topTerms: [],
      alternatives: expected,
    });
  });

  it("offers nothing outside the entry's paths, and everywhere without paths", () => {
    const elsewhere = { name: "FileMetadata", path: "src/ingest/types.ts" };
    expect(withDeclaredAlternatives(conforms, elsewhere, [signals])).toBe(conforms);
    expect(declaredWords(withDeclaredAlternatives(conforms, elsewhere, [{ ...signals, paths: [] }]))).toEqual([
      ["signals", "metadata"],
    ]);
  });

  it("appends to the mined alternatives, however many there are", () => {
    const mined: TermAlternative[] = ["a", "b", "c", "d"].map((word) => ({ word, heads: [], domains: [], lift: 2 }));
    const verdict = withDeclaredAlternatives({ verdict: "CONFORMS", alternatives: mined }, git, [signals]);
    expect(verdict).toMatchObject({ alternatives: [...mined, { word: "signals", source: "declared" }] });
  });

  it("leaves the verdicts that carry no alternatives alone", () => {
    const misfit: NamingVerdict = { verdict: "MISFIT", suggestion: "X" };
    const collision: NamingVerdict = { verdict: "COLLISION", existing: { symbolId: "X", relPath: "x.ts" } };
    expect(withDeclaredAlternatives(misfit, git, [signals])).toBe(misfit);
    expect(withDeclaredAlternatives(collision, git, [signals])).toBe(collision);
  });

  it("does not criticise a rejected word inside a longer declared term or alias", () => {
    const covering = entry("record", { aliases: ["file metadata"] });
    expect(withDeclaredAlternatives(conforms, git, [signals, covering])).toBe(conforms);
  });

  it("an entry whose paths miss the draft does not shadow another entry's rejected word", () => {
    const shadow = entry("manifest", { avoid: ["file metadata"], paths: ["docs/**"] });
    expect(declaredWords(withDeclaredAlternatives(conforms, git, [shadow, signals]))).toEqual([
      ["signals", "metadata"],
    ]);
  });

  it("offers one alternative per rejected word, repeated or not", () => {
    const draft = { ...git, name: "MetadataOfMetadata" };
    expect(declaredWords(withDeclaredAlternatives(conforms, draft, [signals]))).toEqual([["signals", "metadata"]]);
  });
});

describe("declaredTermsInConcept", () => {
  it("finds an entry by its term, alias or rejected phrase, wherever the rejection applies", () => {
    const terms = [entry("sub-collection", { aliases: ["child collection"] }), signals, entry("mapper")];
    expect(declaredTermsInConcept("mappers of child collection metadata", terms)).toEqual([
      meaning("mapper"),
      meaning("sub-collection"),
      meaning("signals"),
    ]);
  });

  it("answers three entries at most, each once, misc left out", () => {
    const terms = [entry("x", { category: "misc" }), ...["a", "b", "c", "d"].map((term) => entry(term))];
    expect(declaredTermsInConcept("x a a b c d", terms)).toEqual([meaning("a"), meaning("b"), meaning("c")]);
  });
});
