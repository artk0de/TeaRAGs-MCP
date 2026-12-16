/**
 * `tea-rags init` use case (bd tea-rags-mcp-fl2q.1.6, spec §5): writes the
 * project config dir `<root>/.tea-rags/` from what the project already runs
 * with — the registry stamp of a registered project, else the effective env —
 * moves root `.contextignore{,.local}` into it, and teaches `.gitignore` the
 * uncommitted overlays.
 *
 * Pure over injected deps: every file-system and git effect goes through
 * `ProjectConfigInitDeps`, so the composition (the CLI) owns node:fs and git.
 */

import { join } from "node:path";

import { stringify } from "yaml";

import { PROJECT_CONFIG_DIR_NAME, ProjectConfigDir } from "../../../adapters/filesystem/project-config-dir.js";
import type { CollectionEntry, RegistryLookup } from "../../../contracts/types/registry.js";
import {
  canonicalRegistryEnvKeys,
  isThroughputTunedEnvKey,
  REGISTRY_ENV_GROUPS,
  registryStampOf,
  resolveRegistryQdrantBackend,
} from "../../../domains/maintenance/registry/index.js";

export interface ProjectConfigInitDeps {
  /** `findByPath` decides registered vs not. */
  registry: RegistryLookup;
  /** Effective env of an unregistered project (`buildEffectiveIndexEnvSnapshot`). */
  snapshotEnv: () => Record<string, string>;
  fs: {
    exists: (p: string) => boolean;
    /** `null` = absent. */
    read: (p: string) => string | null;
    write: (p: string, text: string) => void;
    mkdir: (p: string) => void;
    move: (from: string, to: string) => void;
  };
  git: {
    /** `rel` is relative to `root`. */
    isTracked: (root: string, rel: string) => boolean;
    mv: (root: string, from: string, to: string) => void;
  };
}

export interface ProjectConfigInitResult {
  written: string[];
  moved: { from: string; to: string }[];
  skipped: { path: string; reason: "exists" }[];
  /** Lines this run appended to `.gitignore` — empty on a re-run. */
  gitignoreLines: string[];
  /** Names declared in collections.yml (declaration order); `[]` for the commented example. */
  declaredCollections: string[];
}

const GITIGNORE_LINES = [`${PROJECT_CONFIG_DIR_NAME}/*.local.yml`, `${PROJECT_CONFIG_DIR_NAME}/.contextignore.local`];

const CONTEXTIGNORE_FILES = [".contextignore", ".contextignore.local"];

const HEADER_FROM_STAMP = "# written by tea-rags init from the registry stamp";
const HEADER_FROM_ENV = "# written by tea-rags init from the effective env (project not registered)";

/** Commented example: parses to `{}`, lists in block form only (owner rule, 2026-12-15). */
const COLLECTIONS_EXAMPLE = [
  "# Sub-collections of this project: glob-routed partitions, each its own",
  "# collection with its own env. Uncomment and edit to declare one.",
  "# A collection only takes files the main index would admit by default",
  "# (supported extension, not ignored by .tea-rags/.contextignore); a file",
  "# routed to a sub-collection leaves the main index. description and type",
  "# (code | tests | docs | config | other) are required.",
  "#",
  "# collections:",
  "#   agent-docs:",
  "#     description: Agent instructions and project docs",
  "#     type: docs",
  "#     include:",
  '#       - "docs/**/*.md"',
  '#       - "**/CLAUDE.md"',
  "#     exclude:",
  '#       - "node_modules/**"',
  "#     env:",
  '#       CODEGRAPH_ENABLED: "false"',
  "",
].join("\n");

const CANONICAL_KEYS: ReadonlySet<string> = new Set(REGISTRY_ENV_GROUPS.map((group) => group.canonical));

/**
 * Machine-local keys go to `config.local.yml`: where this machine reaches its
 * embedding and Qdrant backends. `EMBEDDING_MODEL` stays shared — it defines
 * the vector space the whole team indexes into (spec §5).
 */
function isMachineLocalEnvKey(key: string): boolean {
  return (
    key === "EMBEDDING_BASE_URL" ||
    key === "EMBEDDING_FALLBACK_URL" ||
    key === "QDRANT_URL" ||
    /^(OLLAMA|QDRANT)_/.test(key)
  );
}

/** The single canonical spelling of `key`, or undefined when it is no (unambiguous) registry key. */
function canonicalKeyOf(key: string): string | undefined {
  const canonicals = canonicalRegistryEnvKeys(key);
  return canonicals.length === 1 && CANONICAL_KEYS.has(canonicals[0]) ? canonicals[0] : undefined;
}

