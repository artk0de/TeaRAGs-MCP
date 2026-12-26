/**
 * Finds the phrases `terms.yml` declares in a text. Whole words only, no fuzzy
 * matching and no embeddings, so every hit is explained by a line of the file.
 */

import type { ProjectTerm } from "../../contracts/types/project-terms.js";
import { pluralizeIdentifierWord, singularizeIdentifierWord, splitTextWords } from "./identifier-words.js";

/** Which field of an entry a matched phrase comes from. */
export type DeclaredPhraseKind = "term" | "alias" | "avoid";

export interface DeclaredPhraseHit {
  term: ProjectTerm;
  kind: DeclaredPhraseKind;
  /** The matched words as the text spells them, lowercased. */
  words: string[];
}

/** In the order one entry's phrases are preferred when they spell the same words. */
const PHRASES_BY_KIND: readonly { kind: DeclaredPhraseKind; of: (term: ProjectTerm) => readonly string[] }[] = [
  { kind: "term", of: (term) => [term.term] },
  { kind: "alias", of: (term) => term.aliases },
  { kind: "avoid", of: (term) => term.avoid },
];

interface PhraseCandidate {
  start: number;
  length: number;
  entry: number;
  term: ProjectTerm;
  kind: DeclaredPhraseKind;
}

/** Either word may be the plural of the other. */
function isSameWordInAnyNumber(a: string, b: string): boolean {
  return (
    a === b ||
    singularizeIdentifierWord(a) === singularizeIdentifierWord(b) ||
    pluralizeIdentifierWord(a) === b ||
    pluralizeIdentifierWord(b) === a
  );
}

/** Whether `phrase` stands at `start`; only its last word may differ in number. */
function matchesAt(words: readonly string[], start: number, phrase: readonly string[]): boolean {
  const last = phrase.length - 1;
  return phrase.every((word, i) =>
    i === last ? isSameWordInAnyNumber(words[start + i], word) : words[start + i] === word,
  );
}

/** Whether two spellings are one phrase to the matcher. */
export function isSamePhrase(a: string, b: string): boolean {
  const words = splitTextWords(a);
  const other = splitTextWords(b);
  return words.length > 0 && words.length === other.length && matchesAt(words, 0, other);
}

function candidatesOf(
  words: readonly string[],
  terms: readonly ProjectTerm[],
  kinds: readonly DeclaredPhraseKind[] | undefined,
): PhraseCandidate[] {
  const candidates: PhraseCandidate[] = [];
  const chosen = PHRASES_BY_KIND.filter(({ kind }) => kinds === undefined || kinds.includes(kind));
  terms.forEach((term, entry) => {
    for (const { kind, of } of chosen) {
      for (const phrase of of(term).map(splitTextWords)) {
        if (phrase.length === 0) continue;
        for (let start = 0; start + phrase.length <= words.length; start++) {
          if (matchesAt(words, start, phrase)) candidates.push({ start, length: phrase.length, entry, term, kind });
        }
      }
    }
  });
  return candidates;
}

const overlaps = (a: PhraseCandidate, b: PhraseCandidate): boolean =>
  a.start < b.start + b.length && b.start < a.start + a.length;

const sameSpan = (a: PhraseCandidate, b: PhraseCandidate): boolean => a.start === b.start && a.length === b.length;

/**
 * Declared phrases of `text`, in text order. The longest match wins and matches
 * do not overlap; entries that declare the very same words are all reported.
 * `kinds` limits which fields are looked for (every one by default).
 */
export function findDeclaredPhrases(
  text: string,
  terms: readonly ProjectTerm[],
  kinds?: readonly DeclaredPhraseKind[],
): DeclaredPhraseHit[] {
  const words = splitTextWords(text);
  const accepted: PhraseCandidate[] = [];
  // Stable sort: ties on length and start keep the file's order, term before alias before avoid.
  const longestFirst = candidatesOf(words, terms, kinds).sort((a, b) => b.length - a.length || a.start - b.start);
  for (const candidate of longestFirst) {
    const taken = accepted.some(
      (other) => overlaps(candidate, other) && (!sameSpan(candidate, other) || candidate.entry === other.entry),
    );
    if (!taken) accepted.push(candidate);
  }
  return accepted
    .sort((a, b) => a.start - b.start || a.entry - b.entry)
    .map(({ start, length, term, kind }) => ({ term, kind, words: words.slice(start, start + length) }));
}
