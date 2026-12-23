/**
 * The current hashes of doc drift targets (bd tea-rags-mcp-ltqx3, spec
 * decision 3) — the `cg_doc_target_hashes` side a section's stamps are
 * compared with.
 *
 *   - A symbol target hashes its BODY: its file's text over the definition's
 *     1-based inclusive `startLine..endLine` (`cg_symbols`), trimmed. Several
 *     definitions under one key (overloads in one file) hash together, in line
 *     order. A pure line shift moves no body hash. A definition without a line
 *     range falls back to the file's content hash.
 *   - A file target hashes the file's content: the run's content hash
 *     (`fileContentHashes`, the synchronizer's sha256), never rehashed when
 *     the run has it. Only a code file is a file target (`isDocDriftFileTarget`):
 *     directories and doc files are not.
 *   - A directory target (bd tea-rags-mcp-bwilt) hashes its direct-level
 *     membership (`directory-membership.ts`), and only on a complete file map:
 *     a partial map keeps the stored hash, and a first citation on it gets none.
 *   - A surface target (bd tea-rags-mcp-bwilt.2) hashes a type's member
 *     surface (`member-surface.ts`). When no definition of the id is a type
 *     kind any more, it hashes the symbol body instead, until the doc next
 *     re-extracts and cites a symbol key.
 *   - A lines target hashes the bodies of the innermost definitions covering
 *     its range (`coveringSymbolsOf`), at hash time; the file's content hash
 *     when nothing covers it or the range runs past the file's last line.
 *   - An env target (bd tea-rags-mcp-rgogz) hashes the expressions reading the
 *     variable (`EnvVariableInventory#expressionHashOf`), only when the read
 *     inventory speaks for every file: a partial one keeps the stored hash and
 *     gives a first citation none.
 *   - Every directory and surface hash computed leaves its snapshot lines in
 *     {@link DocTargetHashes#takeSnapshots}, so `review_docs` can diff them.
 *
 * Incremental by a per-file baseline: every file holding a stored symbol key
 * also holds its file key, whose stored hash is the content hash the keys were
 * last computed from. A completion recomputes exactly the files whose baseline
 * differs from the run's hash; a file the complete map no longer names loses
 * every key; a target no longer defined loses its key. A file it cannot read is
 * left as stored, baseline included, so the next completion retries it. Keys
 * newly cited by a stamp are hashed on demand ({@link DocTargetHashes#hashOf}).
 * A completion that changed no tracked file and cites no new target pends
 * nothing.
 */
import type {
  DocTargetHashRow,
  DocTargetSnapshot,
  SymbolLineRange,
} from "../../../../contracts/types/codegraph-storage.js";
import type { SymbolDefinition, SymbolDefinitionKind } from "../../../../contracts/types/codegraph.js";
import { fileContentHash } from "../../../../primitives/ids/index.js";
import { DirectoryMembershipIndex } from "./directory-membership.js";
import { coveringSymbolsOf, type DocLineRange } from "./line-anchor.js";
import { isMemberSurfaceKind, memberSurfaceHash, MemberSurfaceIndex } from "./member-surface.js";
import { decodeDocTargetKey, encodeDocTargetKey } from "./target-key.js";

/** Doc files: never a drift target (spec decision 3). The one copy the doc-references domain reads. */
export const DOC_FILE = /\.mdx?$/iu;

/** A definition's 1-based inclusive line range. */
type DefinitionLines = Pick<SymbolLineRange, "startLine" | "endLine">;

/** The body hash of the definitions spanning `ranges` in `fileText`, trimmed, in line order. */
export function symbolBodyHash(fileText: string, ranges: readonly DefinitionLines[]): string {
  const lines = fileText.split("\n");
  const bodies = [...ranges]
    .sort((a, b) => a.startLine - b.startLine || a.endLine - b.endLine)
    .map((range) =>
      lines
        .slice(range.startLine - 1, range.endLine)
        .join("\n")
        .trim(),
    );
  return fileContentHash(bodies.join("\n"));
}

/** A link target that is a drift target: a resolved file that is not a doc. Directories never resolve as files. */
export function isDocDriftFileTarget(relPath: string, isFile: (relPath: string) => boolean): boolean {
  return !DOC_FILE.test(relPath) && isFile(relPath);
}