/** A registered entry's stamp plus its external Qdrant address; the embedded daemon needs none. */
function stampEnvOf(entry: CollectionEntry): Record<string, string> {
  const env = registryStampOf(entry);
  const backend = resolveRegistryQdrantBackend(entry);
  if (backend.kind === "external") env.QDRANT_URL = backend.url;
  return env;
}

export class ProjectConfigOps {
  constructor(private readonly deps: ProjectConfigInitDeps) {}

  init(root: string, options: { force?: boolean } = {}): ProjectConfigInitResult {
    const { fs } = this.deps;
    const force = options.force === true;
    const dir = new ProjectConfigDir(root);
    const result: ProjectConfigInitResult = {
      written: [],
      moved: [],
      skipped: [],
      gitignoreLines: [],
      declaredCollections: [],
    };

    if (!fs.exists(dir.dir)) fs.mkdir(dir.dir);

    const entry = this.deps.registry.findByPath(root);
    const { shared, local } = splitEnv(entry ? stampEnvOf(entry) : this.deps.snapshotEnv(), entry === null);
    const header = entry ? HEADER_FROM_STAMP : HEADER_FROM_ENV;

    this.writeFile(dir.pathOf("config"), envFileText(header, shared), force, result);
    if (Object.keys(local).length > 0) {
      this.writeFile(dir.pathOf("config", true), envFileText(header, local), force, result);
    }
    this.writeFile(dir.pathOf("collections"), COLLECTIONS_EXAMPLE, force, result);

    result.declaredCollections = new ProjectConfigDir(root, { readFile: fs.read })
      .readCollections()
      .collections.map((collection) => collection.name);

    for (const name of CONTEXTIGNORE_FILES) this.moveIntoConfigDir(root, name, result);

    result.gitignoreLines = this.extendGitignore(root);
    return result;
  }

  private writeFile(path: string, text: string, force: boolean, result: ProjectConfigInitResult): void {
    if (!force && this.deps.fs.exists(path)) {
      result.skipped.push({ path, reason: "exists" });
      return;
    }
    this.deps.fs.write(path, text);
    result.written.push(path);
  }

  /** Never overwrites: the target is the user's own ignore list, `--force` included. */
  private moveIntoConfigDir(root: string, name: string, result: ProjectConfigInitResult): void {
    const { fs, git } = this.deps;
    const from = join(root, name);
    if (!fs.exists(from)) return;
    const to = join(root, PROJECT_CONFIG_DIR_NAME, name);
    if (fs.exists(to)) {
      result.skipped.push({ path: to, reason: "exists" });
      return;
    }
    if (git.isTracked(root, name)) git.mv(root, name, `${PROJECT_CONFIG_DIR_NAME}/${name}`);
    else fs.move(from, to);
    result.moved.push({ from, to });
  }

  private extendGitignore(root: string): string[] {
    const path = join(root, ".gitignore");
    const text = this.deps.fs.read(path) ?? "";
    const present = new Set(text.split("\n").map((line) => line.trim()));
    const added = GITIGNORE_LINES.filter((line) => !present.has(line));
    if (added.length === 0) return [];
    const prefix = text === "" || text.endsWith("\n") ? text : `${text}\n`;
    this.deps.fs.write(path, `${prefix}${added.join("\n")}\n`);
    return added;
  }
}

/**
 * Canonical keys split shared / machine-local, sorted. Secrets and non-registry
 * keys are dropped. An unregistered snapshot has no operator pins, so its
 * throughput-tuned keys — run measurements, not settings — are dropped too; a
 * registry stamp already left out the unpinned ones (`replayableRegistryEnv`).
 */
function splitEnv(
  env: Readonly<Record<string, string>>,
  dropTuned: boolean,
): { shared: Record<string, string>; local: Record<string, string> } {
  const shared: Record<string, string> = {};
  const local: Record<string, string> = {};
  for (const key of Object.keys(env)) {
    if (key.endsWith("_API_KEY")) continue;
    if (dropTuned && isThroughputTunedEnvKey(key)) continue;
    const canonical = canonicalKeyOf(key);
    if (canonical === undefined) continue;
    (isMachineLocalEnvKey(canonical) ? local : shared)[canonical] = env[key];
  }
  return { shared: sortedByKey(shared), local: sortedByKey(local) };
}

function sortedByKey(env: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(env).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

function envFileText(header: string, env: Record<string, string>): string {
  return `${header}\n${stringify({ env })}`;
}
