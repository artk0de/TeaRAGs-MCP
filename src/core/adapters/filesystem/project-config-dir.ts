/**
 * Reader of the project config directory `<root>/.tea-rags/` (bd tea-rags-mcp-fl2q.1.1).
 *
 * Each config file `<name>.yml` is committed; `<name>.local.yml` is the
 * uncommitted overlay merged over it. `env` of `config.yml` accepts registry
 * env keys only — canonical or deprecated alias, stored under the canonical
 * spelling — and never a secret.
 */

import { existsSync, lstatSync, readdirSync, readFileSync, statSync, type Stats } from "node:fs";
import { join } from "node:path";

import { parse } from "yaml";

import {
  EMBEDDING_ENDPOINT_SPELLINGS,
  isLlamaServerManagedMarkerValue,
  layerDeclaresUnmanagedBinding,
  layerEmbeddingEndpointKey,
  layerSetsLlamaServerMarker,
  LLAMA_SERVER_MANAGED_KEY,
  llamaServerMarkerLayerConflict,
} from "../../contracts/llama-server-marker.js";
import { REGISTRY_ENV_GROUPS } from "../../contracts/registry-env-groups.js";
import type { BoundaryPolicy, BoundaryRuleSet } from "../../contracts/types/boundary-policy.js";
import type { CollectionScope } from "../../contracts/types/collection-route.js";
import {
  COLLECTION_CONTENT_TYPES,
  DEFAULT_MAIN_COLLECTION_DESCRIPTION,
  DEFAULT_RECIPES_INCLUDE,
  MAIN_COLLECTION_NAME,
  type CollectionContentType,
  type CollectionDeclaration,
  type CollectionsConfig,
  type ProjectConfigDocDrift,
  type ProjectConfigEnv,
  type ProjectConfigSource,
} from "../../contracts/types/project-config.js";
import type { ProjectTerm } from "../../contracts/types/project-terms.js";
import { childScopeAmong } from "../../primitives/paths/index.js";
import { mainCheckoutCounterpartOf } from "../vcs/index.js";
import { parseDomainRuleSet, parseProjectRuleSet } from "./project-boundaries-config.js";
import { ProjectConfigError } from "./project-config-errors.js";
import { isMap, requireGlobs, requireText } from "./project-config-shape.js";
import { parseProjectTerms } from "./project-terms-file.js";

export const PROJECT_CONFIG_DIR_NAME = ".tea-rags";

/** Boundaries under review: `boundaries import` writes the file, and only `boundaries check --draft` judges by it. */
export const BOUNDARY_DRAFT_FILE = `${PROJECT_CONFIG_DIR_NAME}/boundaries.draft.yml`;

export type ProjectConfigFileName = "config" | "collections" | "boundaries" | "terms";

/** File access seam; `null` = the file is absent. */
export interface ProjectConfigDirFs {
  readFile: (path: string) => string | null;
  /**
   * The entries of a directory; `null` = the directory is absent, and anything
   * else standing at the path throws `ProjectConfigError`. Only
   * {@link ProjectConfigDir#readBoundaries} lists one: a seam without it reads
   * no per-domain boundary files.
   */
  listDir?: (path: string) => ProjectConfigDirEntry[] | null;
  /** Whether a symlink stands at `path`, whatever it leads to. */
  isSymbolicLink?: (path: string) => boolean;
}

export interface ProjectConfigDirEntry {
  name: string;
  isDirectory: boolean;
}

const BROKEN_SYMLINK = "is a symlink that leads nowhere or loops — fix or remove it";

const nodeFs: ProjectConfigDirFs = {
  readFile: (path) => (existsSync(path) ? readFileSync(path, "utf-8") : null),
  listDir: (path) => {
    const stats = statFollowingLinks(path);
    if (stats === undefined) {
      if (!isSymbolicLink(path)) return null;
      throw new ProjectConfigError(path, BROKEN_SYMLINK);
    }
    if (!stats.isDirectory()) throw new ProjectConfigError(path, "a directory is expected, not a file");
    return readdirSync(path).map((name) => ({
      name,
      isDirectory: statSync(join(path, name), { throwIfNoEntry: false })?.isDirectory() === true,
    }));
  },
  isSymbolicLink,
};

/** `undefined` = no target is reached: nothing there, or a symlink that dangles or loops. */
function statFollowingLinks(path: string): Stats | undefined {
  try {
    return statSync(path, { throwIfNoEntry: false });
  } catch (error) {
    if (errorCodeOf(error) === "ELOOP") return undefined;
    throw error;
  }
}