export interface DocTargetHashesInput {
  /** `cg_doc_target_hashes` as stored, by key. */
  stored: ReadonlyMap<string, string>;
  symbols: readonly SymbolDefinition[];
  /** The run's content-hash map; `""` = known without a hash. */
  fileContentHashes: ReadonlyMap<string, string>;
  /** True when a file missing from `fileContentHashes` is gone. */
  fileContentHashesComplete: boolean;
  /** One project file's text, `undefined` when it cannot be read. */
  readFile: (relPath: string) => string | undefined;
  /** Doc files contribute to a directory's membership as files, never as entities. Default: {@link DOC_FILE}. */
  isDocFile?: (relPath: string) => boolean;
  /** The docs sub-collection's files, outside `fileContentHashes` but members of their directories. */
  docFilePaths?: Iterable<string>;
  /** An env variable's hash, `undefined` when nothing reads it. Absent → the reads are partial or unknown. */
  envHashOf?: (name: string) => string | undefined;
}

/** The rows a completion writes through `replaceDocTargetHashes`. */
export interface DocTargetHashWrite {
  rows: DocTargetHashRow[];
  removedKeys: string[];
}

/** The current target hashes of one completion, with the writes that bring the stored table there. */
export class DocTargetHashes {
  private readonly current: Map<string, string>;
  private readonly pendingRows = new Map<string, string>();
  private readonly pendingRemoved = new Set<string>();
  private readonly fileTexts = new Map<string, string | undefined>();
  /** Content hashes of the files read at their committed text, overriding the run's (bd tea-rags-mcp-yvicp). */
  private readonly committedHashes = new Map<string, string>();
  private readonly pendingSnapshots = new Map<string, readonly string[]>();
  private definitionsByKey: Map<string, SymbolDefinition[]> | undefined;
  private definitionsByFile: Map<string, SymbolDefinition[]> | undefined;
  private membership: DirectoryMembershipIndex | undefined;
  private surfaces: MemberSurfaceIndex | undefined;
  private previousRecipeSurfaces: MemberSurfaceIndex | undefined;

  constructor(private readonly input: DocTargetHashesInput) {
    this.current = new Map(input.stored);
  }

  /**
   * Read these files at the given (committed) text from now on — content hash
   * and every body, surface and line hash alike (bd tea-rags-mcp-yvicp): a
   * linguist-generated file's working copy is a build's output, not what a doc
   * cites. Adopt a file before any of its targets is hashed.
   */
  adoptCommittedTexts(texts: ReadonlyMap<string, string>): void {
    for (const [relPath, text] of texts) {
      this.fileTexts.set(relPath, text);
      this.committedHashes.set(relPath, fileContentHash(text));
    }
  }

  /** Recompute the stored keys of every file whose content moved since they were hashed. */
  refreshChangedFiles(): void {
    const keysByFile = new Map<string, string[]>();
    for (const key of this.input.stored.keys()) {
      const target = decodeDocTargetKey(key);
      // Neither a directory nor an env key is a file's: `refreshDirectories` and `refreshEnvKeys` own them.
      if (target === null || target.kind === "directory" || target.kind === "env") continue;
      const keys = keysByFile.get(target.relPath) ?? [];
      keys.push(key);
      keysByFile.set(target.relPath, keys);
    }
    for (const [relPath, keys] of keysByFile) {
      const fileKey = encodeDocTargetKey({ kind: "file", relPath });
      if (this.isGone(relPath)) {
        for (const key of keys) this.remove(key);
        continue;
      }
      const contentHash = this.contentHashOf(relPath);
      if (contentHash === undefined || this.input.stored.get(fileKey) === contentHash) continue;
      const fresh = new Map<string, string | undefined | null>(keys.map((key) => [key, this.compute(key)]));
      // An unreadable body leaves the whole file as stored, so the next completion retries it.
      if ([...fresh.values()].some((hash) => hash === null)) continue;
      fresh.set(fileKey, contentHash);
      for (const [key, hash] of fresh) {
        if (hash === undefined || hash === null) this.remove(key);
        else this.set(key, hash);
      }
    }
  }

  /**
   * Recompute every stored directory key's membership hash — only on a
   * complete file map: a partial one would flap the hash between runs. A
   * directory with no known file at any depth below it loses its key.
   */
  refreshDirectories(): void {
    if (!this.input.fileContentHashesComplete) return;
    for (const key of this.input.stored.keys()) {
      if (decodeDocTargetKey(key)?.kind !== "directory") continue;
      const hash = this.compute(key);
      if (hash === undefined || hash === null) this.remove(key);
      else this.set(key, hash);
    }
  }

