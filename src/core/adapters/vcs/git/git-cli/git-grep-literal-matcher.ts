/**
 * The `LiteralMatcher` port answered by `git grep` (bd tea-rags-mcp-d0z7b.6).
 *
 * Tracked files: one spawn, cwd = the addressed root,
 * `git grep -n -z -o -F -I [-i] -e L1 … -- [scope]`. Without `--cached` git
 * reads the WORKING TREE copy of every tracked file, so dirty edits answer with
 * their on-disk lines; `.gitignore`d files are never tracked and binary (`-I`)
 * ones never match.
 *
 * Untracked files: only those the caller lists in `untrackedPaths`, grepped by
 * `git grep --no-index … -- :(literal)<path>…` over exactly those paths — git
 * prunes its directory read to the named paths instead of walking the tree.
 * Measured on a 51k-file tree: `--untracked --exclude-standard` spent 9–20 s in
 * `read_directory`, 50 named paths 36–62 ms (load ~44). The list is first
 * filtered through the same `pathPattern` predicate, split over several spawns
 * so argv stays far below ARG_MAX, and a listed path that no longer exists is
 * simply absent from the answer. The paths are expected to be untracked; a
 * tracked one listed anyway is not reported twice. `maxHits` spans both
 * phases: the untracked spawns get only what the tracked one left.
 *
 * - `-z` NUL-terminates the path and line fields, so a path holding `:` or a
 *   newline parses unambiguously. `-o` prints only the matched literal, never
 *   the line: a minified one-line bundle costs the literal's bytes, not the
 *   bundle's. A line matching several times yields several records; they are
 *   adjacent and collapse to one hit.
 * - `--no-full-name` and `--no-color` pin the output shape against user config.
 * - Git emits paths in index order, which is the port's ordering (relativePath,
 *   then line); the hits are still sorted, so the contract does not lean on it.
 * - Reading stops at the (maxHits + 1)-th distinct line: the child is killed,
 *   output is never buffered beyond that, and `truncated` is set. Exactly
 *   `maxHits` lines is not truncated.
 * - `pathPattern` keeps the find_symbol semantics by construction: every hit is
 *   post-filtered by `compilePathPatternMatcher`, the one predicate every tool's
 *   `pathPattern` answers by. Git is handed only the pattern's literal leading
 *   DIRECTORY, a provable superset of what the glob selects — it narrows the
 *   walk on large trees and decides nothing.
 * - A root that is not a git work tree (git exits 128, "not a git repository")
 *   is re-run once with `--no-index --exclude-standard`: the same engine walks
 *   the plain directory and still honors its `.gitignore`. That keeps one
 *   matching semantics for both kinds of tree instead of a second, hand-rolled
 *   walker; the indexer serves non-git trees too, so a typed error would make
 *   `contains:` the one tool that refuses them. `untrackedPaths` is ignored
 *   there: with no index every file is already part of that walk.
 * - Exit 1 is "no match". Any other failure is a typed `InfraError`: a git that
 *   cannot be spawned → `GitCliNotFoundError`, a git silent beyond the stall
 *   window → `GitCliTimeoutError`, anything else → `GitGrepFailedError` with
 *   git's stderr in `cause`.
 */

import { spawn } from "node:child_process";
import { stat } from "node:fs/promises";

import {
  CONTAINS_LINE_TEXT_MAX_CHARS,
  type LiteralHit,
  type LiteralMatcher,
  type LiteralMatchOutcome,
  type LiteralMatchRequest,
} from "../../../../contracts/types/literal-match.js";
import {
  compilePathPatternMatcher,
  pathPatternLiteralPrefix,
  type PathPatternMatcher,
} from "../../../../primitives/paths/index.js";
import { buildGitChildProcessEnv, resolveGitExecutable } from "../git-executable.js";
import { GitCliNotFoundError, GitCliTimeoutError, GitGrepFailedError } from "./errors.js";
import { TREE_LISTING_STALL_MS } from "./exec.js";
import { trackGitChildProcess } from "./git-child-process-registry.js";