function isSymbolicLink(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch (error) {
    // ENOTDIR: a parent is a file, so nothing is at `path`.
    if (["ENOENT", "ENOTDIR"].includes(errorCodeOf(error))) return false;
    throw error;
  }
}

const errorCodeOf = (error: unknown): string => (error as NodeJS.ErrnoException).code ?? "";

/** spelling → canonical, derived from the one contract table. */
const CANONICAL_BY_SPELLING: ReadonlyMap<string, string> = new Map(
  REGISTRY_ENV_GROUPS.flatMap((group) =>
    [group.canonical, ...group.aliases].map((spelling) => [spelling, group.canonical] as const),
  ),
);

const isSecret = (key: string): boolean => key.endsWith("_API_KEY");

const isEnvScalar = (value: unknown): value is string | number | boolean =>
  typeof value === "string" || typeof value === "number" || typeof value === "boolean";

const COLLECTION_NAME = /^[a-z0-9-]{1,32}$/;

export class ProjectConfigDir {
  readonly dir: string;

  constructor(
    private readonly root: string,
    private readonly fs: ProjectConfigDirFs = nodeFs,
  ) {
    this.dir = join(root, PROJECT_CONFIG_DIR_NAME);
  }

  pathOf(name: ProjectConfigFileName, local = false): string {
    return join(this.dir, local ? `${name}.local.yml` : `${name}.yml`);
  }

  /** base ⊕ local: nested maps merge key by key; scalars and lists in local replace. `{}` when both absent. */
  read(name: ProjectConfigFileName): Record<string, unknown> {
    return mergeConfig(this.parseFile(this.pathOf(name)), this.parseFile(this.pathOf(name, true)));
  }

  /** `env` of config.yml ⊕ config.local.yml, validated. Empty env when absent. Throws `ProjectConfigError`. */
  readEnv(): ProjectConfigEnv {
    const out: ProjectConfigEnv = { env: {}, sourceOf: {} };
    for (const local of [false, true]) {
      const path = this.pathOf("config", local);
      const source: ProjectConfigSource = local ? "config.local.yml" : "config.yml";
      const raw = this.parseFile(path).env;
      if (raw === undefined) continue;
      const layer = this.validateEnvMap(path, raw);
      // config.local.yml sits above config.yml: the binding it names replaces
      // the one below instead of meeting it as a same-layer conflict.
      for (const key of embeddingBindingKeysOutranked(layer)) {
        delete out.env[key];
        delete out.sourceOf[key];
      }
      for (const [canonical, value] of Object.entries(layer)) {
        out.env[canonical] = value;
        out.sourceOf[canonical] = source;
      }
    }
    return out;
  }

  /**
   * Sub-collection declarations of collections.yml ⊕ collections.local.yml,
   * validated: committed ones first, then those only the local file declares.
   * Throws `ProjectConfigError`.
   */
  readCollections(): CollectionsConfig {
    const path = this.pathOf("collections");
    const localPath = this.localCollectionsPath();
    const base = this.parseFile(path);
    const local = this.parseFile(localPath);
    const committed = new Set(isMap(base.collections) ? Object.keys(base.collections) : []);
    this.assertLocalOverridesOnly(localPath, local, committed);
    const merged = mergeConfig(base, local);
    const rawCollections = merged.collections ?? {};
    if (!isMap(rawCollections)) throw new ProjectConfigError(path, "collections must be a map of name → declaration");
    const unknownKey = Object.keys(merged).find((key) => key !== "collections");
    if (unknownKey !== undefined) {
      throw new ProjectConfigError(
        path,
        `${unknownKey}: unknown top-level key — collections.yml holds a collections map`,
      );
    }
    const declared = Object.entries(rawCollections);
    return {
      collections: declared
        .filter(([name]) => name !== MAIN_COLLECTION_NAME)
        .map(([name, raw]) =>
          committed.has(name)
            ? this.parseCollection(path, name, raw)
            : { ...this.parseCollection(localPath, name, raw), localOnly: true as const },
        ),
      main: this.parseMain(path, rawCollections[MAIN_COLLECTION_NAME]),
    };
  }

  /**
   * The collections.local.yml this tree reads: its own, else the main
   * checkout's. The file is uncommitted, so a new linked worktree has none, and
   * without this it would index what the machine switched off and orphan the
   * machine's own collections.
   */
  private localCollectionsPath(): string {
    const own = this.pathOf("collections", true);
    if (this.fs.readFile(own) !== null) return own;
    const mainCheckoutRoot = mainCheckoutCounterpartOf(this.root);
    return mainCheckoutRoot === undefined
      ? own
      : new ProjectConfigDir(mainCheckoutRoot, this.fs).pathOf("collections", true);
  }