  /** Recompute every stored env key; one nothing reads any more loses it. Partial reads leave them stored. */
  refreshEnvKeys(): void {
    if (this.input.envHashOf === undefined) return;
    for (const key of this.input.stored.keys()) {
      const target = decodeDocTargetKey(key);
      if (target?.kind !== "env") continue;
      const hash = this.input.envHashOf(target.name);
      if (hash === undefined) this.remove(key);
      else this.set(key, hash);
    }
  }

  /**
   * Recompute every stored surface key, its file changed or not — the recipe
   * migration (bd tea-rags-mcp-lfj89): a surface hash that moved without its
   * code moving would otherwise stay stored under the old recipe until the
   * file next changes. An unreadable file keeps its stored hash.
   */
  refreshSurfaceKeys(): void {
    for (const key of this.input.stored.keys()) {
      if (decodeDocTargetKey(key)?.kind !== "surface") continue;
      const hash = this.compute(key);
      if (hash === undefined) this.remove(key);
      else if (hash !== null) this.set(key, hash);
    }
  }

  /**
   * The revision-11 hash of a surface key — private members still counted —
   * over the current code; `undefined` for any other key and for a surface
   * with no type-kind definition left. Read only by the stamp migration.
   */
  previousRecipeSurfaceHashOf(key: string): string | undefined {
    const target = decodeDocTargetKey(key);
    if (target?.kind !== "surface" || this.isGone(target.relPath)) return undefined;
    this.previousRecipeSurfaces ??= new MemberSurfaceIndex({
      definitions: this.input.symbols,
      readFile: (relPath) => this.textOf(relPath),
      includesPrivateMembers: true,
    });
    const lines = this.previousRecipeSurfaces.linesOf(target.relPath, target.symbolId);
    return lines === undefined ? undefined : memberSurfaceHash(lines);
  }

  /** The current hash of `key`, hashing a target new to the table; `undefined` when it has none. */
  hashOf(key: string): string | undefined {
    const known = this.current.get(key);
    if (known !== undefined) return known;
    const target = decodeDocTargetKey(key);
    if (target === null || this.pendingRemoved.has(key)) return undefined;
    const hash = this.compute(key);
    if (hash === undefined || hash === null) return undefined;
    this.set(key, hash);
    // Neither a directory nor an env variable has a file of its own, so no file baseline rides with it.
    if (target.kind === "directory" || target.kind === "env") return hash;
    const fileKey = encodeDocTargetKey({ kind: "file", relPath: target.relPath });
    if (!this.current.has(fileKey)) {
      const contentHash = this.contentHashOf(target.relPath);
      if (contentHash !== undefined) this.set(fileKey, contentHash);
    }
    return hash;
  }

  /**
   * The line ranges a target's hash covers, what the historical baseline
   * blames: a symbol's definition ranges; a surface's header, residual and
   * member header lines (spec §7), or its body ranges after a kind change; a
   * lines key's covering ranges. `undefined` for a file or directory target,
   * an unknown symbol, and anything hashed as its whole file.
   */
  definitionRanges(key: string): DefinitionLines[] | undefined {
    const target = decodeDocTargetKey(key);
    if (target === null) return undefined;
    switch (target.kind) {
      case "symbol":
        return this.bodyRangesOf(key);
      case "surface": {
        const { relPath, symbolId } = target;
        if (this.surfaceIndex().linesOf(relPath, symbolId) !== undefined) {
          return this.surfaceIndex().rangesOf(relPath, symbolId);
        }
        return this.bodyRangesOf(encodeDocTargetKey({ kind: "symbol", relPath, symbolId }));
      }
      case "lines": {
        const covering = this.coveringOf(target.relPath, target);
        return covering === null || covering === undefined || covering.length === 0 ? undefined : covering;
      }
      case "file":
      case "directory":
      case "env":
        return undefined;
    }
  }

  /**
   * The definition kind a mention of (relPath, symbolId) is keyed by (spec
   * §2): a member-surface kind when any definition under that id is one, else
   * the first definition's kind; `undefined` when unknown.
   */
  symbolKindOf(relPath: string, symbolId: string): SymbolDefinitionKind | undefined {
    const definitions = this.definitionsOf(encodeDocTargetKey({ kind: "symbol", relPath, symbolId }));
    return definitions.find((def) => isMemberSurfaceKind(def.symbolKind))?.symbolKind ?? definitions[0]?.symbolKind;
  }