export interface GitGrepLiteralMatcherOptions {
  /** The git binary; defaults to the process-wide `resolveGitExecutable`. */
  resolveExecutable?: () => string;
  /** Kill git after this long with NO stdout (ms). A no-match walk is silent throughout. */
  stallTimeoutMs?: number;
  /** Argv bytes of untracked pathspecs one git spawn may carry before the list is split. */
  maxPathspecBytesPerSpawn?: number;
}

/** Well below macOS's 1 MiB ARG_MAX, which the environment shares. */
const DEFAULT_MAX_PATHSPEC_BYTES_PER_SPAWN = 128 * 1024;

/** Git exits 1 when nothing matched — an answer, not a failure. */
const GIT_GREP_NO_MATCH_EXIT = 1;

/** Git's exit code and stderr marker for a cwd outside any work tree. */
const GIT_NOT_A_REPOSITORY_EXIT = 128;
const GIT_NOT_A_REPOSITORY_MARKER = "not a git repository";

/**
 * Characters that end the literal directory a pattern may hand git: picomatch
 * metacharacters beyond the `* ? { [` that `pathPatternLiteralPrefix` stops at —
 * extglob `( ) ! + @ |` and the `\` escape — so the handed directory is exactly
 * what picomatch reads literally.
 */
const PICOMATCH_EXTRA_META = /[()!+@|\\]/;

type GitGrepRunResult = { kind: "answered"; outcome: LiteralMatchOutcome } | { kind: "not-a-work-tree" };

/** What every spawn of one request shares: the path filter and whether hits carry their line text. */
interface GitGrepRun {
  pathMatcher: PathPatternMatcher | undefined;
  withLineText: boolean;
}

export class GitGrepLiteralMatcher implements LiteralMatcher {
  private readonly resolveExecutable: () => string;
  private readonly stallTimeoutMs: number;
  private readonly maxPathspecBytesPerSpawn: number;

  constructor(options: GitGrepLiteralMatcherOptions = {}) {
    this.resolveExecutable = options.resolveExecutable ?? resolveGitExecutable;
    this.stallTimeoutMs = options.stallTimeoutMs ?? TREE_LISTING_STALL_MS;
    this.maxPathspecBytesPerSpawn = options.maxPathspecBytesPerSpawn ?? DEFAULT_MAX_PATHSPEC_BYTES_PER_SPAWN;
  }

  async match(request: LiteralMatchRequest): Promise<LiteralMatchOutcome> {
    // A literal spanning a newline can never sit on one line; git -F would split it into two patterns.
    const literals = request.literals.filter((literal) => literal.length > 0 && !literal.includes("\n"));
    if (literals.length === 0) return { hits: [], truncated: false };
    await assertDirectory(request.root);

    const { root, maxHits } = request;
    const pathMatcher = compilePathPatternMatcher(request.pathPattern);
    const scope = literalDirectoryScope(request.pathPattern);
    const literalArgs = [...(request.ignoreCase ? ["-i"] : []), ...literals.flatMap((literal) => ["-e", literal])];
    const scopeArgs = ["--", ...(scope ? [`:(literal)${scope}`] : [])];
    // `-o` prints only the match, one record per occurrence; the line text needs the whole line.
    const withLineText = request.withLineText === true;
    const onlyMatching = withLineText ? [] : ["-o"];
    const common = ["grep", "-n", "-z", ...onlyMatching, "-F", "-I", "--no-color", "--no-full-name"];
    const grep: GitGrepRun = { pathMatcher, withLineText };

    const tracked = await this.runGitGrep(root, [...common, ...literalArgs, ...scopeArgs], grep, maxHits);
    if (tracked.kind === "answered") {
      const listed = (request.untrackedPaths ?? []).filter(
        (relativePath) => relativePath.length > 0 && (!pathMatcher || pathMatcher(relativePath)),
      );
      if (listed.length === 0 || tracked.outcome.truncated) return tracked.outcome;
      return this.matchListedUntracked(root, [...common, "--no-index", ...literalArgs], listed, grep, {
        tracked: tracked.outcome.hits,
        maxHits,
      });
    }
    const plainArgs = [...common, "--no-index", "--exclude-standard", ...literalArgs, ...scopeArgs];
    const plain = await this.runGitGrep(root, plainArgs, grep, maxHits);
    if (plain.kind === "answered") return plain.outcome;
    throw new GitGrepFailedError(root);
  }

