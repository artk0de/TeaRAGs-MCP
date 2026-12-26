/**
 * Validation of `.tea-rags/boundaries.yml` and of the per-domain
 * `.tea-rags/boundaries/<domain>.yml` files into `BoundaryRuleSet`s. Every
 * malformed declaration throws: one read leniently would switch its rule off
 * without a word.
 */

import type {
  BoundaryException,
  BoundaryLayer,
  BoundaryPermission,
  BoundaryRuleSet,
} from "../../contracts/types/boundary-policy.js";
import { boundaryGlobPattern, boundarySlicePattern } from "../../primitives/boundaries/index.js";
import { ProjectConfigError } from "./project-config-errors.js";
import { isMap, requireGlobs, requireText } from "./project-config-shape.js";

/** A JavaScript object lists such keys first, which would break declaration order. */
const DIGITS_ONLY = /^\d+$/;

/**
 * picomatch reads it as "everything else", with or without `./` in front; `!(…)`
 * is an extglob. Braces around one alternative are unwrapped before picomatch
 * sees the glob, so `{!a/**}` is a negation too.
 */
const NEGATED_GLOB = /^(?:\.\/|[{}])*!(?!\()/;

/** Unescaped braces without an alternative: they throw, vanish or match no file, by where they stand. */
const EMPTY_BRACES = /(?<!\\)\{[\s,]*\}/;

/** Before `(`, one of these makes an extglob such as `@(a|b)`; any other `( )` pair is a bare group. */
const EXTGLOB_PREFIX = /^[@!?+*]$/;

const LAYER_CARVE_OUT =
  "to carve files out of a layer, declare a layer with the narrower glob above it — the first matching layer owns a file";
const EXCEPTION_CARVE_OUT = "name the files the exception covers";

const PROJECT_FILE_KEYS = ["version", "layers", "exceptions"];
const DOMAIN_FILE_KEYS = ["version", "root", "layers", "exceptions"];

/** A `root` names one directory, so none of these may stand in it. */
const GLOB_CHARACTER = /[*?{}!|\\]/;

/**
 * Legal in a directory name (`app/(auth)`, `app/[id]`), yet a group or a class in
 * a glob: unescaped there, they select `app/auth` and `app/i` instead.
 */
const GLOB_GROUP_CHARACTER = /[()[\]]/g;

/** `source` is the repo-relative path the rule set reports; `path` names the file in errors. */
export function parseProjectRuleSet(path: string, source: string, document: Record<string, unknown>): BoundaryRuleSet {
  requireFileShape(path, document, PROJECT_FILE_KEYS);
  return { source, ...parseRules(path, document) };
}

/** As {@link parseProjectRuleSet}, plus a `root` that every layer glob and exception side lies under. */
export function parseDomainRuleSet(path: string, source: string, document: Record<string, unknown>): BoundaryRuleSet {
  requireFileShape(path, document, DOMAIN_FILE_KEYS);
  const root = requireRootDirectory(path, document.root);
  const rules = parseRules(path, document);
  for (const layer of rules.layers) {
    for (const glob of layer.paths) requireUnderRoot(path, `layers.${layer.name}.paths`, glob, root);
  }
  rules.exceptions.forEach(({ from, to }, index) => {
    requireUnderRoot(path, `exceptions[${index}].from`, from, root);
    requireUnderRoot(path, `exceptions[${index}].to`, to, root);
  });
  return { source, root, ...rules };
}

function requireFileShape(path: string, document: Record<string, unknown>, keys: readonly string[]): void {
  if (document.version !== 1) throw new ProjectConfigError(path, "version: required, must be 1");
  requireKnownKeys(path, "", document, keys);
}

function parseRules(path: string, document: Record<string, unknown>): Pick<BoundaryRuleSet, "layers" | "exceptions"> {
  return { layers: parseLayers(path, document.layers), exceptions: parseExceptions(path, document.exceptions) };
}

/** Repo-relative directory, returned without its one optional trailing slash. */
function requireRootDirectory(path: string, raw: unknown): string {
  const root = requireText(path, "root", raw).replace(/\/$/, "");
  const notADirectoryName = root.split("/").some((segment) => ["", ".", ".."].includes(segment));
  if (notADirectoryName || GLOB_CHARACTER.test(root)) {
    throw new ProjectConfigError(
      path,
      `root: "${String(raw)}" must be a repo-relative directory — no glob characters, "." or ".." segments`,
    );
  }
  return root;
}

/**
 * The proof is the glob's literal prefix — `root` with its parentheses and
 * brackets escaped — compared by whole segments. An alternation outside
 * parentheses would match beside that prefix.
 */
function requireUnderRoot(path: string, field: string, glob: string, root: string): void {
  const segments = glob.split("/");
  const spelledRoot = root.replace(GLOB_GROUP_CHARACTER, "\\$&");
  const rootSegments = spelledRoot.split("/");
  const prefixed =
    segments.length > rootSegments.length && rootSegments.every((segment, index) => segments[index] === segment);
  if (!prefixed || hasOpenAlternation(glob)) {
    const why =
      spelledRoot === root
        ? ""
        : "; ( ) [ ] are glob syntax, so each takes a backslash (YAML: unquoted or single-quoted)";
    throw new ProjectConfigError(
      path,
      `${field}: "${glob}" is not under root "${root}" — start it with '${spelledRoot}/'${why}`,
    );
  }
}

function hasOpenAlternation(glob: string): boolean {
  let rest = glob.replace(/\\./g, "");
  for (let previous = ""; previous !== rest; ) {
    previous = rest;
    rest = rest.replace(/\([^()]*\)/g, "");
  }
  return rest.includes("|");
}

function parseLayers(path: string, raw: unknown): BoundaryLayer[] {
  if (!isMap(raw) || Object.keys(raw).length === 0) {
    throw new ProjectConfigError(path, "layers: required, a non-empty map of name → layer");
  }
  const names = new Set(Object.keys(raw));
  return Object.entries(raw).map(([name, layer]) => parseLayer(path, name, layer, names));
}

function parseLayer(path: string, name: string, raw: unknown, names: ReadonlySet<string>): BoundaryLayer {
  const field = `layers.${name}`;
  if (DIGITS_ONLY.test(name)) {
    throw new ProjectConfigError(
      path,
      `${field}: a layer name must not be only digits — such keys lose their declaration order`,
    );
  }
  if (!isMap(raw)) throw new ProjectConfigError(path, `${field}: must be a map`);
  requireKnownKeys(path, `${field}.`, raw, ["paths", "isolated", "mayDependOn"]);
  const paths = requireGlobs(path, `${field}.paths`, raw.paths, true);
  for (const glob of paths) requireSelectingGlob(path, `${field}.paths`, glob, LAYER_CARVE_OUT);
  const isolated = parseFlag(path, `${field}.isolated`, raw.isolated);
  if (isolated) requireSlicedGlobs(path, `${field}.isolated`, paths);
  return {
    name,
    paths,
    ...(isolated ? { isolated: true as const } : {}),
    mayDependOn: parsePermissions(path, name, raw.mayDependOn, names),
  };
}

function requireSlicedGlobs(path: string, field: string, globs: readonly string[]): void {
  const unsliced = globs.find((glob) => boundarySlicePattern(glob) === undefined);
  if (unsliced !== undefined) {
    throw new ProjectConfigError(
      path,
      `${field}: every glob needs a \`*\` path segment outside braces and parentheses, "${unsliced}" has none`,
    );
  }
}

/** Edges inside one layer belong to `isolated`, so a layer never lists itself. */
function parsePermissions(path: string, layer: string, raw: unknown, names: ReadonlySet<string>): BoundaryPermission[] {
  const field = `layers.${layer}.mayDependOn`;
  if (!Array.isArray(raw)) throw new ProjectConfigError(path, `${field}: required, a list (may be empty)`);
  const listed = new Set<string>();
  return raw.map((item, index) => {
    const permission = parsePermission(path, `${field}[${index}]`, item);
    const target = permission.layer;
    if (!names.has(target)) throw new ProjectConfigError(path, `${field}: unknown layer "${target}"`);
    if (target === layer) {
      throw new ProjectConfigError(path, `${field}: a layer must not list itself — use isolated`);
    }
    if (listed.has(target)) throw new ProjectConfigError(path, `${field}: layer "${target}" is listed twice`);
    listed.add(target);
    return permission;
  });
}

function parsePermission(path: string, field: string, raw: unknown): BoundaryPermission {
  if (typeof raw === "string") return { layer: raw };
  if (!isMap(raw)) throw new ProjectConfigError(path, `${field}: must be a layer name or { layer, typeOnly }`);
  requireKnownKeys(path, `${field}.`, raw, ["layer", "typeOnly"]);
  const layer = requireText(path, `${field}.layer`, raw.layer);
  return parseFlag(path, `${field}.typeOnly`, raw.typeOnly) ? { layer, typeOnly: true } : { layer };
}

function parseExceptions(path: string, raw: unknown): BoundaryException[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) throw new ProjectConfigError(path, "exceptions: must be a list");
  return raw.map((item, index) => {
    const field = `exceptions[${index}]`;
    if (!isMap(item)) throw new ProjectConfigError(path, `${field}: must be a map`);
    requireKnownKeys(path, `${field}.`, item, ["from", "to", "reason"]);
    const from = requireText(path, `${field}.from`, item.from);
    const to = requireText(path, `${field}.to`, item.to);
    requireSelectingGlob(path, `${field}.from`, from, EXCEPTION_CARVE_OUT);
    requireSelectingGlob(path, `${field}.to`, to, EXCEPTION_CARVE_OUT);
    return { from, to, reason: requireText(path, `${field}.reason`, item.reason) };
  });
}