  /** The writes pending since the last take; a second take returns only what came after. */
  takeWrite(): DocTargetHashWrite {
    const write = {
      rows: [...this.pendingRows].map(([targetKey, targetHash]) => ({ targetKey, targetHash })),
      removedKeys: [...this.pendingRemoved],
    };
    this.pendingRows.clear();
    this.pendingRemoved.clear();
    return write;
  }

  /**
   * The snapshot lines of every directory and surface hash computed since the
   * last take, one per hash, in computation order; a second take returns only
   * what came after. A file, symbol or lines hash has no snapshot.
   */
  takeSnapshots(): DocTargetSnapshot[] {
    const snapshots = [...this.pendingSnapshots].map(([hash, lines]) => ({ hash, lines }));
    this.pendingSnapshots.clear();
    return snapshots;
  }

  /**
   * Leave in {@link takeSnapshots} the lines of every current directory and
   * surface hash that `storedSnapshotHashes` lacks, moved or not (spec §3 B6:
   * written on absence, so an index built before the snapshot table gains
   * them). A hash already pending is not recomputed. A stored hash the current
   * code no longer produces leaves no snapshot and keeps its row: the file
   * baseline, not this pass, decides when a key is rehashed.
   */
  backfillSnapshots(storedSnapshotHashes: ReadonlySet<string>): void {
    for (const [key, hash] of this.current) {
      if (storedSnapshotHashes.has(hash) || this.pendingSnapshots.has(hash)) continue;
      const kind = decodeDocTargetKey(key)?.kind;
      if (kind !== "directory" && kind !== "surface") continue;
      const pendingBefore = this.pendingSnapshots.size;
      const recomputed = this.compute(key);
      // Drop only the snapshot this compute added: one another key left pending stays.
      if (recomputed !== hash && typeof recomputed === "string" && this.pendingSnapshots.size > pendingBefore) {
        this.pendingSnapshots.delete(recomputed);
      }
    }
  }

  /**
   * The key's hash now: `undefined` = the target does not exist (or, for a
   * directory, the map is incomplete), `null` = its file cannot be read.
   */
  private compute(key: string): string | undefined | null {
    const target = decodeDocTargetKey(key);
    if (target === null) return undefined;
    if (target.kind === "env") return this.input.envHashOf?.(target.name);
    if (target.kind === "directory") {
      if (!this.input.fileContentHashesComplete) return undefined;
      return this.snapshotted(
        this.directoryIndex().hashOf(target.relPath),
        this.directoryIndex().linesOf(target.relPath),
      );
    }
    if (this.isGone(target.relPath)) return undefined;
    switch (target.kind) {
      case "file":
        return this.contentHashOf(target.relPath) ?? null;
      case "surface": {
        const { relPath, symbolId } = target;
        const lines = this.surfaceIndex().linesOf(relPath, symbolId);
        // No type-kind definition left (or an unreadable file): the body hash, as the symbol key would read it.
        if (lines === undefined) return this.bodyHashOf(encodeDocTargetKey({ kind: "symbol", relPath, symbolId }));
        return this.snapshotted(memberSurfaceHash(lines), lines);
      }
      case "lines": {
        const covering = this.coveringOf(target.relPath, target);
        if (covering === null) return null;
        if (covering === undefined || covering.length === 0) return this.contentHashOf(target.relPath) ?? null;
        const text = this.textOf(target.relPath);
        return text === undefined ? null : symbolBodyHash(text, covering);
      }
      case "symbol":
        return this.bodyHashOf(key);
    }
  }

  /** A symbol key's body hash: `undefined` = not defined, `null` = unreadable, the file hash for an unranged definition. */
  private bodyHashOf(key: string): string | undefined | null {
    const target = decodeDocTargetKey(key);
    if (target === null || target.kind === "env") return undefined;
    const definitions = this.definitionsOf(key);
    if (definitions.length === 0) return undefined;
    const ranges: DefinitionLines[] = [];
    for (const { startLine, endLine } of definitions) {
      if (startLine === undefined || endLine === undefined) return this.contentHashOf(target.relPath) ?? null;
      ranges.push({ startLine, endLine });
    }
    const text = this.textOf(target.relPath);
    return text === undefined ? null : symbolBodyHash(text, ranges);
  }

  /** A symbol key's definition ranges; `undefined` when unknown or any definition lacks lines. */
  private bodyRangesOf(key: string): DefinitionLines[] | undefined {
    const ranges: DefinitionLines[] = [];
    for (const { startLine, endLine } of this.definitionsOf(key)) {
      if (startLine === undefined || endLine === undefined) return undefined;
      ranges.push({ startLine, endLine });
    }
    return ranges.length > 0 ? ranges : undefined;
  }

