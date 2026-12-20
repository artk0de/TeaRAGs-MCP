/**
 * Directory membership (bd tea-rags-mcp-bwilt): what a doc section citing a
 * directory is stamped against.
 *
 * A directory's membership is its DIRECT level only — the files directly in it,
 * the type declarations those files hold, and its immediate subdirectories:
 *
 *   f\u0000<name>                   each file directly in dir
 *   e\u0000<name>\u0000<fqName>     each entity of such a file
 *   d\u0000<name>                   each immediate subdirectory
 *
 * The hash is a sha256 over those lines sorted by UTF-16 code unit. Body edits,
 * member-level changes, functions, constants and anything below the direct
 * level do not move it — members are the symbol target's job.
 *
 * Pure: the caller hands in the file set (the run's hashed files, the docs
 * sub-collection files, the symbol rows' files) and the symbol rows.
 */
import type { SymbolDefinition, SymbolDefinitionKind } from "../../../../contracts/types/codegraph.js";
import { fileContentHash } from "../../../../primitives/ids/index.js";

/** What a membership index is built from. */
export interface DirectoryMembershipInput {
  filePaths: Iterable<string>;
  symbols: readonly SymbolDefinition[];
  /** Doc files contribute an `f` line only, never entities. */
  isDocFile: (relPath: string) => boolean;
}

const SEPARATOR = "\u0000";

/** Kinds that declare a type — the entity kinds of a directory's membership. */
const ENTITY_KINDS: ReadonlySet<SymbolDefinitionKind> = new Set(["class", "interface", "enum", "type_alias", "module"]);

/** Kinds whose nested declarations are members, not entities; a `module` is transparent. */
const TYPE_SCOPE_KINDS: ReadonlySet<SymbolDefinitionKind> = new Set(["class", "interface", "enum", "type_alias"]);

/** The namespace separators an fqName joins its scope with, across languages. */
export const SCOPE_SEPARATORS = ["::", ".", "\\"] as const;

/**
 * Whether `def` is an entity of its file's membership: a type declaration that
 * is not a schema column and is not nested inside another type of the file.
 * `typeScopes` holds the fqNames of the file's class / interface / enum /
 * type_alias definitions; a scope prefix naming one of them makes `def` a
 * member of that type.
 */
export function isDirectoryMembershipEntity(def: SymbolDefinition, typeScopes: ReadonlySet<string>): boolean {
  if (def.symbolKind === undefined || !ENTITY_KINDS.has(def.symbolKind)) return false;
  if (def.isSchemaColumn === true) return false;
  for (let length = 1; length <= def.scope.length; length++) {
    const prefix = def.scope.slice(0, length);
    if (SCOPE_SEPARATORS.some((separator) => typeScopes.has(prefix.join(separator)))) return false;
  }
  return true;
}

interface DirectoryEntries {
  files: Set<string>;
  subdirs: Set<string>;
}

/** Parent directory and base name of a POSIX relPath; root files have parent "". */
function splitRelPath(relPath: string): { parent: string; name: string } {
  const slash = relPath.lastIndexOf("/");
  return slash === -1
    ? { parent: "", name: relPath }
    : { parent: relPath.slice(0, slash), name: relPath.slice(slash + 1) };
}

function compareCodeUnits(a: string, b: string): number {
  if (a < b) return -1;
  return a > b ? 1 : 0;
}

/**
 * One pass over the file set and the symbol rows, then a membership hash per
 * directory in O(entries of that directory).
 */
export class DirectoryMembershipIndex {
  private readonly directories = new Map<string, DirectoryEntries>();
  private readonly entitiesByFile = new Map<string, Set<string>>();

  constructor(input: DirectoryMembershipInput) {
    const files = new Set(input.filePaths);
    for (const def of input.symbols) files.add(def.relPath);
    for (const relPath of files) this.addFile(relPath);
    this.indexEntities(input.symbols, input.isDocFile);
  }

  /** The membership hash of `dir`; `undefined` when no known file lies at any depth below it. */
  hashOf(dir: string): string | undefined {
    const lines = this.linesOf(dir);
    return lines === undefined ? undefined : fileContentHash(lines.join("\n"));
  }

  /** The membership lines of `dir` that {@link hashOf} hashes, sorted by UTF-16 code unit — a snapshot's lines. */
  linesOf(dir: string): string[] | undefined {
    const entries = this.directories.get(dir);
    if (entries === undefined) return undefined;
    const lines: string[] = [];
    for (const name of entries.files) {
      lines.push(["f", name].join(SEPARATOR));
      const entities = this.entitiesByFile.get(dir === "" ? name : `${dir}/${name}`);
      for (const fqName of entities ?? []) lines.push(["e", name, fqName].join(SEPARATOR));
    }
    for (const name of entries.subdirs) lines.push(["d", name].join(SEPARATOR));
    return lines.sort(compareCodeUnits);
  }

  private addFile(relPath: string): void {
    const { parent, name } = splitRelPath(relPath);
    this.entriesOf(parent).files.add(name);
    let child = parent;
    while (child !== "") {
      const up = splitRelPath(child);
      const entries = this.entriesOf(up.parent);
      if (entries.subdirs.has(up.name)) return;
      entries.subdirs.add(up.name);
      child = up.parent;
    }
  }

  private entriesOf(dir: string): DirectoryEntries {
    let entries = this.directories.get(dir);
    if (entries === undefined) {
      entries = { files: new Set(), subdirs: new Set() };
      this.directories.set(dir, entries);
    }
    return entries;
  }

  private indexEntities(definitions: readonly SymbolDefinition[], isDocFile: (relPath: string) => boolean): void {
    const byFile = new Map<string, SymbolDefinition[]>();
    for (const def of definitions) {
      if (isDocFile(def.relPath)) continue;
      const defs = byFile.get(def.relPath);
      if (defs === undefined) byFile.set(def.relPath, [def]);
      else defs.push(def);
    }
    for (const [relPath, defs] of byFile) {
      const typeScopes = new Set(
        defs
          .filter((def) => def.symbolKind !== undefined && TYPE_SCOPE_KINDS.has(def.symbolKind) && !def.isSchemaColumn)
          .map((def) => def.fqName),
      );
      const entities = new Set(defs.filter((def) => isDirectoryMembershipEntity(def, typeScopes)).map((d) => d.fqName));
      if (entities.size > 0) this.entitiesByFile.set(relPath, entities);
    }
  }
}

/** The membership hash of `dir` over a one-off index; build a {@link DirectoryMembershipIndex} for many lookups. */
export function directoryMembershipHash(dir: string, input: DirectoryMembershipInput): string | undefined {
  return new DirectoryMembershipIndex(input).hashOf(dir);
}