/**
 * A glob must select the files its author means: a blank, `/`-rooted or
 * `/`-ended one selects no repo file, a negated one selects all the others, and
 * `(auth)` or `[id]` selects `auth` or `i` instead of the directory so named.
 * The policy is compiled far from the file, so a glob that does not compile is
 * reported here, under its key.
 */
function requireSelectingGlob(path: string, field: string, glob: string, instead: string): void {
  const reject = (why: string): never => {
    throw new ProjectConfigError(path, `${field}: "${glob}" ${why}`);
  };
  if (glob.trim() === "" || glob.startsWith("/")) reject("is not a repo-relative glob");
  if (NEGATED_GLOB.test(glob)) reject(`is negated and would select every other file — ${instead}`);
  if (EMPTY_BRACES.test(glob)) reject("has braces with nothing in them — name the alternatives, {a,b}, or drop them");
  if (glob.endsWith("/")) reject(`matches no file — use "${glob.replace(/\/+$/, "")}/**"`);
  const bare = findBareGroupCharacters(glob);
  if (bare.size > 0) {
    const escaped = Array.from(glob, (character, at) => (bare.has(at) ? `\\${character}` : character)).join("");
    const meant = new Set([...bare].map((at) => glob[at]));
    const braces = meant.has("[") || meant.has("|") ? "; alternatives are written with braces, {a,b}" : "";
    const extglob = meant.has("|") ? ", or as @(a|b)" : "";
    reject(
      `has unescaped ( ) or [ ], which are glob syntax, not part of a name — to name them, write ` +
        `'${escaped.replaceAll("'", "''")}' with each backslash (YAML: unquoted or single-quoted)${braces}${extglob}`,
    );
  }
  try {
    boundaryGlobPattern(glob);
  } catch (error) {
    reject(`is not a valid glob — ${error instanceof Error ? error.message : String(error)}`);
  }
}