  /** Greps exactly the listed untracked paths, batch by batch, inside the budget the tracked hits left. */
  private async matchListedUntracked(
    root: string,
    args: string[],
    listed: readonly string[],
    grep: GitGrepRun,
    budget: { tracked: readonly LiteralHit[]; maxHits: number },
  ): Promise<LiteralMatchOutcome> {
    const hits = [...budget.tracked];
    const seen = new Set(hits.map(literalHitKey));
    for (const batch of batchLiteralPathspecs(listed, this.maxPathspecBytesPerSpawn)) {
      const run = await this.runGitGrep(root, [...args, "--", ...batch], grep, budget.maxHits - hits.length);
      if (run.kind !== "answered") throw new GitGrepFailedError(root);
      for (const hit of run.outcome.hits) {
        if (seen.has(literalHitKey(hit))) continue;
        seen.add(literalHitKey(hit));
        hits.push(hit);
      }
      if (run.outcome.truncated) return { hits: hits.sort(compareLiteralHits), truncated: true };
    }
    return { hits: hits.sort(compareLiteralHits), truncated: false };
  }

  private async runGitGrep(
    root: string,
    args: string[],
    { pathMatcher, withLineText }: GitGrepRun,
    maxHits: number,
  ): Promise<GitGrepRunResult> {
    const executable = this.resolveExecutable();
    const { stallTimeoutMs } = this;

    return new Promise<GitGrepRunResult>((resolve, reject) => {
      const child = spawn(executable, args, {
        cwd: root,
        stdio: ["ignore", "pipe", "pipe"],
        env: buildGitChildProcessEnv(),
      });
      trackGitChildProcess(child);
      const hits: LiteralHit[] = [];
      const stderrChunks: Buffer[] = [];
      let pending: Buffer = Buffer.alloc(0);
      let truncated = false;
      let stalled = false;
      let stallTimer: ReturnType<typeof setTimeout> | undefined;

      const armStallTimer = (): void => {
        clearTimeout(stallTimer);
        stallTimer = setTimeout(() => {
          stalled = true;
          child.kill("SIGKILL");
        }, stallTimeoutMs);
      };
      armStallTimer();

      const accept = (hit: LiteralHit): void => {
        const last = hits.at(-1);
        if (last?.relativePath === hit.relativePath && last.line === hit.line) return;
        if (pathMatcher && !pathMatcher(hit.relativePath)) return;
        if (hits.length >= maxHits) {
          truncated = true;
          return;
        }
        hits.push(hit);
      };

      child.stdout.on("data", (chunk: Buffer) => {
        if (truncated) return;
        armStallTimer();
        pending = pending.length === 0 ? chunk : Buffer.concat([pending, chunk]);
        pending = consumeGitGrepRecords(pending, accept, withLineText);
        if (truncated) {
          clearTimeout(stallTimer);
          child.kill("SIGKILL");
        }
      });
      child.stderr.on("data", (chunk: Buffer) => {
        stderrChunks.push(chunk);
      });
      child.on("error", (error: NodeJS.ErrnoException) => {
        clearTimeout(stallTimer);
        reject(
          error.code === "ENOENT" || error.code === "EACCES"
            ? new GitCliNotFoundError()
            : new GitGrepFailedError(root, error),
        );
      });
      child.on("close", (code) => {
        clearTimeout(stallTimer);
        const answered = (): void => {
          resolve({ kind: "answered", outcome: { hits: hits.sort(compareLiteralHits), truncated } });
        };
        if (truncated) {
          answered();
          return;
        }
        if (stalled) {
          reject(new GitCliTimeoutError("git grep", stallTimeoutMs));
          return;
        }
        if (code === 0 || code === GIT_GREP_NO_MATCH_EXIT) {
          answered();
          return;
        }
        const stderr = Buffer.concat(stderrChunks).toString("utf8").trim();
        if (code === GIT_NOT_A_REPOSITORY_EXIT && stderr.includes(GIT_NOT_A_REPOSITORY_MARKER)) {
          resolve({ kind: "not-a-work-tree" });
          return;
        }
        reject(new GitGrepFailedError(root, new Error(`git grep exited ${String(code)}: ${stderr}`)));
      });
    });
  }
}

