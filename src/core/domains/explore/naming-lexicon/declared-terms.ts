/**
 * What the owner's declared vocabulary (`.tea-rags/terms.yml`) adds to a naming
 * answer (bd tea-rags-mcp-in1yu.2). The match is lexical: it hands over the
 * declared meaning and the rejected word, and never decides whether a draft
 * means that — so nothing here moves a verdict.
 */

import type { DeclaredTermMeaning, NamingVerdict, TermAlternative } from "../../../contracts/types/naming-lexicon.js";
import type { ProjectTerm } from "../../../contracts/types/project-terms.js";
import { compilePathPatternMatcher } from "../../../primitives/paths/index.js";
import { findDeclaredPhrases } from "../../../primitives/terms/index.js";

const MAX_CONCEPT_DECLARED_TERMS = 3;

/** Set when a table exists but the concept's words hold no phrase naming may offer. */
export const CONCEPT_WITHOUT_DECLARED_TERM_NOTICE =
  "concept holds no declared project term: the owner's words are in .tea-rags/terms.yml";

/** Each entry once, `misc` left out: naming never offers it. */
function meaningsOf(entries: readonly ProjectTerm[]): DeclaredTermMeaning[] {
  return [...new Set(entries)].filter((entry) => entry.category !== "misc").map(({ term, means }) => ({ term, means }));
}

/** The declared terms the type names spell, in the names' order; a word a longer term covers is not listed apart. */
export function declaredTermsInTypeNames(
  typeNames: readonly string[],
  terms: readonly ProjectTerm[],
): DeclaredTermMeaning[] {
  return meaningsOf(typeNames.flatMap((name) => findDeclaredPhrases(name, terms, ["term"]).map((hit) => hit.term)));
}

/** The entries a concept speaks of by term, alias or rejected phrase, in text order, three at most. */
export function declaredTermsInConcept(concept: string, terms: readonly ProjectTerm[]): DeclaredTermMeaning[] {
  return meaningsOf(findDeclaredPhrases(concept, terms).map((hit) => hit.term)).slice(0, MAX_CONCEPT_DECLARED_TERMS);
}

/** Whether the owner's rejection of `entry`'s `avoid` phrases holds at `relPath`. */
function avoidAppliesAt(entry: ProjectTerm, relPath: string): boolean {
  return entry.paths.length === 0 || entry.paths.some((glob) => compilePathPatternMatcher(glob)?.(relPath) === true);
}

/**
 * The declared term for each rejected phrase the name holds at its path. Every
 * phrase kind is matched, so a rejected word inside a longer declared term or
 * alias is not criticised; an entry whose globs miss the path rejects nothing
 * there, not even by covering another entry's shorter phrase.
 */
function declaredAlternatives(draft: { name: string; path: string }, terms: readonly ProjectTerm[]): TermAlternative[] {
  const applicable = terms.map((entry) =>
    entry.avoid.length === 0 || avoidAppliesAt(entry, draft.path) ? entry : { ...entry, avoid: [] },
  );
  const alternatives: TermAlternative[] = [];
  for (const { kind, term: entry, words } of findDeclaredPhrases(draft.name, applicable)) {
    const replaces = words.join(" ");
    if (kind !== "avoid" || alternatives.some((a) => a.word === entry.term && a.replaces === replaces)) continue;
    alternatives.push({
      word: entry.term,
      heads: [],
      domains: [],
      lift: 0,
      replaces,
      source: "declared",
      means: entry.means,
    });
  }
  return alternatives;
}

/**
 * A type draft's verdict with the owner's alternatives after the mined ones.
 * Only CONFORMS and NEW_TERM carry alternatives; the same object comes back
 * when there is nothing to add.
 */
export function withDeclaredAlternatives<V extends NamingVerdict>(
  verdict: V,
  draft: { name: string; path: string },
  terms: readonly ProjectTerm[],
): V {
  if (terms.length === 0 || (verdict.verdict !== "CONFORMS" && verdict.verdict !== "NEW_TERM")) return verdict;
  const declared = declaredAlternatives(draft, terms);
  if (declared.length === 0) return verdict;
  return { ...verdict, alternatives: [...(verdict.alternatives ?? []), ...declared] };
}