  /** The committed `terms.yml`; no local layer. `[]` when absent. Throws `ProjectTermsError`. */
  readTerms(): ProjectTerm[] {
    const path = this.pathOf("terms");
    const text = this.fs.readFile(path);
    return text === null ? [] : parseProjectTerms(text, path);
  }

  /** `docDrift` of config.yml ⊕ config.local.yml, validated; `ignore` globs unioned, committed first. Throws `ProjectConfigError`. */
  readDocDrift(): ProjectConfigDocDrift {
    const ignore: string[] = [];
    for (const local of [false, true]) {
      const path = this.pathOf("config", local);
      const raw = this.parseFile(path).docDrift;
      if (raw === undefined) continue;
      if (!isMap(raw)) throw new ProjectConfigError(path, "docDrift: must be a map");
      const unknownKey = Object.keys(raw).find((key) => key !== "ignore");
      if (unknownKey !== undefined) {
        throw new ProjectConfigError(path, `docDrift.${unknownKey}: unknown key — docDrift holds ignore only`);
      }
      if (raw.ignore === undefined) continue;
      for (const glob of requireGlobs(path, "docDrift.ignore", raw.ignore, false)) {
        if (!ignore.includes(glob)) ignore.push(glob);
      }
    }
    return { ignore };
  }

  /** The rules of boundaries.draft.yml alone, validated as if they were boundaries.yml; `undefined` when there is no draft. */
  readBoundaryDraft(): BoundaryPolicy | undefined {
    const path = join(this.root, BOUNDARY_DRAFT_FILE);
    const text = this.readBoundaryText(path);
    if (text === null) return undefined;
    return { ruleSets: [parseProjectRuleSet(path, BOUNDARY_DRAFT_FILE, parseConfigText(path, text))] };
  }

  /**
   * The declared layer boundaries, validated: the rule set of boundaries.yml,
   * then one per boundaries/<domain>.yml in name order; `undefined` when none is
   * declared. A domain file requires boundaries.yml. A boundaries.local.yml is
   * an error: architecture is shared and has no local override. Every failure,
   * one of the file system included, throws a `ProjectConfigError` naming the file.
   */
  readBoundaries(): BoundaryPolicy | undefined {
    const path = this.pathOf("boundaries");
    // Read first: when `.tea-rags/` itself cannot be entered, the error names this file.
    const text = this.readBoundaryText(path);
    const localPath = this.pathOf("boundaries", true);
    if (this.readBoundaryText(localPath) !== null) {
      throw new ProjectConfigError(
        localPath,
        "architecture is shared and has no local override — declare it in boundaries.yml",
      );
    }
    const domainFiles = this.listDomainBoundaryFiles();
    if (text === null) {
      if (domainFiles.length === 0) return undefined;
      throw new ProjectConfigError(
        join(this.dir, "boundaries", domainFiles[0]),
        "a domain file only tightens boundaries.yml — declare that first",
      );
    }
    return {
      ruleSets: [
        parseProjectRuleSet(path, `${PROJECT_CONFIG_DIR_NAME}/boundaries.yml`, parseConfigText(path, text)),
        ...domainFiles.map((name) => this.readDomainRuleSet(name)),
      ],
    };
  }

  /**
   * The names of boundaries/*.yml in code-unit order. An entry that looks like a
   * rule file but would not be read is an error, never skipped.
   */
  private listDomainBoundaryFiles(): string[] {
    const dir = join(this.dir, "boundaries");
    const entries = [...(namingFile(dir, () => this.fs.listDir?.(dir)) ?? [])].sort((a, b) =>
      a.name < b.name ? -1 : 1,
    );
    return entries.flatMap(({ name, isDirectory }) => {
      if (isDirectory) {
        throw new ProjectConfigError(
          join(dir, name),
          "a subdirectory is not read — keep every domain file in boundaries/",
        );
      }
      if (!/\.ya?ml$/i.test(name)) return [];
      if (!name.endsWith(".yml")) {
        throw new ProjectConfigError(join(dir, name), "is not read — name a domain file <domain>.yml");
      }
      if (name.endsWith(".local.yml")) {
        throw new ProjectConfigError(join(dir, name), "architecture is shared and has no local override");
      }
      return [name];
    });
  }

  private readDomainRuleSet(name: string): BoundaryRuleSet {
    const path = join(this.dir, "boundaries", name);
    const text = this.readBoundaryText(path);
    if (text === null) throw new ProjectConfigError(path, "is listed but cannot be read");
    return parseDomainRuleSet(path, `${PROJECT_CONFIG_DIR_NAME}/boundaries/${name}`, parseConfigText(path, text));
  }