/**
 * Parse every complete `-z -n -o` record — `<path>\0<line>\0<match>\n` — at the
 * head of `chunk`, handing each to `onHit`; returns the incomplete tail. The
 * path is read up to its NUL, so a newline inside it cannot split a record.
 */
function consumeGitGrepRecords(chunk: Buffer, onHit: (hit: LiteralHit) => void, withLineText: boolean): Buffer {
  let offset = 0;
  for (;;) {
    const pathEnd = chunk.indexOf(0, offset);
    if (pathEnd === -1) break;
    const lineEnd = chunk.indexOf(0, pathEnd + 1);
    if (lineEnd === -1) break;
    const recordEnd = chunk.indexOf(0x0a, lineEnd + 1);
    if (recordEnd === -1) break;
    onHit({
      relativePath: chunk.toString("utf8", offset, pathEnd),
      line: Number(chunk.toString("latin1", pathEnd + 1, lineEnd)),
      ...(withLineText && { text: lineTextOf(chunk, lineEnd + 1, recordEnd) }),
    });
    offset = recordEnd + 1;
  }
  return offset === 0 ? chunk : chunk.subarray(offset);
}

const LINE_TEXT_MAX_BYTES = CONTAINS_LINE_TEXT_MAX_CHARS * 4;

/**
 * Decodes at most the bytes {@link CONTAINS_LINE_TEXT_MAX_CHARS} characters can take (4 per
 * UTF-16 unit is the UTF-8 ceiling), so a megabyte minified line is never decoded whole —
 * nor retained by the cut string.
 */
function lineTextOf(chunk: Buffer, start: number, recordEnd: number): string {
  const end = Math.min(recordEnd, start + LINE_TEXT_MAX_BYTES);
  const text = chunk.toString("utf8", start, end).trimEnd();
  return text.length > CONTAINS_LINE_TEXT_MAX_CHARS ? `${text.slice(0, CONTAINS_LINE_TEXT_MAX_CHARS)}…` : text;
}

/**
 * The literal leading directory of a `pathPattern` — the part git may search
 * instead of the whole tree — or undefined when the pattern offers none (absent,
 * negated, opening with a wildcard, or a picomatch metacharacter before its
 * first `/`). Every path the pattern selects lies under it.
 */
function literalDirectoryScope(pathPattern: string | undefined): string | undefined {
  const prefix = pathPatternLiteralPrefix(pathPattern?.replace(/^\/+/, ""));
  if (PICOMATCH_EXTRA_META.test(prefix)) return undefined;
  const slash = prefix.lastIndexOf("/");
  return slash > 0 ? prefix.slice(0, slash) : undefined;
}

/**
 * `:(literal)` pathspecs for `paths`, split so no batch's argv bytes exceed
 * `maxBytes` (a single oversized path still gets a batch of its own).
 */
function batchLiteralPathspecs(paths: readonly string[], maxBytes: number): string[][] {
  const batches: string[][] = [];
  let batch: string[] = [];
  let bytes = 0;
  for (const path of paths) {
    const spec = `:(literal)${path}`;
    const size = Buffer.byteLength(spec) + 1;
    if (batch.length > 0 && bytes + size > maxBytes) {
      batches.push(batch);
      batch = [];
      bytes = 0;
    }
    batch.push(spec);
    bytes += size;
  }
  if (batch.length > 0) batches.push(batch);
  return batches;
}

const literalHitKey = (hit: LiteralHit): string => `${hit.relativePath}\0${String(hit.line)}`;

function compareLiteralHits(a: LiteralHit, b: LiteralHit): number {
  if (a.relativePath !== b.relativePath) return a.relativePath < b.relativePath ? -1 : 1;
  return a.line - b.line;
}

async function assertDirectory(root: string): Promise<void> {
  try {
    if ((await stat(root)).isDirectory()) return;
  } catch (error) {
    throw new GitGrepFailedError(root, error instanceof Error ? error : undefined);
  }
  throw new GitGrepFailedError(root);
}
