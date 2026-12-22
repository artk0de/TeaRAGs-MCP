/**
 * The recipe file format (bd tea-rags-mcp-hyp8y): one markdown file whose YAML
 * frontmatter is a project rule keyed by the situation it applies to. Pure —
 * text in, payload or `RecipeFormatError` out — so ingest and the CLI judge a
 * file by the same rules.
 */

import { parse } from "yaml";

import type { RecipePayload, RecipeStrength } from "../../../../../contracts/types/recipe.js";
import { FULL_TEXT_MAX_CHARS, FULL_TEXT_MAX_LINES } from "../../../../../contracts/types/symbol-batch.js";
import { RecipeFormatError } from "../../../errors/index.js";

export interface ParsedRecipe {
  payload: RecipePayload;
  /** The `when` lines, then `what`, one per line. */
  embeddingText: string;
}

const WHEN_MAX_LINES = 5;
/** A shorter literal turns up in nearly any diff. */
const TRIGGER_MIN_LENGTH = 3;
const RECIPES_DIRECTORY = "recipes";

/** From a fence on the first line up to the nearest line that is a fence again. */
const FRONTMATTER = /^---[ \t]*\r?\n((?:[\s\S]*?\r?\n)??)---[ \t]*(?:\r?\n|$)/;
const GLOB_SYNTAX = /[\\*?!()[\]{}]/g;

/** Parses and validates one recipe file; throws `RecipeFormatError` on the first broken rule. */
export function parseRecipe(source: string, relativePath: string): ParsedRecipe {
  assertRecipeSize(source, relativePath);
  const frontmatter = new RecipeFrontmatter(relativePath, parseFrontmatter(source, relativePath));

  const when = readWhen(frontmatter);
  const what = frontmatter.singleLine("what", frontmatter.requiredText("what"));
  const triggers = readTriggers(frontmatter);
  const check = frontmatter.optionalText("check");
  if (check !== undefined && triggers.length === 0) {
    throw frontmatter.invalid("check", "is allowed only together with triggers");
  }

  return {
    payload: {
      when,
      what,
      triggers,
      ...(check !== undefined && { check }),
      tags: readTags(frontmatter),
      strength: readStrength(frontmatter),
      paths: readPaths(frontmatter, relativePath),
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

  /** A list that may be empty; absent reads as empty. */
  list(field: string): string[] {
    const declared = this.values[field];
    const value = declared === undefined ? [] : declared;
    if (!Array.isArray(value) || !value.every((entry) => typeof entry === "string")) {
      throw this.invalid(field, "must be a list of strings; quote an entry YAML reads as another type");
    }
    if (value.some((entry) => entry.trim() === "")) throw this.invalid(field, "has an empty entry");
    return value;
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

function readWhen(frontmatter: RecipeFrontmatter): string[] {
  const when = frontmatter.requiredList("when");
  if (when.length > WHEN_MAX_LINES) {
    throw frontmatter.invalid("when", `has ${when.length} lines, at most ${WHEN_MAX_LINES} allowed`);
  }
  return when.map((line) => frontmatter.singleLine("when", line));
}

function readTriggers(frontmatter: RecipeFrontmatter): string[] {
  const triggers = frontmatter.list("triggers");
  const tooShort = triggers.find((trigger) => trigger.length < TRIGGER_MIN_LENGTH);
  if (tooShort !== undefined) {
    throw frontmatter.invalid("triggers", `entry "${tooShort}" is shorter than ${TRIGGER_MIN_LENGTH} characters`);
  }
  return triggers;
}

function readTags(frontmatter: RecipeFrontmatter): string[] {
  const tags = frontmatter.list("tags").map((tag) => {
    const normalized = normalizeRecipeTag(tag);
    if (normalized === "") throw frontmatter.invalid("tags", `entry "${tag}" has no letter or digit`);
    return normalized;
  });
  return [...new Set(tags)];
}

function readStrength(frontmatter: RecipeFrontmatter): RecipeStrength {
  const strength = frontmatter.value("strength");
  if (strength === undefined) return "should";
  if (strength !== "must" && strength !== "should") throw frontmatter.invalid("strength", "must be must or should");
  return strength;
}

function readPaths(frontmatter: RecipeFrontmatter, relativePath: string): string[] {
  return frontmatter.value("paths") === undefined
    ? [deriveRecipeArea(relativePath)]
    : frontmatter.nonEmptyList("paths");
}

/**
 * The subtree of the directory holding the nearest `recipes/` directory. A file
 * under no `recipes/` directory, reachable through a custom `include`, covers
 * the whole project. The directory is a literal path, so its glob syntax
 * (`app/[id]`) is escaped.
 */
function deriveRecipeArea(relativePath: string): string {
  const directories = relativePath.split("/").slice(0, -1);
  const owner = directories.slice(0, Math.max(0, directories.lastIndexOf(RECIPES_DIRECTORY)));
  return [...owner.map((directory) => directory.replace(GLOB_SYNTAX, "\\$&")), "**"].join("/");
}
