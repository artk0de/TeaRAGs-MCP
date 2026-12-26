/**
 * `tea-rags collections [list|suggest|add|update|remove]` — a project's sub-collections
 * from the command line (bd tea-rags-mcp-ghdvs.3, spec §9). `add` / `remove`
 * edit `<root>/.tea-rags/collections.yml` (never `collections.local.yml`);
 * `remove` also purges a registered child's footprint unless `--keep-data`.
 */

import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { relative, resolve } from "node:path";

import type { Argv, CommandModule } from "yargs";

import {
  CollectionsYamlEditor,
  overlayOnto,
  ProjectConfigDir,
  resolveProjectEnv,
  suggestCollections,
  withCollectionEnvDefaults,
  type CollectionRegistry,
  type CollectionSuggestion,
} from "../../core/api/index.js";
import {
  COLLECTION_CONTENT_TYPES,
  DEFAULT_RECIPES_INCLUDE,
  MAIN_COLLECTION_NAME,
  type CollectionContentType,
  type CollectionEntry,
} from "../../core/api/public/index.js";
import { createColorizer } from "../infra/color.js";
import {
  defaultQdrant,
  purgeChildFootprint,
  purgeCollectionFootprint,
  type FootprintPurgeOutcome,
  type PurgeQdrantClient,
} from "./footprint-purge-report.js";
import { newOps, parseEnvAssignments } from "./projects.js";

interface CollectionsListArgs {
  /** Alias or project path. */
  project: string;
  json?: boolean;
}
interface CollectionsSuggestArgs {
  project: string;
  json?: boolean;
}
interface CollectionsAddArgs {
  project: string;
  name: string;
  type: CollectionContentType;
  description: string;
  /** Omitted → the recipes type's default globs; any other type needs it. */
  include?: string[];
  exclude?: string[];
  /** Repeatable `--env KEY=VALUE`, recorded in the declaration. */
  env?: string[];
  /** `--doc-drift-ignore`: keep the collection out of doc drift. */
  docDriftIgnore?: boolean;
  includeIgnored?: boolean;
  json?: boolean;
}
interface CollectionsUpdateArgs {
  project: string;
  name: string;
  description?: string;
  type?: CollectionContentType;
  include?: string[];
  exclude?: string[];
  env?: string[];
  /** `--doc-drift-ignore <true|false>` — sets or clears `docDrift.ignore`. */
  docDriftIgnore?: boolean;
  includeIgnored?: boolean;
  json?: boolean;
}
interface CollectionsRemoveArgs {
  project: string;
  name: string;
  keepData?: boolean;
  json?: boolean;
}

/** Where `collections suggest` gets the admitted file set from (absolute paths). */
export interface CollectionsSuggestDeps {
  scanProject?: (root: string) => Promise<{ files: string[] }>;
}

/** One row of `collections list`. */
interface CollectionListRow {
  name: string;
  type: CollectionContentType;
  description: string;
  include: string[];
  includeIgnored?: boolean;
  files?: number;
  chunks?: number;
  indexedAt?: string;
  /** `disabled` = switched off by `enabled: false`; its index data, if any, is kept. */
  state: "indexed" | "declared" | "disabled" | "orphan";
  /** Declared by collections.local.yml: this machine only. */
  localOnly?: true;
}

/** A project addressed by alias or path: its root, the name to print, and its main entry when registered. */
interface ProjectAddress {
  root: string;
  alias: string;
  parent: CollectionEntry | null;
}

/** Files above this size are admitted with a line count of 0 instead of being read. */
const MAX_LINE_COUNTED_FILE_BYTES = 2 * 1024 * 1024;

function resolveProject(registry: CollectionRegistry, project: string): ProjectAddress {
  const entry = registry.findByName(project);
  if (entry?.path) return { root: entry.path, alias: project, parent: entry };
  const absolute = resolve(project);
  if (!existsSync(absolute) || !statSync(absolute).isDirectory()) {
    throw new Error(`'${project}' is neither a registered project nor a directory`);
  }
  const root = realpathSync(absolute);
  const parent = registry.findByPath(root) ?? registry.findByPath(absolute);
  return { root, alias: parent?.name ?? root, parent };
}

/** The env the project resolves to when it is indexed from this shell: its stamp and project config applied. */
function resolvedProjectEnv({ root, parent }: ProjectAddress): Record<string, string> {
  const { overlay } = resolveProjectEnv(parent, process.env, "live", new ProjectConfigDir(root).readEnv());
  return overlayOnto(process.env, overlay);
}

