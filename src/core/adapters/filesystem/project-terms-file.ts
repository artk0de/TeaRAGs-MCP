/**
 * Parses and validates `<root>/.tea-rags/terms.yml`, the owner-declared
 * vocabulary (bd tea-rags-mcp-in1yu.1). Unknown keys of an entry are ignored;
 * an unknown section is refused.
 */

import { parse } from "yaml";

import type { ProjectTerm, ProjectTermCategory } from "../../contracts/types/project-terms.js";
import { isSamePhrase, splitTextWords } from "../../primitives/terms/index.js";
import { ProjectTermsError } from "./project-config-errors.js";

const CATEGORIES: readonly ProjectTermCategory[] = ["business", "technical", "misc"];
const MAX_PHRASE_WORDS = 4;
const MAX_MEANS_CHARACTERS = 160;

/** An entry with the field path a refusal names, e.g. `technical[2]`. */
interface LocatedTerm {
  at: string;
  term: ProjectTerm;
}

type Refuse = (field: string, reason: string) => never;

const isMap = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const isAbsent = (value: unknown): value is null | undefined => value === undefined || value === null;

function requireText(refuse: Refuse, field: string, value: unknown): string {
  if (isAbsent(value)) return refuse(field, "required");
  if (typeof value !== "string" || value.trim() === "") return refuse(field, "must be a non-empty string");
  return value.trim();
}

/** Words are the matcher's: snake, kebab and camel boundaries count, and a phrase without any matches nothing. */
function requirePhrase(refuse: Refuse, field: string, value: unknown): string {
  const phrase = requireText(refuse, field, value);
  const { length } = splitTextWords(phrase);
  if (length === 0 || length > MAX_PHRASE_WORDS) {
    return refuse(field, `must be 1 to ${MAX_PHRASE_WORDS} words of Latin letters and digits`);
  }
  return phrase;
}

function requireMeans(refuse: Refuse, field: string, value: unknown): string {
  const means = requireText(refuse, field, value);
  if (means.includes("\n")) return refuse(field, "must be one line");
  if (means.length > MAX_MEANS_CHARACTERS) return refuse(field, `must be at most ${MAX_MEANS_CHARACTERS} characters`);
  return means;
}

function optionalList(refuse: Refuse, field: string, value: unknown): unknown[] {
  if (isAbsent(value)) return [];
  return Array.isArray(value) ? value : refuse(field, "must be a list");
}

function parseEntry(refuse: Refuse, category: ProjectTermCategory, at: string, raw: unknown): ProjectTerm {
  if (!isMap(raw)) return refuse(at, "must be a map");
  const phrases = (key: "aliases" | "avoid"): string[] =>
    optionalList(refuse, `${at}.${key}`, raw[key]).map((value, i) =>
      requirePhrase(refuse, `${at}.${key}[${i}]`, value),
    );
  const term = requirePhrase(refuse, `${at}.term`, raw.term);
  const means = requireMeans(refuse, `${at}.means`, raw.means);
  const aliases = phrases("aliases");
  if (category === "misc" && !isAbsent(raw.avoid)) {
    refuse(`${at}.avoid`, "not allowed in misc, never offered by naming");
  }
  const avoid = phrases("avoid");
  const paths = optionalList(refuse, `${at}.paths`, raw.paths).map((value, i) =>
    requireText(refuse, `${at}.paths[${i}]`, value),
  );
  if (!isAbsent(raw.paths) && avoid.length === 0) refuse(`${at}.paths`, "not allowed without avoid, which it scopes");
  return { category, term, means, aliases, avoid, paths };
}

/** One phrase names one entry: no term or alias of two, and no `avoid` that is a term or the entry's own alias. */
function assertPhrasesUnambiguous(refuse: Refuse, entries: readonly LocatedTerm[]): void {
  const declared: { phrase: string; at: string }[] = [];
  for (const { at, term } of entries) {
    const own = [
      { field: `${at}.term`, phrase: term.term },
      ...term.aliases.map((phrase, i) => ({ field: `${at}.aliases[${i}]`, phrase })),
    ];
    for (const { field, phrase } of own) {
      const earlier = declared.find((other) => other.at !== at && isSamePhrase(other.phrase, phrase));
      if (earlier !== undefined) refuse(field, `"${phrase}" is already declared by ${earlier.at}`);
      declared.push({ phrase, at });
    }
  }
  for (const { at, term } of entries) {
    term.avoid.forEach((phrase, i) => {
      const field = `${at}.avoid[${i}]`;
      const named = entries.find((other) => isSamePhrase(other.term.term, phrase));
      if (named !== undefined) refuse(field, `"${phrase}" is the term of ${named.at}`);
      if (term.aliases.some((alias) => isSamePhrase(alias, phrase))) {
        refuse(field, `"${phrase}" is also an alias of this entry`);
      }
    });
  }
}

/** The terms of the file at `path`, whose content is `text`. Throws `ProjectTermsError`. */
export function parseProjectTerms(text: string, path: string): ProjectTerm[] {
  const refuse: Refuse = (field, reason) => {
    throw new ProjectTermsError(path, field, reason);
  };
  let document: unknown;
  try {
    document = parse(text);
  } catch (error) {
    refuse("file", `invalid YAML — ${error instanceof Error ? error.message : String(error)}`);
  }
  if (isAbsent(document)) return [];
  if (!isMap(document)) return refuse("file", "top level must be a map");
  const unknownSection = Object.keys(document).find((key) => !CATEGORIES.some((category) => category === key));
  if (unknownSection !== undefined) refuse(unknownSection, `unknown section, one of ${CATEGORIES.join(" | ")}`);

  const entries = CATEGORIES.flatMap((category) =>
    optionalList(refuse, category, document[category]).map((raw, i): LocatedTerm => {
      const at = `${category}[${i}]`;
      return { at, term: parseEntry(refuse, category, at, raw) };
    }),
  );
  assertPhrasesUnambiguous(refuse, entries);
  return entries.map(({ term }) => term);
}
