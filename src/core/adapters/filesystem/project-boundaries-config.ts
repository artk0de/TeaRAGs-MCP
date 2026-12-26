/**
 * Validation of `.tea-rags/boundaries.yml` into a `BoundaryPolicy`. Every
 * malformed declaration throws: one read leniently would switch its rule off
 * without a word.
 */

import type {
  BoundaryException,
  BoundaryLayer,
  BoundaryPermission,
  BoundaryPolicy,
} from "../../contracts/types/boundary-policy.js";
import { boundarySlicePattern } from "../../primitives/boundaries/index.js";
import { ProjectConfigError } from "./project-config-errors.js";
import { isMap, requireGlobs, requireText } from "./project-config-shape.js";

/** A JavaScript object lists such keys first, which would break declaration order. */
const DIGITS_ONLY = /^\d+$/;

/** picomatch reads it as "everything else", with or without `./` in front; `!(…)` is an extglob. */
const NEGATED_GLOB = /^(?:\.\/)*!(?!\()/;

const LAYER_CARVE_OUT =
  "to carve files out of a layer, declare a layer with the narrower glob above it — the first matching layer owns a file";
const EXCEPTION_CARVE_OUT = "name the files the exception covers";

/** `source` is the repo-relative path the rule set reports; `path` names the file in errors. */
export function parseBoundaryPolicy(path: string, source: string, document: Record<string, unknown>): BoundaryPolicy {
  if (document.version !== 1) throw new ProjectConfigError(path, "version: required, must be 1");
  requireKnownKeys(path, "", document, ["version", "layers", "exceptions"]);
  return {
    ruleSets: [
      { source, layers: parseLayers(path, document.layers), exceptions: parseExceptions(path, document.exceptions) },
    ],
  };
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
 * `/`-ended one selects no repo file, a negated one selects all the others.
 */
function requireSelectingGlob(path: string, field: string, glob: string, instead: string): void {
  const reject = (why: string): never => {
    throw new ProjectConfigError(path, `${field}: "${glob}" ${why}`);
  };
  if (glob.trim() === "" || glob.startsWith("/")) reject("is not a repo-relative glob");
  if (NEGATED_GLOB.test(glob)) reject(`is negated and would select every other file — ${instead}`);
  if (glob.endsWith("/")) reject(`matches no file — use "${glob.replace(/\/+$/, "")}/**"`);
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