function fail(verb: string, err: unknown): void {
  const message = err instanceof Error ? err.message : String(err);
  process.stderr.write(
    `${createColorizer({ isTTY: Boolean(process.stderr.isTTY) }).alert(`collections ${verb} failed: ${message}`)}\n`,
  );
  process.exitCode = 1;
}

function writeJson(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

export function runCollectionsList(args: CollectionsListArgs): void {
  try {
    const { registry } = newOps();
    const address = resolveProject(registry, args.project);
    const rows = listRows(registry, address);
    if (args.json) {
      writeJson({ project: address.alias, collections: rows });
      return;
    }
    const c = createColorizer();
    process.stdout.write(`${c.ok(`Collections of '${address.alias}'`)} ${c.dim(`(${address.root})`)}\n`);
    for (const row of rows) {
      const counts = row.chunks !== undefined ? `${row.files ?? "?"} files, ${row.chunks} chunks` : "not indexed";
      const paint = row.state === "orphan" ? c.warn : row.state === "indexed" ? (s: string) => s : c.dim;
      const local = row.localOnly ? c.dim("  (local)") : "";
      process.stdout.write(
        `  ${paint(row.name.padEnd(16))} ${row.state.padEnd(9)} ${row.type.padEnd(7)} ${counts}${row.include.length > 0 ? c.dim(`  ${row.include.join(" ")}`) : ""}${local}\n`,
      );
    }
    if (rows.some((row) => row.state === "orphan")) {
      process.stdout.write(
        `${c.dim(`Orphans are indexed but no longer declared: 'tea-rags collections remove ${address.alias} <name>' purges one.`)}\n`,
      );
    }
  } catch (err) {
    fail("list", err);
  }
}

function listRows(registry: CollectionRegistry, address: ProjectAddress): CollectionListRow[] {
  const config = new ProjectConfigDir(address.root).readCollections();
  const { parent } = address;
  const children = parent ? registry.childrenOf(parent.collectionName) : [];
  const indexed = (entry: CollectionEntry): Pick<CollectionListRow, "files" | "chunks" | "indexedAt"> => ({
    ...(entry.filesCount !== undefined ? { files: entry.filesCount } : {}),
    chunks: entry.chunksCount,
    indexedAt: entry.indexedAt,
  });

  const rows: CollectionListRow[] = [
    {
      name: MAIN_COLLECTION_NAME,
      type: config.main.type,
      description: config.main.description,
      include: [],
      ...(parent ? indexed(parent) : {}),
      state: parent ? "indexed" : "declared",
    },
  ];
  for (const declaration of config.collections) {
    const child = children.find((entry) => entry.childName === declaration.name);
    rows.push({
      name: declaration.name,
      type: declaration.type,
      description: declaration.description,
      include: declaration.include,
      ...(declaration.includeIgnored ? { includeIgnored: true } : {}),
      ...(child ? indexed(child) : {}),
      state: declaration.enabled === false ? "disabled" : child ? "indexed" : "declared",
      ...(declaration.localOnly ? { localOnly: true } : {}),
    });
  }
  const declared = new Set(config.collections.map((declaration) => declaration.name));
  for (const child of children) {
    const name = child.childName ?? child.collectionName;
    if (declared.has(name)) continue;
    rows.push({
      name,
      type: child.collectionType ?? "other",
      description: child.description ?? "",
      include: child.scope?.include ?? [],
      ...indexed(child),
      state: "orphan",
    });
  }
  return rows;
}

export async function runCollectionsSuggest(
  args: CollectionsSuggestArgs,
  deps: CollectionsSuggestDeps = {},
): Promise<void> {
  try {
    const { registry } = newOps();
    const address = resolveProject(registry, args.project);
    const scanProject = deps.scanProject ?? scanWithProjectFacade;
    const { files } = await scanProject(address.root);
    const suggestions = suggestCollections(
      files.map((file) => ({ relativePath: relative(address.root, file), lines: countLines(file) })),
      new ProjectConfigDir(address.root).readCollections().collections,
    );
    if (args.json) {
      writeJson({ suggestions });
      return;
    }
    printSuggestions(address, suggestions);
  } catch (err) {
    fail("suggest", err);
  }
}

/**
 * The admitted file set under the project's main facade — the walk an index
 * run of it makes, with the project's registry env and config applied.
 */
async function scanWithProjectFacade(root: string): Promise<{ files: string[] }> {
  const { parseAppConfig } = await import("../../bootstrap/config/index.js");
  const { createAppContext } = await import("../../bootstrap/factory.js");
  const ctx = await createAppContext(parseAppConfig());
  try {
    return await ctx.scanProject(root);
  } finally {
    await ctx.cleanup?.();
  }
}

function countLines(file: string): number {
  try {
    if (statSync(file).size > MAX_LINE_COUNTED_FILE_BYTES) return 0;
    return readFileSync(file, "utf-8").split("\n").length - 1;
  } catch {
    return 0;
  }
}

function printSuggestions(address: ProjectAddress, suggestions: CollectionSuggestion[]): void {
  const c = createColorizer();
  if (suggestions.length === 0) {
    process.stdout.write(`${c.dim("No sub-collection to suggest.")}\n`);
    return;
  }
  for (const s of suggestions) {
    process.stdout.write(`${c.ok(s.name)} ${c.dim(`(${s.type}, ${s.files} files)`)} — ${s.description}\n`);
    process.stdout.write(`  ${c.dim("include:".padEnd(9))} ${s.include.join(" ")}\n`);
    if (s.exclude.length > 0) process.stdout.write(`  ${c.dim("exclude:".padEnd(9))} ${s.exclude.join(" ")}\n`);
    process.stdout.write(`  ${c.dim("model:".padEnd(9))} ${s.model} ${c.dim(`(${s.rule})`)}\n`);
    const globs = (flag: string, values: string[]): string => values.map((v) => ` --${flag} '${v}'`).join("");
    const envFlags = Object.entries(withCollectionEnvDefaults(s.type, {}, () => resolvedProjectEnv(address)))
      .map(([key, value]) => ` --env ${key}=${value}`)
      .join("");
    process.stdout.write(
      `  ${c.dim("add:".padEnd(9))} tea-rags collections add ${address.alias} ${s.name} --type ${s.type} --description '${s.description}'${globs("include", s.include)}${globs("exclude", s.exclude)}${envFlags}\n`,
    );
  }
}

export function runCollectionsAdd(args: CollectionsAddArgs): void {
  try {
    const { registry } = newOps();
    const address = resolveProject(registry, args.project);
    // A docs or recipes collection declares codegraph off unless --env sets it (bd tea-rags-mcp-bp46g.11);
    // a recipes collection also declares the runtime of its embedding model.
    const env = withCollectionEnvDefaults(args.type, args.env ? parseEnvAssignments(args.env) : {}, () =>
      resolvedProjectEnv(address),
    );
    const result = new CollectionsYamlEditor(address.root).add({
      name: args.name,
      description: args.description,
      type: args.type,
      ...(args.include ? { include: args.include } : {}),
      ...(args.exclude ? { exclude: args.exclude } : {}),
      ...(Object.keys(env).length > 0 ? { env } : {}),
      ...(args.docDriftIgnore === true ? { docDriftIgnore: true } : {}),
      ...(args.includeIgnored === true ? { includeIgnored: true } : {}),
    });
    const next = `tea-rags index-codebase --project ${address.alias} --collection ${args.name}`;
    if (args.json) {
      writeJson({ ...result, next });
      return;
    }
    const c = createColorizer();
    process.stdout.write(
      `${c.ok(`Declared '${args.name}'`)} in ${result.path}${result.created ? c.dim(" (created)") : ""}\n`,
    );
    process.stdout.write(`${c.dim("Index it with:")} ${next}\n`);
  } catch (err) {
    fail("add", err);
  }
}

export function runCollectionsUpdate(args: CollectionsUpdateArgs): void {
  try {
    const { registry } = newOps();
    const address = resolveProject(registry, args.project);
    const result = new CollectionsYamlEditor(address.root).update(args.name, {
      ...(args.description !== undefined ? { description: args.description } : {}),
      ...(args.type !== undefined ? { type: args.type } : {}),
      ...(args.include ? { include: args.include } : {}),
      ...(args.exclude ? { exclude: args.exclude } : {}),
      ...(args.env ? { env: parseEnvAssignments(args.env) } : {}),
      ...(args.docDriftIgnore !== undefined ? { docDriftIgnore: args.docDriftIgnore } : {}),
      ...(args.includeIgnored !== undefined ? { includeIgnored: args.includeIgnored } : {}),
    });
    // No --collection: a scope change also moves files out of main and other collections.
    const next = `tea-rags index-codebase --project ${address.alias}`;
    if (args.json) {
      writeJson({ ...result, next });
      return;
    }
    const c = createColorizer();
    process.stdout.write(`${c.ok(`Updated '${args.name}'`)} in ${result.path}\n`);
    process.stdout.write(`${c.dim("Re-index the project with:")} ${next}\n`);
  } catch (err) {
    fail("update", err);
  }
}

export async function runCollectionsRemove(args: CollectionsRemoveArgs, qdrant?: PurgeQdrantClient): Promise<void> {
  try {
    const { registry } = newOps();
    const address = resolveProject(registry, args.project);
    const config = new ProjectConfigDir(address.root).readCollections();
    const declaration = config.collections.find(({ name }) => name === args.name);
    const isDeclared = declaration !== undefined;
    if (declaration?.localOnly) {
      // Purging now would leave the declaration behind, and the next run would rebuild the index.
      throw new Error(
        `'${args.name}' is declared in collections.local.yml, which this command never edits — delete the entry there, then run it again to purge the index`,
      );
    }
    const child = address.parent ? registry.findChild(address.parent.collectionName, args.name) : undefined;
    if (!isDeclared && !child) {
      const names = config.collections.map((declaration) => declaration.name);
      throw new Error(
        `'${args.name}' is neither declared nor registered for '${address.alias}' — declared: ${names.length > 0 ? names.join(", ") : "(none)"}`,
      );
    }

    const declarationRemoved = isDeclared ? new CollectionsYamlEditor(address.root).remove(args.name).removed : false;
    const c = createColorizer();
    if (!args.json && declarationRemoved) {
      process.stdout.write(`${c.ok(`Removed '${args.name}' from collections.yml`)}\n`);
    }
    if (!child) {
      if (args.json) writeJson({ name: args.name, declarationRemoved, purged: false, keptAsOrphan: false });
      return;
    }
    if (args.keepData) {
      if (args.json) {
        writeJson({ name: args.name, declarationRemoved, purged: false, keptAsOrphan: true });
        return;
      }
      process.stdout.write(
        `${c.warn(`Index '${child.collectionName}' kept — it is now an orphan. 'tea-rags collections remove ${address.alias} ${args.name}' purges it.`)}\n`,
      );
      return;
    }
    const purge = await purgeChild(child, registry, qdrant, Boolean(args.json));
    registry.remove(child.collectionName);
    if (args.json) writeJson({ name: args.name, declarationRemoved, purged: true, keptAsOrphan: false, purge });
  } catch (err) {
    fail("remove", err);
  }
}

/**
 * Purge one child's footprint. Text mode narrates it (`purgeChildFootprint`);
 * JSON mode runs the same saga silently and hands the report back for the payload.
 */
async function purgeChild(
  child: CollectionEntry,
  registry: CollectionRegistry,
  qdrant: PurgeQdrantClient | undefined,
  json: boolean,
): Promise<FootprintPurgeOutcome | undefined> {
  if (!json) {
    await purgeChildFootprint(child, registry, qdrant);
    return undefined;
  }
  const client = qdrant ?? (await defaultQdrant());
  return purgeCollectionFootprint({ collectionName: child.collectionName, registry, path: child.path }, client);
}

const projectPositional = (y: Argv): Argv =>
  y.positional("project", { type: "string", demandOption: true, describe: "Project alias or path" });

export const collectionsCommand: CommandModule = {
  command: "collections",
  describe: "Manage a project's sub-collections (list | suggest | add | update | remove).",
  builder: (yargs: Argv) =>
    yargs
      .command<CollectionsListArgs>(
        "list <project>",
        "Declared and registered sub-collections of a project, with their state",
        (y) => projectPositional(y).option("json", { type: "boolean", default: false, describe: "Output as JSON" }),
        (argv) => {
          runCollectionsList({ project: argv.project, json: argv.json });
        },
      )
      .command<CollectionsSuggestArgs>(
        "suggest <project>",
        "Propose sub-collections from the project's admitted files (read-only)",
        (y) => projectPositional(y).option("json", { type: "boolean", default: false, describe: "Output as JSON" }),
        async (argv) => runCollectionsSuggest({ project: argv.project, json: argv.json }),
      )
      .command<CollectionsAddArgs>(
        "add <project> <name>",
        "Declare a sub-collection in .tea-rags/collections.yml (does not index)",
        (y) =>
          projectPositional(y)
            .positional("name", { type: "string", demandOption: true, describe: "Collection name" })
            .option("type", { choices: COLLECTION_CONTENT_TYPES, demandOption: true, describe: "Content type" })
            .option("description", { type: "string", demandOption: true, describe: "What the collection holds" })
            .option("include", {
              type: "array",
              string: true,
              describe: `Include globs (required; --type recipes defaults to ${DEFAULT_RECIPES_INCLUDE.join(" ")})`,
            })
            .option("exclude", { type: "array", string: true, describe: "Exclude globs" })
            .option("env", {
              type: "array",
              string: true,
              describe: "KEY=VALUE recorded in the declaration (repeatable)",
            })
            .option("include-ignored", {
              type: "boolean",
              describe: "Include Git-ignored matches, respecting .contextignore",
            })
            .option("doc-drift-ignore", { type: "boolean", describe: "Keep this collection out of doc drift" })
            .option("json", { type: "boolean", default: false, describe: "Output as JSON" })
            .check(({ type, include }) => {
              if (include === undefined && type !== "recipes") throw new Error("Missing required argument: include");
              return true;
            }),
        (argv) => {
          runCollectionsAdd({
            includeIgnored: argv.includeIgnored,
            project: argv.project,
            name: argv.name,
            type: argv.type,
            description: argv.description,
            ...(argv.include ? { include: argv.include } : {}),
            ...(argv.exclude ? { exclude: argv.exclude } : {}),
            ...(argv.env ? { env: argv.env } : {}),
            ...(argv.docDriftIgnore !== undefined ? { docDriftIgnore: argv.docDriftIgnore } : {}),
            json: argv.json,
          });
        },
      )
      .command<CollectionsUpdateArgs>(
        "update <project> <name>",
        "Replace fields of a declared sub-collection; --include/--exclude/--env replace the whole list (does not index)",
        (y) =>
          projectPositional(y)
            .positional("name", { type: "string", demandOption: true, describe: "Collection name" })
            .option("type", { choices: COLLECTION_CONTENT_TYPES, describe: "Content type" })
            .option("description", { type: "string", describe: "What the collection holds" })
            .option("include", { type: "array", string: true, describe: "Include globs (replaces the list)" })
            .option("exclude", { type: "array", string: true, describe: "Exclude globs (replaces the list)" })
            .option("env", {
              type: "array",
              string: true,
              describe: "KEY=VALUE (replaces the env map; repeatable)",
            })
            .option("include-ignored", {
              type: "boolean",
              describe: "Include Git-ignored matches, respecting .contextignore",
            })
            .option("doc-drift-ignore", {
              type: "boolean",
              describe: "true keeps the collection out of doc drift; false removes docDrift.ignore",
            })
            .option("json", { type: "boolean", default: false, describe: "Output as JSON" }),
        (argv) => {
          runCollectionsUpdate({
            includeIgnored: argv.includeIgnored,
            project: argv.project,
            name: argv.name,
            ...(argv.description !== undefined ? { description: argv.description } : {}),
            ...(argv.type !== undefined ? { type: argv.type } : {}),
            ...(argv.include ? { include: argv.include } : {}),
            ...(argv.exclude ? { exclude: argv.exclude } : {}),
            ...(argv.env ? { env: argv.env } : {}),
            ...(argv.docDriftIgnore !== undefined ? { docDriftIgnore: argv.docDriftIgnore } : {}),
            json: argv.json,
          });
        },
      )
      .command<CollectionsRemoveArgs>(
        "remove <project> <name>",
        "Drop a sub-collection's declaration and purge its index (--keep-data leaves the index as an orphan)",
        (y) =>
          projectPositional(y)
            .positional("name", { type: "string", demandOption: true, describe: "Collection name" })
            .option("keep-data", { type: "boolean", default: false, describe: "Edit collections.yml only" })
            .option("json", { type: "boolean", default: false, describe: "Output as JSON" }),
        async (argv) =>
          runCollectionsRemove({ project: argv.project, name: argv.name, keepData: argv.keepData, json: argv.json }),
      )
      .demandCommand(1)
      .strict(),
  handler: () => {
    // never reached — yargs delegates to subcommands
  },
};
