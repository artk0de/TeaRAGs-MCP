/**
 * Words of an identifier or a text, and the English number of a word. Shared by
 * the naming lexicon and declared-phrase matching; I/O-free.
 */

/** Leading sigils that mark an identifier's storage, not its name: `@@`, `@`, `$`, `self.`. */
const LEADING_SIGIL = /^(?:@@|@|\$|self\.)/;
/** Trailing predicate / bang markers: `valid?`, `save!`. */
const TRAILING_MARKER = /[!?]+$/;
/** One word: an acronym run, a (capitalised) lowercase run, or digits; trailing digits stay on the word. */
const WORD = /[A-Z]+(?![a-z])[0-9]*|[A-Z]?[a-z]+[0-9]*|[0-9]+/g;

/** Strips leading sigils and trailing `!` / `?` — they are not part of the name's words or casing. */
export function stripIdentifierDecorations(name: string): string {
  return name.replace(LEADING_SIGIL, "").replace(TRAILING_MARKER, "");
}

/**
 * Splits an identifier into lowercased words across snake, camel, Pascal and
 * SCREAMING styles and the `::` / `#` / `.` separators, after
 * {@link stripIdentifierDecorations}.
 */
export function splitIdentifierWords(identifier: string): string[] {
  return splitTextWords(stripIdentifierDecorations(identifier));
}

/**
 * The same split for running text: nothing is stripped first, since every sigil
 * and marker is a separator here and `self.` is a word someone wrote.
 */
export function splitTextWords(text: string): string[] {
  const words: string[] = [];
  for (const piece of text.split(/[^A-Za-z0-9]+/)) {
    for (const match of piece.matchAll(WORD)) words.push(match[0].toLowerCase());
  }
  return words;
}

/**
 * Regular English plural of a lowercase word: `-ies` after a consonant `y`,
 * `-es` after `s x z ch sh`, else `-s`. Irregular plurals are not modelled.
 */
export function pluralizeIdentifierWord(word: string): string {
  if (/[^aeiou]y$/.test(word)) return `${word.slice(0, -1)}ies`;
  if (/(?:s|x|z|ch|sh)$/.test(word)) return `${word}es`;
  return `${word}s`;
}

/**
 * Inverse of {@link pluralizeIdentifierWord} for regular plurals. Words ending in
 * `ss`, `us`, `is`, and words of ≤ 3 letters, are left alone (`status`,
 * `process`, `analysis`).
 */
export function singularizeIdentifierWord(word: string): string {
  if (word.length <= 3) return word;
  if (/[^aeiou]ies$/.test(word)) return `${word.slice(0, -3)}y`;
  if (/(?:ss|us|x|z|ch|sh)es$/.test(word)) return word.slice(0, -2);
  if (/(?:ss|us|is)$/.test(word)) return word;
  if (word.endsWith("s")) return word.slice(0, -1);
  return word;
}
