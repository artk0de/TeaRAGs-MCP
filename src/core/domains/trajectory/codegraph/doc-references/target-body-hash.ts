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
import type { DocTargetHashRow, SymbolLineRange } from "../../../../contracts/types/codegraph-storage.js";
import type { SymbolDefinition } from "../../../../contracts/types/codegraph.js";
import { fileContentHash } from "../../../../primitives/ids/index.js";
import { DirectoryMembershipIndex } from "./directory-membership.js";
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
  private definitionsByKey: Map<string, SymbolDefinition[]> | undefined;
  private membership: DirectoryMembershipIndex | undefined;

  constructor(private readonly input: DocTargetHashesInput) {
    this.current = new Map(input.stored);
  }

  /** Recompute the stored keys of every file whose content moved since they were hashed. */
  refreshChangedFiles(): void {
    const keysByFile = new Map<string, string[]>();
    for (const key of this.input.stored.keys()) {
      const target = decodeDocTargetKey(key);
      // A directory key is not a file's: `refreshDirectories` owns it.
      if (target === null || target.kind === "directory") continue;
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

  /** The current hash of `key`, hashing a target new to the table; `undefined` when it has none. */
  hashOf(key: string): string | undefined {
    const known = this.current.get(key);
    if (known !== undefined) return known;
    const target = decodeDocTargetKey(key);
    if (target === null || this.pendingRemoved.has(key)) return undefined;
    const hash = this.compute(key);
    if (hash === undefined || hash === null) return undefined;
    this.set(key, hash);
    // A directory has no content of its own, so no file baseline rides with it.
    if (target.kind === "directory") return hash;
    const fileKey = encodeDocTargetKey({ kind: "file", relPath: target.relPath });
    if (!this.current.has(fileKey)) {
      const contentHash = this.contentHashOf(target.relPath);
      if (contentHash !== undefined) this.set(fileKey, contentHash);
    }
    return hash;
  }

  /**
   * The line ranges a symbol target's hash covers; `undefined` for a file
   * target, an unknown symbol, or one hashed as its whole file (a definition
   * without lines).
   */
  definitionRanges(key: string): DefinitionLines[] | undefined {
    const target = decodeDocTargetKey(key);
    if (target?.kind !== "symbol") return undefined;
    const ranges: DefinitionLines[] = [];
    for (const { startLine, endLine } of this.definitionsOf(key)) {
      if (startLine === undefined || endLine === undefined) return undefined;
      ranges.push({ startLine, endLine });
    }
    return ranges.length > 0 ? ranges : undefined;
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
   * The key's hash now: `undefined` = the target does not exist (or, for a
   * directory, the map is incomplete), `null` = its file cannot be read.
   */
  private compute(key: string): string | undefined | null {
    const target = decodeDocTargetKey(key);
    if (target === null) return undefined;
    if (target.kind === "directory") {
      return this.input.fileContentHashesComplete ? this.directoryIndex().hashOf(target.relPath) : undefined;
    }
    if (this.isGone(target.relPath)) return undefined;
    if (target.kind === "file") return this.contentHashOf(target.relPath) ?? null;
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
