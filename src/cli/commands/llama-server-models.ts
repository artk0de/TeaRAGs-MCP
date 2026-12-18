/**
 * `tea-rags llama-server models list|pull|add|rm|usage` — the GGUF weights under
 * `<data dir>/models` (catalog downloads) and `<data dir>/models/gguf` (Ollama
 * registry downloads and local imports), which recorded pool serves each, and which registered
 * projects resolve to each. Every command prints ONE JSON document. Work runs
 * over injected deps so tests use object literals.
 */

import { readdir, rm, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";

import {
  CollectionRegistry,
  findLlamaServerLocalGgufImport,
  importLlamaServerLocalGguf,
  LlamaServerModelInUseError,
  LlamaServerPoolProvisioner,
  LlamaServerPools,
  productionLlamaServerPoolProvisionerDeps,
  productionLlamaServerPoolsDeps,
  ProjectConfigDir,
  readLlamaServerLocalGgufImports,
  readLlamaServerPoolRecords,
  removeLlamaServerLocalGgufImportEntry,
  resolveProjectEnv,
  type CollectionEntry,
  type LlamaServerLocalGgufImport,
  type LlamaServerPoolRecord,
} from "../../core/api/index.js";
import {
  DEFAULT_OLLAMA_EMBEDDING_MODEL,
  EMBEDDING_MODEL_CATALOG,
  InvalidParameterError,
  parseOllamaModelReference,
  type EmbeddingModelCatalogEntry,
  type ProjectConfigEnv,
} from "../../core/api/public/index.js";
import { whichOnPath } from "./llama-server-install.js";

/** `<name>@<tag>-<first12hex>.gguf` — the file name `resolveOllamaRegistryGguf` gives an Ollama download. */
const OLLAMA_GGUF_FILE_NAME = /^(.+)@([^@]+)-([0-9a-f]{12})\.gguf$/;

export interface LlamaServerModelsCommandDeps {
  dataDir: string;
  /** Defaults to the shipped catalog. */
  catalog?: readonly EmbeddingModelCatalogEntry[];
  /** EMBEDDING_MODEL of a project that sets none. */
  defaultModel: string;
  readPoolRecords: () => Promise<LlamaServerPoolRecord[]>;
  pools: Pick<LlamaServerPools, "status" | "endpointsFor">;
  provisioner: Pick<LlamaServerPoolProvisioner, "provision">;
  listProjects: () => CollectionEntry[];
  /**
   * A project's config (`.tea-rags/config.yml`, local overlay applied) — it
   * outranks the stamp for the binding (bd tea-rags-mcp-irq65). Absent, or
   * throwing on a broken file, leaves the stamp alone deciding.
   */
  projectConfigOf?: (root: string) => ProjectConfigEnv;
  removeFile: (path: string) => Promise<void>;
  out: (line: string) => void;
  /** Notes beside the one JSON document (a replaced import, a copy instead of a link); defaults to stderr. */
  err?: (line: string) => void;
}

/** `local`: imported by hand with `models add`, recorded in `models/local-imports.json`. */
export type LlamaServerModelOrigin = "catalog" | "ollama" | "local" | "unknown";

export interface LlamaServerModelPoolState {
  state: "running" | "down" | "none";
  instances: number;
  ports: number[];
}

/** One GGUF on disk, mapped back to the reference that downloaded it. */
export interface LlamaServerModelFile {
  reference: string;
  origin: LlamaServerModelOrigin;
  path: string;
  bytes: number;
  /** From the catalog pin or the Ollama file name; the file is never hashed. */
  sha256Prefix: string | null;
  pool: LlamaServerModelPoolState;
}

export interface LlamaServerModelProjectUsage {
  alias: string;
  path: string;
  /** `auto`: no EMBEDDING_PROVIDER recorded — the provider is auto-detected at runtime. */
  provider: "llama-server" | "auto";
  /**
   * `managed-pool`: EMBEDDING_BASE_URL is this model's pool; `external`: another URL;
   * `managed`: the LLAMA_SERVER_MANAGED marker (which outranks a recorded URL), or
   * EMBEDDING_PROVIDER=llama-server with no URL; `auto`: neither provider nor URL
   * recorded — auto-detect decides at runtime (a local llama-server, Ollama, …).
   */
  binding: "managed-pool" | "external" | "managed" | "auto";
  url?: string;
}

interface LlamaServerModelProject {
  alias: string;
  path: string;
  model: string;
  key: string;
  provider: LlamaServerModelProjectUsage["provider"];
  urls: string[];
  /** The stamp carries LLAMA_SERVER_MANAGED (bd tea-rags-mcp-t1f10). */
  managedMarker: boolean;
}

const NO_POOL: LlamaServerModelPoolState = { state: "none", instances: 0, ports: [] };

/**
 * What a reference resolves to on disk: a catalog id by its id, any other
 * reference by the Ollama `<name>@<tag>` its download file name carries (the
 * namespace is not part of that name).
 */
function modelKeyOf(reference: string, catalog: readonly EmbeddingModelCatalogEntry[]): string {
  if (catalog.some((entry) => entry.id === reference)) return `catalog:${reference}`;
  const { name, tag } = parseOllamaModelReference(reference);
  return `ollama:${name}@${tag}`;
}

async function ggufFilesIn(dir: string): Promise<string[]> {
  let names: string[];
  try {
    names = await readdir(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const files: string[] = [];
  for (const name of names.filter((n) => n.endsWith(".gguf"))) {
    const path = join(dir, name);
    if ((await stat(path)).isFile()) files.push(path);
  }
  return files;
}

interface LlamaServerModelFileWithKey extends LlamaServerModelFile {
  key: string;
}

function describeModelFile(
  path: string,
  catalog: readonly EmbeddingModelCatalogEntry[],
  localImports: readonly LlamaServerLocalGgufImport[],
): Omit<LlamaServerModelFileWithKey, "pool" | "path" | "bytes"> {
  // Checked first: `<slug>@local-<sha12>.gguf` also has the shape of an Ollama download name.
  const localImport = localImports.find((candidate) => resolve(candidate.path) === resolve(path));
  if (localImport !== undefined) {
    return {
      reference: localImport.reference,
      origin: "local",
      sha256Prefix: localImport.sha256.slice(0, 12),
      key: modelKeyOf(localImport.reference, catalog),
    };
  }
  const name = basename(path);
  const entry = catalog.find((candidate) => candidate.gguf?.file === name);
  if (entry?.gguf) {
    return {
      reference: entry.id,
      origin: "catalog",
      sha256Prefix: entry.gguf.sha256.slice(0, 12),
      key: `catalog:${entry.id}`,
    };
  }
  const ollama = OLLAMA_GGUF_FILE_NAME.exec(name);
  if (ollama !== null) {
    const [, model, tag, digest] = ollama;
    return { reference: `${model}:${tag}`, origin: "ollama", sha256Prefix: digest, key: `ollama:${model}@${tag}` };
  }
  const reference = name.slice(0, -".gguf".length);
  return { reference, origin: "unknown", sha256Prefix: null, key: `file:${reference}` };
}

/** Each recorded pool's state: `running` while any instance is alive, else `down`. */
async function poolStatesByGguf(
  deps: LlamaServerModelsCommandDeps,
  records: LlamaServerPoolRecord[],
): Promise<Map<string, LlamaServerModelPoolState>> {
  const statuses = await deps.pools.status();
  const states = new Map<string, LlamaServerModelPoolState>();
  for (const record of records) {
    const alive = statuses.find((status) => status.model === record.model)?.instances.some((i) => i.alive) ?? false;
    states.set(resolve(record.ggufPath), {
      state: alive ? "running" : "down",
      instances: record.instances.length,
      ports: record.instances.map((instance) => instance.port),
    });
  }
  return states;
}

async function listModelFiles(
  deps: LlamaServerModelsCommandDeps,
  records: LlamaServerPoolRecord[],
): Promise<LlamaServerModelFileWithKey[]> {
  const catalog = deps.catalog ?? EMBEDDING_MODEL_CATALOG;
  const modelsDir = join(deps.dataDir, "models");
  const paths = [...(await ggufFilesIn(modelsDir)), ...(await ggufFilesIn(join(modelsDir, "gguf")))];
  const states = await poolStatesByGguf(deps, records);
  const localImports = await readLlamaServerLocalGgufImports(deps.dataDir);
  const files: LlamaServerModelFileWithKey[] = [];
  for (const path of paths) {
    const { size } = await stat(path);
    const pool = states.get(resolve(path)) ?? NO_POOL;
    files.push({ ...describeModelFile(path, catalog, localImports), path, bytes: size, pool });
  }
  return files.sort((a, b) => a.reference.localeCompare(b.reference));
}

function withoutKey({ key: _key, ...file }: LlamaServerModelFileWithKey): LlamaServerModelFile {
  return file;
}

function projectConfigOrNone(deps: LlamaServerModelsCommandDeps, root: string): ProjectConfigEnv | undefined {
  try {
    return deps.projectConfigOf?.(root);
  } catch {
    return undefined;
  }
}

/** Registered projects whose recorded env resolves to llama-server, explicitly or by auto-detect. */
function llamaServerProjects(deps: LlamaServerModelsCommandDeps): LlamaServerModelProject[] {
  const catalog = deps.catalog ?? EMBEDDING_MODEL_CATALOG;
  const projects: LlamaServerModelProject[] = [];
  for (const entry of deps.listProjects()) {
    // An empty ambient env: only what the registry recorded decides, never this shell.
    const env = resolveProjectEnv(entry, {}, "live", projectConfigOrNone(deps, entry.path)).overlay;
    const declared = env.EMBEDDING_PROVIDER;
    if (declared !== undefined && declared !== "" && declared !== "llama-server") continue;
    const model = env.EMBEDDING_MODEL || deps.defaultModel;
    const managedMarker = env.LLAMA_SERVER_MANAGED === "true" || env.LLAMA_SERVER_MANAGED === "1";
    projects.push({
      alias: entry.name ?? entry.collectionName,
      path: entry.path,
      model,
      key: modelKeyOf(model, catalog),
      // The marker closes the provider choice on llama-server, as the config parser does.
      provider: declared === "llama-server" || managedMarker ? "llama-server" : "auto",
      managedMarker,
      urls: (env.EMBEDDING_BASE_URL ?? "")
        .split(",")
        .map((url) => url.trim().replace(/\/+$/, ""))
        .filter((url) => url !== ""),
    });
  }
  return projects.sort((a, b) => a.alias.localeCompare(b.alias));
}

function projectUsage(
  project: LlamaServerModelProject,
  poolEndpoints: readonly string[],
): LlamaServerModelProjectUsage {
  const base = { alias: project.alias, path: project.path, provider: project.provider };
  if (project.managedMarker) return { ...base, binding: "managed" };
  if (project.urls.length === 0) return { ...base, binding: project.provider === "auto" ? "auto" : "managed" };
  if (project.urls.every((url) => poolEndpoints.includes(url))) return { ...base, binding: "managed-pool" };
  return { ...base, binding: "external", url: project.urls.join(",") };
}

/** Print every downloaded GGUF with its reference, origin and pool state. */
export async function runLlamaServerModelsList(deps: LlamaServerModelsCommandDeps): Promise<void> {
  const files = await listModelFiles(deps, await deps.readPoolRecords());
  deps.out(JSON.stringify({ models: files.map(withoutKey) }, null, 2));
}

/** Download the binary and the model's GGUF; starts nothing. */
export async function runLlamaServerModelsPull(
  args: { reference: string },
  deps: LlamaServerModelsCommandDeps,
): Promise<void> {
  const { gguf } = await deps.provisioner.provision(args.reference);
  deps.out(JSON.stringify({ reference: args.reference, path: gguf.path, window: gguf.window }, null, 2));
}

/**
 * Import a local GGUF as the weights of `reference` — the EMBEDDING_MODEL
 * identity is unchanged, so a live index keeps passing the model guard. A
 * re-import replaces the earlier one, refused while a recorded pool serves it.
 */
export async function runLlamaServerModelsAdd(
  args: { reference: string; file: string; link?: boolean },
  deps: LlamaServerModelsCommandDeps,
): Promise<void> {
  const note = deps.err ?? ((line: string) => process.stderr.write(`${line}\n`));
  const previous = await findLlamaServerLocalGgufImport(deps.dataDir, args.reference);
  if (previous !== undefined) {
    const pools = (await deps.readPoolRecords())
      .filter((record) => resolve(record.ggufPath) === resolve(previous.path))
      .map((record) => record.model);
    if (pools.length > 0) throw new LlamaServerModelInUseError(args.reference, { pools, projects: [] });
  }
  const { imported, replaced } = await importLlamaServerLocalGguf({
    dataDir: deps.dataDir,
    reference: args.reference,
    source: resolve(args.file),
    link: args.link === true,
    note,
  });
  if (replaced !== undefined) {
    note(`[llama-server] ${args.reference}: replaced local import ${replaced.sha256} → ${imported.sha256}`);
  }
  const { reference, path, sha256, bytes, window } = imported;
  deps.out(JSON.stringify({ reference, path, sha256, bytes, window }, null, 2));
}

/** Delete a model's GGUF — refused while a recorded pool serves it or a registered project resolves to it. */
export async function runLlamaServerModelsRm(
  args: { reference: string },
  deps: LlamaServerModelsCommandDeps,
): Promise<void> {
  const catalog = deps.catalog ?? EMBEDDING_MODEL_CATALOG;
  const records = await deps.readPoolRecords();
  const key = modelKeyOf(args.reference, catalog);
  const files = (await listModelFiles(deps, records)).filter(
    (file) => file.key === key || file.reference === args.reference,
  );
  if (files.length === 0) {
    throw new InvalidParameterError(
      "reference",
      `no downloaded GGUF for ${args.reference} under ${deps.dataDir}/models`,
    );
  }
  const paths = new Set(files.map((file) => resolve(file.path)));
  const pools = records.filter((record) => paths.has(resolve(record.ggufPath))).map((record) => record.model);
  const fileKeys = new Set(files.map((file) => file.key));
  const projects = llamaServerProjects(deps)
    .filter((project) => fileKeys.has(project.key))
    .map((project) => project.alias);
  if (pools.length > 0 || projects.length > 0) {
    throw new LlamaServerModelInUseError(args.reference, { pools, projects });
  }
  for (const file of files) {
    await deps.removeFile(file.path);
    if (file.origin === "local") await removeLlamaServerLocalGgufImportEntry(deps.dataDir, file.reference);
  }
  deps.out(JSON.stringify({ reference: args.reference, removed: files.map((file) => file.path) }, null, 2));
}

/** For each downloaded or pooled model, the registered llama-server projects that resolve to it. */
export async function runLlamaServerModelsUsage(deps: LlamaServerModelsCommandDeps): Promise<void> {
  const catalog = deps.catalog ?? EMBEDDING_MODEL_CATALOG;
  const records = await deps.readPoolRecords();
  const files = await listModelFiles(deps, records);
  const projects = llamaServerProjects(deps);

  const models = files.map((file) => {
    const record = records.find((candidate) => resolve(candidate.ggufPath) === resolve(file.path));
    return { key: file.key, reference: file.reference, pool: record === undefined ? null : file.pool, record };
  });
  const filePaths = new Set(files.map((file) => resolve(file.path)));
  const states = await poolStatesByGguf(deps, records);
  for (const record of records.filter((candidate) => !filePaths.has(resolve(candidate.ggufPath)))) {
    models.push({
      key: modelKeyOf(record.model, catalog),
      reference: record.model,
      pool: states.get(resolve(record.ggufPath)) ?? NO_POOL,
      record,
    });
  }

  const report = models.map(({ key, reference, pool, record }) => {
    const endpoints = record === undefined ? [] : deps.pools.endpointsFor(record);
    return {
      reference,
      pool,
      projects: projects.filter((project) => project.key === key).map((project) => projectUsage(project, endpoints)),
    };
  });
  const known = new Set(models.map((model) => model.key));
  const externalOnly = projects
    .filter((project) => !known.has(project.key))
    .map((project) => {
      const { binding, url } = projectUsage(project, []);
      const { alias, path, model, provider } = project;
      return { alias, path, model, provider, binding, ...(url === undefined ? {} : { url }) };
    });
  deps.out(JSON.stringify({ models: report, externalOnly }, null, 2));
}

export function productionLlamaServerModelsCommandDeps(): LlamaServerModelsCommandDeps {
  const dataDir = process.env.TEA_RAGS_DATA_DIR ?? join(homedir(), ".tea-rags");
  // No envCodeDefaults: a read-only command never runs the registry's data migration.
  const registry = new CollectionRegistry(dataDir);
  return {
    dataDir,
    defaultModel: DEFAULT_OLLAMA_EMBEDDING_MODEL,
    readPoolRecords: async () => readLlamaServerPoolRecords(dataDir),
    pools: new LlamaServerPools(productionLlamaServerPoolsDeps({ dataDir, env: process.env, which: whichOnPath })),
    provisioner: new LlamaServerPoolProvisioner(
      productionLlamaServerPoolProvisionerDeps({ dataDir, env: process.env, which: whichOnPath }),
    ),
    listProjects: () => registry.list(),
    projectConfigOf: (root) => new ProjectConfigDir(root).readEnv(),
    removeFile: async (path) => rm(path),
    out: (line) => process.stdout.write(`${line}\n`),
    err: (line) => process.stderr.write(`${line}\n`),
  };
}
