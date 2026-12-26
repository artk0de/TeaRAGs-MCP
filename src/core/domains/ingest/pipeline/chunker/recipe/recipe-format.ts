/**
 * The recipe file format (bd tea-rags-mcp-hyp8y): one markdown file whose YAML
 * frontmatter is a project rule keyed by the situation it applies to. Pure —
 * text in, payload or `RecipeFormatError` out — so ingest and the CLI judge a
 * file by the same rules.
 */

import { parse } from "yaml";

import type {
  RecipeMode,
  RecipePayload,
  RecipeTrigger,
  RecipeTriggerPattern,
} from "../../../../../contracts/types/recipe.js";
import { FULL_TEXT_MAX_CHARS, FULL_TEXT_MAX_LINES } from "../../../../../contracts/types/symbol-batch.js";
import { RecipeFormatError } from "../../../errors/index.js";
import { findTriggerPatternDefect } from "./trigger-pattern.js";

export interface ParsedRecipe {
  payload: RecipePayload;
  /** The `when` lines, then `what`, one per line; `when_on_review` stays out, so adding it moves no score. */
  embeddingText: string;
}

/** Of `when` and of `when_on_review` alike. */
const CONDITION_MAX_LINES = 5;
/** A shorter literal turns up in nearly any diff. */
const TRIGGER_MIN_LENGTH = 3;
const WHOLE_PROJECT = "**";
const LIST_OF_STRINGS = "must be a list of strings; quote an entry YAML reads as another type";

/** From a fence on the first line up to the nearest line that is a fence again. */
const FRONTMATTER = /^---[ \t]*\r?\n((?:[\s\S]*?\r?\n)??)---[ \t]*(?:\r?\n|$)/;

/** Parses and validates one recipe file; throws `RecipeFormatError` on the first broken rule. */
export function parseRecipe(source: string, relativePath: string): ParsedRecipe {
  assertRecipeSize(source, relativePath);
  const frontmatter = new RecipeFrontmatter(relativePath, parseFrontmatter(source, relativePath));

  const whenOnReview =
    frontmatter.value("when_on_review") === undefined ? undefined : readConditions(frontmatter, "when_on_review");
  const when = readWhen(frontmatter, whenOnReview !== undefined);
  const what = frontmatter.singleLine("what", frontmatter.requiredText("what"));
  const triggers = readTriggers(frontmatter);
  const check = frontmatter.optionalText("check");
  if (check !== undefined && triggers.length === 0) {
    throw frontmatter.invalid("check", "is allowed only together with triggers");
  }

  const mode = readMode(frontmatter);

  return {
    payload: {
      when,
      ...(whenOnReview !== undefined && { whenOnReview }),
      what,
      triggers,
      ...(check !== undefined && { check }),
      tags: readTags(frontmatter),
      ...(mode !== undefined && { mode }),
      paths: readPaths(frontmatter),
    },
    embeddingText: [...when, what].join("\n"),
  };
}

/** `Rate Limit`, `rate-limit` and `rateLimit` → `rate_limit`; `""` when the tag has no letter or digit. */
export function normalizeRecipeTag(tag: string): string {
  return tag
    .replace(/(\p{Lu}+)(\p{Lu}\p{Ll})/gu, "$1_$2")
    .replace(/([\p{Ll}\p{N}])(\p{Lu})/gu, "$1_$2")
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, "_")
    .replace(/^_|_$/g, "")
    .toLowerCase();
}

/** The parsed frontmatter map, read key by key; every mismatch names its key. */
class RecipeFrontmatter {
  constructor(
    private readonly relativePath: string,
    private readonly values: Readonly<Record<string, unknown>>,
  ) {}

  value(field: string): unknown {
    return this.values[field];
  }

  invalid(field: string, reason: string): RecipeFormatError {
    return new RecipeFormatError(this.relativePath, field, reason);
  }

  requiredText(field: string): string {
    this.assertPresent(field);
    return this.text(field, this.values[field]);
  }

  optionalText(field: string): string | undefined {
    const value = this.values[field];
    return value === undefined ? undefined : this.text(field, value);
  }

  requiredList(field: string): string[] {
    this.assertPresent(field);
    return this.nonEmptyList(field);
  }

  /** A list of strings that may be empty; absent reads as empty. */
  list(field: string): string[] {
    return this.entries(field).map((entry) => this.listedText(field, entry));
  }

  /** The entries of a list, whatever they are; absent reads as empty. */
  entries(field: string): unknown[] {
    const declared = this.values[field];
    const value = declared === undefined ? [] : declared;
    if (!Array.isArray(value)) throw this.invalid(field, LIST_OF_STRINGS);
    return value;
  }

  listedText(field: string, entry: unknown): string {
    if (typeof entry !== "string") throw this.invalid(field, LIST_OF_STRINGS);
    if (entry.trim() === "") throw this.invalid(field, "has an empty entry");
    return entry;
  }

  nonEmptyList(field: string): string[] {
    const entries = this.list(field);
    if (entries.length === 0) throw this.invalid(field, "must not be empty");
    return entries;
  }

  singleLine(field: string, text: string): string {
    const trimmed = text.trim();
    if (/[\r\n]/.test(trimmed)) throw this.invalid(field, "must fit on one line after YAML folding");
    return trimmed;
  }

  private assertPresent(field: string): void {
    if (this.values[field] === undefined || this.values[field] === null) throw this.invalid(field, "is required");
  }