/**
 * Indexes of the characters to escape for a name: unescaped `[ ]` pairs, unescaped
 * `( )` pairs that are not extglobs, a lone `(` or `)` (the glob then selects
 * nothing), and each `|` such a group would leave open as an alternation.
 */
function findBareGroupCharacters(glob: string): Set<number> {
  const found = new Set<number>();
  const openBrackets: number[] = [];
  const openParentheses: { at: number; isExtglob: boolean; pipes: number[] }[] = [];
  const pipes: number[] = [];
  const escape = (positions: readonly number[]): void => {
    for (const position of positions) found.add(position);
  };
  /** A lone `!(` needs its `!` escaped too: `!\\(` at the start negates the glob. */
  const escapeLoneOpening = (open: { at: number; pipes: number[] }): void => {
    escape([open.at, ...open.pipes, ...(glob[open.at - 1] === "!" ? [open.at - 1] : [])]);
  };
  let prefix = "";
  for (let at = 0; at < glob.length; at += 1) {
    const character = glob[at];
    if (character === "\\") {
      at += 1;
      prefix = "";
      continue;
    }
    if (character === "[") openBrackets.push(at);
    else if (character === "]") {
      const open = openBrackets.pop();
      if (open !== undefined) escape([open, at, ...pipes.filter((pipe) => pipe > open)]);
    } else if (character === "(") {
      openParentheses.push({ at, isExtglob: EXTGLOB_PREFIX.test(prefix), pipes: [] });
    } else if (character === ")") {
      const open = openParentheses.pop();
      if (open === undefined) found.add(at);
      else if (!open.isExtglob) escape([open.at, at, ...open.pipes]);
    } else if (character === "|") {
      pipes.push(at);
      openParentheses.at(-1)?.pipes.push(at);
    }
    prefix = character;
  }
  openParentheses.forEach(escapeLoneOpening);
  return found;
}

function parseFlag(path: string, field: string, raw: unknown): boolean {
  if (raw === undefined) return false;
  if (typeof raw !== "boolean") throw new ProjectConfigError(path, `${field}: must be true or false`);
  return raw;
}

/** `prefix` is the dotted path of `map`, empty at the top level. */
function requireKnownKeys(path: string, prefix: string, map: Record<string, unknown>, known: readonly string[]): void {
  const unknownKey = Object.keys(map).find((key) => !known.includes(key));
  if (unknownKey !== undefined) {
    throw new ProjectConfigError(path, `${prefix}${unknownKey}: unknown key — expected ${known.join(", ")}`);
  }
}
