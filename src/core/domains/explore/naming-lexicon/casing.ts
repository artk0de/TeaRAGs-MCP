/**
 * Identifier casing, word splitting and English number for the naming lexicon.
 *
 * Pure and language-agnostic: the canonical casing of a role is a fact of the
 * language descriptor (`LanguageCapability.naming`), read by the ops layer and
 * passed in here as an argument. This module never looks a language up.
 */
import type { IdentifierCasing } from "../../../contracts/types/language.js";
import {
  pluralizeIdentifierWord,
  splitIdentifierWords,
  stripIdentifierDecorations,
} from "../../../primitives/terms/index.js";

// The word split and English number live in primitives: declared-phrase matching
// shares them and ingest cannot import this domain.
export {
  pluralizeIdentifierWord,
  singularizeIdentifierWord,
  splitIdentifierWords,
  stripIdentifierDecorations,
} from "../../../primitives/terms/index.js";

function capitalize(word: string): string {
  return word.charAt(0).toUpperCase() + word.slice(1);
}

/** Joins lowercased words in the given casing. */
export function joinIdentifierWords(words: readonly string[], casing: IdentifierCasing): string {
  switch (casing) {
    case "snake":
      return words.join("_");
    case "screamingSnake":
      return words.join("_").toUpperCase();
    case "pascal":
      return words.map(capitalize).join("");
    case "camel":
      return words.map((word, i) => (i === 0 ? word : capitalize(word))).join("");
  }
}

/**
 * A type name's LAST namespace segment (`Foo::Bar`, `pkg.Bar` → `Bar`), with a
 * leading `::` and any generic arguments (`<…>`, `[…]`) dropped.
 */
export function typeNameLastSegment(typeName: string): string {
  const bare = typeName.replace(/^::/, "").replace(/[<[].*$/, "");
  const segments = bare.split(/::|\./);
  return segments[segments.length - 1] ?? "";
}

/** The words of {@link typeNameLastSegment}. */
export function typeNameWords(typeName: string): string[] {
  return splitIdentifierWords(typeNameLastSegment(typeName));
}

/** Renders a type name as an identifier: `Foo::TaxAutomationDocument` → `tax_automation_document` (snake). */
export function renderIdentifier(typeName: string, casing: IdentifierCasing): string {
  return joinIdentifierWords(typeNameWords(typeName), casing);
}

/** Like {@link renderIdentifier}, with the last word pluralized: `tax_automation_documents`. */
export function renderIdentifierPlural(typeName: string, casing: IdentifierCasing): string {
  return joinIdentifierWords(pluralizeIdentifierWords(typeNameWords(typeName)), casing);
}

/** The same words with the last one pluralized. */
export function pluralizeIdentifierWords(words: readonly string[]): string[] {
  if (words.length === 0) return [];
  return [...words.slice(0, -1), pluralizeIdentifierWord(words[words.length - 1])];
}

/**
 * The casing a name is written in, after {@link stripIdentifierDecorations}.
 * `undefined` when indeterminate: a single lowercase word (`row` fits snake and
 * camel alike), a mixed style, or an empty name. A single-letter capital is
 * `pascal`; an all-caps word of two or more letters is `screamingSnake`.
 */
export function detectIdentifierCasing(name: string): IdentifierCasing | undefined {
  const bare = stripIdentifierDecorations(name);
  if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(bare)) return undefined;
  const hasUpper = /[A-Z]/.test(bare);
  const hasLower = /[a-z]/.test(bare);
  const hasUnderscore = bare.includes("_");
  if (hasUpper && !hasLower) return bare.length === 1 ? "pascal" : "screamingSnake";
  if (!hasUpper) return hasUnderscore ? "snake" : undefined;
  if (hasUnderscore) return undefined;
  return /^[A-Z]/.test(bare) ? "pascal" : "camel";
}