  private text(field: string, value: unknown): string {
    if (typeof value !== "string") throw this.invalid(field, "must be a string");
    if (value.trim() === "") throw this.invalid(field, "must not be empty");
    return value;
  }
}

/** A recipe is read whole in one call, so it stays inside both of `find_symbol`'s full-text limits. */
function assertRecipeSize(source: string, relativePath: string): void {
  const lineCount = countLines(source);
  if (lineCount > FULL_TEXT_MAX_LINES) {
    throw new RecipeFormatError(relativePath, "file", `has ${lineCount} lines, at most ${FULL_TEXT_MAX_LINES} allowed`);
  }
  if (source.length > FULL_TEXT_MAX_CHARS) {
    throw new RecipeFormatError(
      relativePath,
      "file",
      `has ${source.length} characters, at most ${FULL_TEXT_MAX_CHARS} allowed`,
    );
  }
}

/** Lines as `find_symbol` counts them: a trailing newline ends the last line rather than opening one. */
function countLines(text: string): number {
  const breaks = text.split("\n").length - 1;
  return text === "" || text.endsWith("\n") ? breaks : breaks + 1;
}

function parseFrontmatter(source: string, relativePath: string): Record<string, unknown> {
  const yaml = FRONTMATTER.exec(source)?.[1];
  if (yaml === undefined) {
    throw new RecipeFormatError(relativePath, "frontmatter", "is missing: the file must open with a `---` block");
  }
  let parsed: unknown;
  try {
    // The newline stands in for the opening fence, so YAML reports line numbers of the file.
    parsed = parse(`\n${yaml}`);
  } catch (error) {
    const cause = error instanceof Error ? error : new Error(String(error));
    const summary = cause.message.split("\n")[0].replace(/:$/, "");
    throw new RecipeFormatError(relativePath, "frontmatter", `is not valid YAML: ${summary}`, cause);
  }
  if (parsed === null) return {};
  if (typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new RecipeFormatError(relativePath, "frontmatter", "must be a map of fields");
  }
  return parsed as Record<string, unknown>;
}

/** `[]` only for a review-only recipe, which leaves the key out; a `when` declared empty is an error either way. */
function readWhen(frontmatter: RecipeFrontmatter, hasReviewConditions: boolean): string[] {
  if (frontmatter.value("when") !== undefined) return readConditions(frontmatter, "when");
  if (!hasReviewConditions) throw frontmatter.invalid("when", "or when_on_review is required");
  return [];
}

function readConditions(frontmatter: RecipeFrontmatter, field: "when" | "when_on_review"): string[] {
  const lines = frontmatter.requiredList(field);
  if (lines.length > CONDITION_MAX_LINES) {
    throw frontmatter.invalid(field, `has ${lines.length} lines, at most ${CONDITION_MAX_LINES} allowed`);
  }
  return lines.map((line) => frontmatter.singleLine(field, line));
}

function readTriggers(frontmatter: RecipeFrontmatter): RecipeTrigger[] {
  return frontmatter
    .entries("triggers")
    .map((entry) =>
      typeof entry === "object" && entry !== null
        ? readTriggerPattern(frontmatter, entry)
        : readTriggerLiteral(frontmatter, entry),
    );
}

function readTriggerLiteral(frontmatter: RecipeFrontmatter, entry: unknown): string {
  const literal = frontmatter.listedText("triggers", entry);
  if (literal.length < TRIGGER_MIN_LENGTH) {
    throw frontmatter.invalid("triggers", `entry "${literal}" is shorter than ${TRIGGER_MIN_LENGTH} characters`);
  }
  return literal;
}

/** `- regex: '<pattern>'`; any other key would be a wish the matcher does not know. */
function readTriggerPattern(frontmatter: RecipeFrontmatter, entry: object): RecipeTriggerPattern {
  if (Object.keys(entry).join() !== "regex") {
    throw frontmatter.invalid("triggers", "a mapping in the list must hold the single key `regex`");
  }
  const { regex } = entry as { regex: unknown };
  if (typeof regex !== "string") throw frontmatter.invalid("triggers", "`regex` must be a string");
  const defect = findTriggerPatternDefect(regex);
  if (defect !== undefined) throw frontmatter.invalid("triggers", `pattern "${regex}" ${defect}`);
  return { regex };
}

function readTags(frontmatter: RecipeFrontmatter): string[] {
  const tags = frontmatter.list("tags").map((tag) => {
    const normalized = normalizeRecipeTag(tag);
    if (normalized === "") throw frontmatter.invalid("tags", `entry "${tag}" has no letter or digit`);
    return normalized;
  });
  return [...new Set(tags)];
}

/** `all`, the default, restricts nothing and reads as undefined. */
function readMode(frontmatter: RecipeFrontmatter): RecipeMode | undefined {
  const mode = frontmatter.value("mode");
  if (mode === undefined || mode === "all") return undefined;
  if (mode !== "create" && mode !== "edit") throw frontmatter.invalid("mode", "must be create, edit or all");
  return mode;
}

/** Where the file lies says nothing: a recipe without `paths` covers the whole project. */
function readPaths(frontmatter: RecipeFrontmatter): string[] {
  return frontmatter.value("paths") === undefined ? [WHOLE_PROJECT] : frontmatter.nonEmptyList("paths");
}
