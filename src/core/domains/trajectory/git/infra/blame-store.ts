/**
 * bd tea-rags-mcp-v2mlw — persistent tier of the OID-keyed blame cache.
 *
 * Same persistence discipline as GitCommitDiscoveryStore (atomic tmp+rename,
 * oversized → skip save, ANY load/validation failure → null silent rebuild,
 * sync node:fs, sha256(repoRoot).slice(0,16) repo dir), with three deliberate
 * DIFFERENCES:
 *
 *   1. baseDir = <data dir>/git-blame — a SIBLING of git-discovery/, NOT the
 *      same dir: the discovery store's stale-HEAD sweep unlinks every other
 *      *.json inside its own repo dir on save and would delete the blame file.
 *   2. ONE file per repo (`<baseDir>/<hash16>/blame.json`), NOT HEAD-keyed —
 *      entries are keyed by file blob OID and deliberately survive HEAD moves
 *      (that is the whole point: an unchanged file's blame is valid across
 *      commits). No stale-file sweep needed — the single file IS the size
 *      story: over `maxBytes` the save EVICTS the files whose newest line is
 *      oldest (bd tea-rags-mcp-61gt2) instead of skipping. The old skip froze
 *      a monolith's store at its last under-cap state — taxdome's 128 MiB cap
 *      was hit around 2026-09-27 and every run after it re-blamed ~22k files
 *      (~20 min) while the on-disk cache went stale forever.
 *   3. Persisted shape is NORMALIZED: blame lines are bulky, and one commit's
 *      author/email/timestamp repeats on every line it owns — the commit
 *      table dedupes them per sha (~5x smaller than raw BlameLine[] JSON).
 *      DEFAULT_MAX_BYTES is doubled vs the discovery store (128 MB): blame is
 *      heavier than the commit matrix even normalized.
 */

import { createHash } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

import { writeFileAtomicSync } from "../../../../adapters/filesystem/atomic-file-write.js";
import type { BlameLine } from "../../../../adapters/vcs/index.js";
import { isDebug } from "../../../../primitives/diagnostics/index.js";
import { mailmapStampMatches, readMailmapFingerprint, resolveRepoIdentity } from "../history/index.js";

const DEFAULT_MAX_BYTES = 128 * 1024 * 1024;

/** On-disk shape v1 — commit table + per-file [lineNumber, sha] pairs. */
interface PersistedGitBlame {
  version: 1;
  /**
   * Repo IDENTITY, not the working tree: the shared git dir when git can
   * resolve it, else the path handed in. Linked worktrees of one repo share
   * an object database, so they resolve to the same value and thus one cache
   * namespace. Files written before that fix carry a working-tree path here
   * and are still read via the legacy-layout fallback in `load`.
   */
  repoRoot: string;
  commits: Record<string, { author: string; authorEmail: string; timestamp: number }>;
  files: Record<string, { oid: string; lines: [lineNumber: number, sha: string][] }>;
  /**
   * `.mailmap` fingerprint the blame authors were read under; absent = no
   * mailmap. An OID-keyed entry outlives HEAD moves, so without this stamp a
   * new mailmap would never reach an unchanged file (`mailmap-fingerprint.ts`).
   */
  mailmap?: string;
}

function isValidCommitEntry(value: unknown): value is PersistedGitBlame["commits"][string] {
  if (typeof value !== "object" || value === null) return false;
  const commit = value as Record<string, unknown>;
  return (
    typeof commit.author === "string" && typeof commit.authorEmail === "string" && typeof commit.timestamp === "number"
  );
}

function isValidLinePair(value: unknown): value is [number, string] {
  return Array.isArray(value) && value.length === 2 && typeof value[0] === "number" && typeof value[1] === "string";
}

/** Atomic tmp+rename write of a serialized payload (both save paths share it). */
function writeAndRename(target: string, data: string): void {
  mkdirSync(dirname(target), { recursive: true });
  writeFileAtomicSync(target, data);
}

/**
 * Drop the files whose newest line is OLDEST until the estimated serialized
 * size fits `budgetBytes`, then rebuild the commit table from what survived
 * (shas referenced only by dropped files leave it too). Skipped-over entries
 * let smaller newer files still fit. Null when nothing fits — the caller
 * keeps the previous on-disk file (the pre-eviction skip behaviour).
 */
function evictOldestBlameEntries(payload: PersistedGitBlame, budgetBytes: number): PersistedGitBlame | null {
  const stamped = Object.entries(payload.files).map(([relPath, file]) => {
    let newest = 0;
    for (const [, sha] of file.lines) {
      const ts = payload.commits[sha]?.timestamp ?? 0;
      if (ts > newest) newest = ts;
    }
    return { relPath, file, newest, cost: JSON.stringify(relPath).length + JSON.stringify(file).length + 1 };
  });
  stamped.sort((a, b) => b.newest - a.newest || b.cost - a.cost);
  const commits: PersistedGitBlame["commits"] = {};
  const files: PersistedGitBlame["files"] = {};
  let bytes = 0;
  for (const entry of stamped) {
    if (bytes + entry.cost > budgetBytes) continue;
    files[entry.relPath] = entry.file;
    for (const [, sha] of entry.file.lines) commits[sha] ??= payload.commits[sha];
    bytes += entry.cost;
  }
  if (Object.keys(files).length === 0) return null;
  return { ...payload, commits, files };
}

export class GitBlameStore {
  private readonly baseDir: string;

  constructor(
    baseDir?: string,
    private readonly maxBytes = DEFAULT_MAX_BYTES,
  ) {
    // Existing repo convention for app data (adapters/qdrant/embedded/download.ts).
    this.baseDir = baseDir ?? join(process.env.TEA_RAGS_DATA_DIR ?? join(homedir(), ".tea-rags"), "git-blame");
  }