  /** `null` = nothing stands at `path`: a symlink that leads nowhere would switch every rule off unseen. */
  private readBoundaryText(path: string): string | null {
    return namingFile(path, () => {
      const text = this.fs.readFile(path);
      if (text === null && this.fs.isSymbolicLink?.(path)) throw new ProjectConfigError(path, BROKEN_SYMLINK);
      return text;
    });
  }

  /**
   * The scopes doc drift ignores: the config.yml `docDrift.ignore` globs as one
   * scope, then each `docDrift.ignore: true` sub-collection's route — a recipe
   * file it yields to a recipes sibling is not ignored with it. Throws `ProjectConfigError`.
   */
  readDocDriftIgnoreScopes(): CollectionScope[] {
    const { ignore } = this.readDocDrift();
    const { collections } = this.readCollections();
    const ignoringCollections = collections.filter((declaration) => declaration.docDrift?.ignore === true);
    return [
      ...(ignore.length > 0 ? [{ include: ignore, exclude: [] }] : []),
      ...ignoringCollections.map((declaration) => childScopeAmong(declaration, collections)),
    ];
  }

  private parseMain(path: string, raw: unknown): CollectionsConfig["main"] {
    const main = { description: DEFAULT_MAIN_COLLECTION_DESCRIPTION, type: "code" as CollectionContentType };
    if (raw === undefined) return main;
    if (!isMap(raw)) throw new ProjectConfigError(path, "main must be a map");
    if (Object.keys(raw).some((field) => field !== "description" && field !== "type")) {
      throw new ProjectConfigError(path, "main may carry description and type only");
    }
    if (raw.description !== undefined) main.description = requireText(path, "main.description", raw.description);
    if (raw.type !== undefined) main.type = requireType(path, "main.type", raw.type);
    // Main is always chunked as code and markdown; only a sub-collection is parsed as recipes.
    if (main.type === "recipes") {
      throw new ProjectConfigError(
        path,
        "main.type: recipes must be a sub-collection — declare one under collections with type: recipes",
      );
    }
    return main;
  }

  private parseCollection(path: string, name: string, raw: unknown): CollectionDeclaration {
    if (!COLLECTION_NAME.test(name) || /^v\d+$/.test(name)) {
      throw new ProjectConfigError(path, `${name}: invalid collection name — 1–32 chars of [a-z0-9-], not "*" or v<N>`);
    }
    if (!isMap(raw)) throw new ProjectConfigError(path, `${name}: must be a map`);
    const type = requireType(path, `${name}.type`, raw.type);
    if (raw.includeIgnored !== undefined && typeof raw.includeIgnored !== "boolean") {
      throw new ProjectConfigError(path, `${name}.includeIgnored: must be true or false`);
    }
    const include = raw.include === undefined && type === "recipes" ? [...DEFAULT_RECIPES_INCLUDE] : raw.include;
    return {
      name,
      description: requireText(path, `${name}.description`, raw.description),
      type,
      include: requireGlobs(path, `${name}.include`, include, true),
      exclude: raw.exclude === undefined ? [] : requireGlobs(path, `${name}.exclude`, raw.exclude, false),
      ...(raw.includeIgnored === true ? { includeIgnored: true } : {}),
      env: raw.env === undefined ? {} : this.validateEnvMap(path, raw.env),
      ...(raw.docDrift === undefined ? {} : { docDrift: parseCollectionDocDrift(path, name, raw.docDrift) }),
      ...(parseEnabled(path, name, raw.enabled) ? {} : { enabled: false as const }),
    };
  }

  /**
   * On a committed collection the local file may set `env` and `enabled` only;
   * anything else would fork the committed declaration. A name the committed
   * file does not declare is the machine's own collection, free in every field.
   */
  private assertLocalOverridesOnly(path: string, local: Record<string, unknown>, committed: ReadonlySet<string>): void {
    const entries = isMap(local.collections) ? Object.entries(local.collections) : [];
    for (const [name, raw] of entries) {
      if (!isMap(raw)) continue;
      if (name === MAIN_COLLECTION_NAME) {
        throw new ProjectConfigError(path, `${name}: only env may be set in collections.local.yml`);
      }
      const field = Object.keys(raw).find((key) => key !== "env" && key !== "enabled");
      if (!committed.has(name)) {
        // An override left behind by a collection the committed file dropped or renamed.
        if (field === undefined) {
          throw new ProjectConfigError(
            path,
            `${name}: overrides a collection collections.yml does not declare — remove the entry, or declare a local collection with description, type and include`,
          );
        }
        continue;
      }
      if (field !== undefined) {
        throw new ProjectConfigError(
          path,
          `${name}.${field}: only env and enabled may be set in collections.local.yml for a collection collections.yml declares`,
        );
      }
    }
  }

