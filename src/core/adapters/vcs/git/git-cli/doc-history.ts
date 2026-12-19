/**
 * The doc-reference hook's history port over the git CLI (bd
 * tea-rags-mcp-ltqx3, spec decision 5; contract `contracts/types/doc-history.ts`).
 *
 *   - `lastCommitByPath` and `lastMembershipChangeByDirectory`: ONE
 *     `git log --name-status` pass over the history reachable from HEAD, paths
 *     relative to the project root, then the working-tree changes
 *     (`git diff --name-status HEAD` + untracked files) as uncommitted. Both
 *     maps come from that pass, run at most once per opened history. A
 *     directory takes the newest commit that ADDED or DELETED a file directly
 *     in it (bd tea-rags-mcp-bwilt.1); no pathspec is built, so a directory
 *     named with glob metacharacters (`app/[id]`) is safe.
 *   - `blameLines`: `git blame --porcelain` of the WORKING-TREE file, so line
 *     numbers match the ranges extracted from disk; lines not committed yet
 *     come back with the all-zero sha and read as uncommitted.
 *
 * No repo, no git executable, no commit, or a shallow clone (its history
 * cannot say when a line was written) → `undefined`. A failing call inside an
 * open history answers "unknown" for that path, never throws.
 */
import { posix } from "node:path";

import type { DocCommit, DocHistory } from "../../../../contracts/types/doc-history.js";
import { resolveGitExecutable } from "../git-executable.js";
import { execFileAsync } from "./exec.js";
import { parseBlameOutput } from "./parsers.js";
import { execWorktreeDiffOnScratchIndex } from "./working-tree.js";

const LOG_TIMEOUT_MS = 300_000;
const CALL_TIMEOUT_MS = 60_000;
const UNCOMMITTED_SHA = /^0+$/u;
const UNCOMMITTED: DocCommit = { sha: null, time: Number.POSITIVE_INFINITY };
/** `--name-status` letters that change a directory's file set; `M` and `T` change content only. */
const MEMBERSHIP_STATUSES: ReadonlySet<string> = new Set(["A", "D"]);

/** The newest commit of every path and the newest membership change of every directory, from one `git log` pass. */
interface DocLogPass {
  byPath: Map<string, DocCommit>;
  byDirectory: Map<string, DocCommit>;
}

async function git(projectRoot: string, args: string[], timeout = CALL_TIMEOUT_MS): Promise<string> {
  const { stdout } = await execFileAsync(resolveGitExecutable(), args, {
    cwd: projectRoot,
    maxBuffer: Infinity,
    timeout,
  });
  return stdout;
}

/** The history of the repository holding `projectRoot`; `undefined` when it cannot answer. */
export async function openGitDocHistory(projectRoot: string): Promise<DocHistory | undefined> {
  try {
    if ((await git(projectRoot, ["rev-parse", "--is-shallow-repository"])).trim() !== "false") return undefined;
    await git(projectRoot, ["rev-parse", "--verify", "--quiet", "HEAD"]);
  } catch {
    return undefined;
  }
  let pass: Promise<DocLogPass> | undefined;
  const readPass = async (): Promise<DocLogPass> => (pass ??= readDocLogPass(projectRoot));
  return {
    lastCommitByPath: async () => (await readPass()).byPath,
    lastMembershipChangeByDirectory: async () => (await readPass()).byDirectory,
    blameLines: async (relPath) => blameLines(projectRoot, relPath),
  };
}

/** Sets `key` to `commit` unless it already holds a newer one. */
function keepNewest(map: Map<string, DocCommit>, key: string, commit: DocCommit): void {
  const known = map.get(key);
  if (known === undefined || known.time < commit.time) map.set(key, commit);
}

/** The parent directory of a relPath; `undefined` for a root-level file, since directory keys are never empty. */
function parentDirectoryOf(path: string): string | undefined {
  const parent = posix.dirname(path);
  return parent === "." ? undefined : parent;
}

/** One `--name-status` line → its status letter and path; `undefined` for a blank or malformed line. */
function parseNameStatus(line: string): { status: string; path: string } | undefined {
  const tab = line.indexOf("\t");
  if (tab <= 0) return undefined;
  const path = line.slice(tab + 1);
  return path === "" ? undefined : { status: line.charAt(0), path };
}

async function readDocLogPass(projectRoot: string): Promise<DocLogPass> {
  const byPath = new Map<string, DocCommit>();
  const byDirectory = new Map<string, DocCommit>();
  try {
    const log = await git(
      projectRoot,
      // Author time, like `git blame`'s `author-time`: a rebase moves the committer time, not when the text was written.
      ["log", "--relative", "--name-status", "--no-renames", "--format=%x00%H %at"],
      LOG_TIMEOUT_MS,
    );
    for (const record of log.split("\0")) {
      const [header, ...lines] = record.split("\n");
      const [sha, ct] = (header ?? "").split(" ");
      const time = Number(ct);
      if (!sha || !Number.isFinite(time)) continue;
      const commit: DocCommit = { sha, time };
      for (const line of lines) {
        const entry = parseNameStatus(line);
        if (entry === undefined) continue;
        keepNewest(byPath, entry.path, commit);
        const parent = parentDirectoryOf(entry.path);
        if (parent !== undefined && MEMBERSHIP_STATUSES.has(entry.status)) keepNewest(byDirectory, parent, commit);
      }
    }
  } catch {
    return { byPath, byDirectory };
  }
  const markUncommitted = (path: string, changesMembership: boolean): void => {
    byPath.set(path, UNCOMMITTED);
    const parent = parentDirectoryOf(path);
    if (changesMembership && parent !== undefined) byDirectory.set(parent, UNCOMMITTED);
  };
  try {
    // A working-tree diff runs on a scratch index copy, never the user's own (bd tea-rags-mcp-s5kpv).
    const diff = await execWorktreeDiffOnScratchIndex(
      projectRoot,
      ["diff", "--no-ext-diff", "--name-status", "--relative", "HEAD"],
      { stallTimeoutMs: CALL_TIMEOUT_MS },
    );
    for (const line of diff.split("\n")) {
      const entry = parseNameStatus(line);
      if (entry !== undefined) markUncommitted(entry.path, MEMBERSHIP_STATUSES.has(entry.status));
    }
  } catch {
    // An unreadable working-tree state leaves the committed times.
  }
  try {
    for (const path of (await git(projectRoot, ["ls-files", "--others", "--exclude-standard"])).split("\n")) {
      if (path !== "") markUncommitted(path, true);
    }
  } catch {
    // An unreadable working-tree state leaves the committed times.
  }
  return { byPath, byDirectory };
}

async function blameLines(projectRoot: string, relPath: string): Promise<DocCommit[] | undefined> {
  let stdout: string;
  try {
    stdout = await git(projectRoot, ["blame", "--porcelain", "--", relPath]);
  } catch {
    return undefined;
  }
  const lines: DocCommit[] = [];
  for (const line of parseBlameOutput(stdout)) {
    lines[line.lineNumber - 1] = UNCOMMITTED_SHA.test(line.sha) ? UNCOMMITTED : { sha: line.sha, time: line.timestamp };
  }
  return lines;
}