  /**
   * The ranges of the innermost definitions of `relPath` covering `range`:
   * `null` = the file cannot be read, `undefined` = the range runs past the
   * file's last line (wholly or partly), `[]` = nothing covers it. Both of the
   * last two hash as the file (spec §5).
   */
  private coveringOf(relPath: string, range: DocLineRange): DefinitionLines[] | undefined | null {
    const text = this.textOf(relPath);
    if (text === undefined) return null;
    const lines = text.split("\n");
    const lastLine = text.endsWith("\n") ? lines.length - 1 : lines.length;
    if (range.endLine > lastLine) return undefined;
    return coveringSymbolsOf(this.definitionsOfFile(relPath), range).flatMap(({ startLine, endLine }) =>
      startLine === undefined || endLine === undefined ? [] : [{ startLine, endLine }],
    );
  }

  /** Records `lines` as the snapshot of `hash`; passes the hash through. */
  private snapshotted(hash: string | undefined, lines: readonly string[] | undefined): string | undefined {
    if (hash !== undefined && lines !== undefined) this.pendingSnapshots.set(hash, lines);
    return hash;
  }

  /** Member surfaces over the symbol rows, read through the shared file-text cache; built on first use. */
  private surfaceIndex(): MemberSurfaceIndex {
    this.surfaces ??= new MemberSurfaceIndex({
      definitions: this.input.symbols,
      readFile: (relPath) => this.textOf(relPath),
    });
    return this.surfaces;
  }

  private definitionsOfFile(relPath: string): SymbolDefinition[] {
    if (!this.definitionsByFile) {
      this.definitionsByFile = new Map();
      for (const def of this.input.symbols) {
        if (def.isSchemaColumn === true) continue;
        const defs = this.definitionsByFile.get(def.relPath) ?? [];
        defs.push(def);
        this.definitionsByFile.set(def.relPath, defs);
      }
    }
    return this.definitionsByFile.get(relPath) ?? [];
  }

  /** Membership over the run's files, the docs sub-collection and the symbol rows' files; built on first use. */
  private directoryIndex(): DirectoryMembershipIndex {
    this.membership ??= new DirectoryMembershipIndex({
      filePaths: [...this.input.fileContentHashes.keys(), ...(this.input.docFilePaths ?? [])],
      symbols: this.input.symbols,
      isDocFile: this.input.isDocFile ?? ((relPath) => DOC_FILE.test(relPath)),
    });
    return this.membership;
  }

  private isGone(relPath: string): boolean {
    return this.input.fileContentHashesComplete && !this.input.fileContentHashes.has(relPath);
  }

  /** The run's content hash of `relPath`; hashed from disk only when the run has none. */
  private contentHashOf(relPath: string): string | undefined {
    const committedHash = this.committedHashes.get(relPath);
    if (committedHash !== undefined) return committedHash;
    const runHash = this.input.fileContentHashes.get(relPath);
    if (runHash !== undefined && runHash !== "") return runHash;
    const text = this.textOf(relPath);
    return text === undefined ? undefined : fileContentHash(text);
  }

  private textOf(relPath: string): string | undefined {
    if (!this.fileTexts.has(relPath)) this.fileTexts.set(relPath, this.input.readFile(relPath));
    return this.fileTexts.get(relPath);
  }

  private definitionsOf(key: string): SymbolDefinition[] {
    if (!this.definitionsByKey) {
      this.definitionsByKey = new Map();
      for (const def of this.input.symbols) {
        if (def.isSchemaColumn === true) continue;
        const defKey = encodeDocTargetKey({ kind: "symbol", relPath: def.relPath, symbolId: def.symbolId });
        const defs = this.definitionsByKey.get(defKey) ?? [];
        defs.push(def);
        this.definitionsByKey.set(defKey, defs);
      }
    }
    return this.definitionsByKey.get(key) ?? [];
  }

  private set(key: string, hash: string): void {
    this.current.set(key, hash);
    this.pendingRemoved.delete(key);
    if (this.input.stored.get(key) === hash) this.pendingRows.delete(key);
    else this.pendingRows.set(key, hash);
  }

  private remove(key: string): void {
    this.current.delete(key);
    this.pendingRows.delete(key);
    if (this.input.stored.has(key)) this.pendingRemoved.add(key);
  }
}