  /**
   * Load the repo's persisted blame map; null on ANY failure (silent rebuild).
   *
   * Reads the shared-git-dir namespace first, then falls back to the pre-fix
   * per-working-tree layout so a cache warmed by an older release survives the
   * upgrade (on the next save it is rewritten under the shared identity).
   */
  load(repoRoot: string): Map<string, { oid: string; lines: BlameLine[] }> | null {
    const identity = resolveRepoIdentity(repoRoot);
    const mailmap = readMailmapFingerprint(repoRoot);
    return this.read(identity, mailmap) ?? (identity === repoRoot ? null : this.read(repoRoot, mailmap));
  }

  private read(identity: string, mailmap: string): Map<string, { oid: string; lines: BlameLine[] }> | null {
    try {
      const parsed: unknown = JSON.parse(readFileSync(this.blamePath(identity), "utf8"));
      const snapshot = this.validate(parsed, identity, mailmap);
      if (!snapshot) return null;
      const result = new Map<string, { oid: string; lines: BlameLine[] }>();
      for (const [relPath, file] of Object.entries(snapshot.files)) {
        const lines: BlameLine[] = file.lines.map(([lineNumber, sha]) => {
          const commit = snapshot.commits[sha];
          return {
            lineNumber,
            sha,
            author: commit.author,
            authorEmail: commit.authorEmail,
            timestamp: commit.timestamp,
          };
        });
        result.set(relPath, { oid: file.oid, lines });
      }
      return result;
    } catch (error) {
      this.debugLog("load", error);
      return null;
    }
  }

  /** Persist the repo's blame map, normalized. Best-effort: failures only log. */
  save(repoRoot: string, files: ReadonlyMap<string, { oid: string; lines: BlameLine[] }>): void {
    try {
      const commits: PersistedGitBlame["commits"] = {};
      const persistedFiles: PersistedGitBlame["files"] = {};
      for (const [relPath, file] of files) {
        const lines: [number, string][] = [];
        for (const line of file.lines) {
          commits[line.sha] ??= { author: line.author, authorEmail: line.authorEmail, timestamp: line.timestamp };
          lines.push([line.lineNumber, line.sha]);
        }
        persistedFiles[relPath] = { oid: file.oid, lines };
      }
      const identity = resolveRepoIdentity(repoRoot);
      const mailmap = readMailmapFingerprint(repoRoot);
      const payload: PersistedGitBlame = {
        version: 1,
        repoRoot: identity,
        commits,
        files: persistedFiles,
        ...(mailmap !== "" ? { mailmap } : {}),
      };
      const data = JSON.stringify(payload);
      if (Buffer.byteLength(data) > this.maxBytes) {
        // bd tea-rags-mcp-61gt2: a monolith's blame map sits ON the cap, and the
        // old skip froze the store at its last under-cap state — every file
        // changed since then re-blamed on every run (taxdome: 22k cold blames,
        // ~20 min, from 2026-09-27 on). Evict the entries whose newest line is
        // OLDEST until the estimate fits: a dormant file's blame costs one
        // pooled ~60 ms spawn the next time it is asked for; a frozen store
        // costs that for a fifth of the corpus every run.
        const evicted = evictOldestBlameEntries(payload, Math.floor(this.maxBytes * 0.85));
        if (!evicted) return; // Still over after eviction — nothing sane to keep.
        const trimmed = JSON.stringify(evicted);
        if (Buffer.byteLength(trimmed) > this.maxBytes) return;
        writeAndRename(this.blamePath(identity), trimmed);
        return;
      }

      writeAndRename(this.blamePath(identity), data);
    } catch (error) {
      // Best-effort persistence: a failed save only costs the next run a rebuild.
      this.debugLog("save", error);
    }
  }

  private blamePath(identity: string): string {
    return join(this.baseDir, createHash("sha256").update(identity).digest("hex").slice(0, 16), "blame.json");
  }

  /**
   * ANY validation failure → null (silent rebuild semantics). The identity
   * equality check guards against sha256-prefix collisions between repos;
   * the referenced-sha check guards a truncated/hand-edited commit table.
   */
  private validate(parsed: unknown, identity: string, mailmap: string): PersistedGitBlame | null {
    if (typeof parsed !== "object" || parsed === null) return null;
    const snapshot = parsed as Record<string, unknown>;
    if (snapshot.version !== 1) return null;
    if (snapshot.repoRoot !== identity) return null;
    // Blame authors were read under another .mailmap → stale identities (bd tea-rags-mcp-nsxzh).
    if (!mailmapStampMatches(snapshot.mailmap, mailmap)) return null;
    if (typeof snapshot.commits !== "object" || snapshot.commits === null) return null;
    if (typeof snapshot.files !== "object" || snapshot.files === null) return null;
    const commits = snapshot.commits as Record<string, unknown>;
    for (const commit of Object.values(commits)) {
      if (!isValidCommitEntry(commit)) return null;
    }
    for (const file of Object.values(snapshot.files as Record<string, unknown>)) {
      if (typeof file !== "object" || file === null) return null;
      const entry = file as Record<string, unknown>;
      if (typeof entry.oid !== "string") return null;
      if (!Array.isArray(entry.lines)) return null;
      for (const pair of entry.lines) {
        if (!isValidLinePair(pair)) return null;
        if (!(pair[1] in commits)) return null; // every referenced sha must resolve
      }
    }
    return snapshot as unknown as PersistedGitBlame;
  }

  private debugLog(op: string, error: unknown): void {
    if (isDebug()) {
      console.error(`[GitEnrich] blame store ${op} failed:`, error instanceof Error ? error.message : error);
    }
  }
}