  /** Registry env keys only, canonical spelling; never a secret. */
  private validateEnvMap(path: string, raw: unknown): Record<string, string> {
    if (!isMap(raw)) throw new ProjectConfigError(path, "env must be a map of canonical registry env keys");
    const env: Record<string, string> = {};
    for (const [key, value] of Object.entries(raw)) {
      if (isSecret(key)) {
        throw new ProjectConfigError(
          path,
          `${key}: secrets are never read from project config — keep them in the environment`,
        );
      }
      const canonical = CANONICAL_BY_SPELLING.get(key);
      if (!canonical) {
        throw new ProjectConfigError(path, `${key}: unknown key — project config accepts registry env keys only`);
      }
      if (!isEnvScalar(value)) {
        throw new ProjectConfigError(path, `${key}: value must be a string, number or boolean`);
      }
      env[canonical] = String(value);
    }
    const markerConflict = llamaServerMarkerLayerConflict(env);
    if (markerConflict !== undefined) throw new ProjectConfigError(path, markerConflict);
    return env;
  }

  private parseFile(path: string): Record<string, unknown> {
    const text = this.fs.readFile(path);
    return text === null ? {} : parseConfigText(path, text);
  }
}

/** `{}` for an empty document. */
function parseConfigText(path: string, text: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = parse(text);
  } catch (error) {
    throw new ProjectConfigError(path, `invalid YAML — ${messageOf(error)}`);
  }
  if (parsed === null || parsed === undefined) return {};
  if (!isMap(parsed)) throw new ProjectConfigError(path, "top level must be a map");
  return parsed;
}

/** `read` with a raw file system error, which may not name the file, turned into a `ProjectConfigError` that does. */
function namingFile<T>(path: string, read: () => T): T {
  try {
    return read();
  } catch (error) {
    if (error instanceof ProjectConfigError) throw error;
    throw new ProjectConfigError(path, `cannot be read — ${messageOf(error)}`);
  }
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/**
 * The embedding-binding keys of a LOWER layer that `layer` replaces (bd
 * tea-rags-mcp-irq65): a marker it sets to `true` without naming a server
 * replaces the endpoints and provider below; an endpoint or a foreign provider
 * it names without the marker replaces the marker below.
 */
function embeddingBindingKeysOutranked(layer: Record<string, string>): string[] {
  if (layerSetsLlamaServerMarker(layer)) {
    const managed = isLlamaServerManagedMarkerValue(layer[LLAMA_SERVER_MANAGED_KEY]);
    return managed && layerEmbeddingEndpointKey(layer) === undefined
      ? [...EMBEDDING_ENDPOINT_SPELLINGS, ...(layer.EMBEDDING_PROVIDER === undefined ? ["EMBEDDING_PROVIDER"] : [])]
      : [];
  }
  return layerDeclaresUnmanagedBinding(layer) ? [LLAMA_SERVER_MANAGED_KEY] : [];
}

function requireType(path: string, field: string, value: unknown): CollectionContentType {
  const type = COLLECTION_CONTENT_TYPES.find((candidate) => candidate === value);
  if (type === undefined) {
    throw new ProjectConfigError(path, `${field}: required, one of ${COLLECTION_CONTENT_TYPES.join(" | ")}`);
  }
  return type;
}

function parseEnabled(path: string, name: string, raw: unknown): boolean {
  if (raw === undefined) return true;
  if (typeof raw !== "boolean") throw new ProjectConfigError(path, `${name}.enabled: must be true or false`);
  return raw;
}

function parseCollectionDocDrift(path: string, name: string, raw: unknown): { ignore: boolean } {
  if (!isMap(raw)) throw new ProjectConfigError(path, `${name}.docDrift: must be a map`);
  const unknownKey = Object.keys(raw).find((key) => key !== "ignore");
  if (unknownKey !== undefined) {
    throw new ProjectConfigError(path, `${name}.docDrift.${unknownKey}: unknown key — docDrift holds ignore only`);
  }
  if (raw.ignore === undefined) return { ignore: false };
  if (typeof raw.ignore !== "boolean") {
    throw new ProjectConfigError(path, `${name}.docDrift.ignore: must be true or false`);
  }
  return { ignore: raw.ignore };
}

/** Nested maps merge key by key; anything else in `local` replaces. */
function mergeConfig(base: Record<string, unknown>, local: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(local)) {
    const prev = out[key];
    out[key] = isMap(prev) && isMap(value) ? mergeConfig(prev, value) : value;
  }
  return out;
}
