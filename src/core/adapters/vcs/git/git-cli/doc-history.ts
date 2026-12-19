/**
 * The doc-reference hook's history port over the git CLI (bd
 * tea-rags-mcp-ltqx3, spec decision 5; contract `contracts/types/doc-history.ts`).
 *
 *   - `lastCommitByPath`: ONE `git log --name-only` pass over the history
 *     reachable from HEAD, paths relative to the project root, then the
 *     working-tree changes (`git diff HEAD` + untracked files) as uncommitted.
 *   - `blameLines`: `git blame --porcelain` of the WORKING-TREE file, so line
 *     numbers match the ranges extracted from disk; lines not committed yet
 *     come back with the all-zero sha and read as uncommitted.
 *
 * No repo, no git executable, no commit, or a shallow clone (its history
 * cannot say when a line was written) → `undefined`. A failing call inside an
 * open history answers "unknown" for that path, never throws.
 */
import type { DocCommit, DocHistory } from "../../../../contracts/types/doc-history.js";
import { resolveGitExecutable } from "../git-executable.js";
import { execFileAsync } from "./exec.js";
import { parseBlameOutput } from "./parsers.js";
import { execWorktreeDiffOnScratchIndex } from "./working-tree.js";

const LOG_TIMEOUT_MS = 300_000;
const CALL_TIMEOUT_MS = 60_000;
const UNCOMMITTED_SHA = /^0+$/u;
const UNCOMMITTED: DocCommit = { sha: null, time: Number.POSITIVE_INFINITY };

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
  return {
    lastCommitByPath: async () => lastCommitByPath(projectRoot),
    blameLines: async (relPath) => blameLines(projectRoot, relPath),
  };
}

async function lastCommitByPath(projectRoot: string): Promise<Map<string, DocCommit>> {
  const byPath = new Map<string, DocCommit>();
  try {
    const log = await git(
      projectRoot,
      // Author time, like `git blame`'s `author-time`: a rebase moves the committer time, not when the text was written.
      ["log", "--relative", "--name-only", "--no-renames", "--format=%x00%H %at"],
      LOG_TIMEOUT_MS,
    );
    for (const record of log.split("\0")) {
      const [header, ...paths] = record.split("\n");
      const [sha, ct] = (header ?? "").split(" ");
      const time = Number(ct);
      if (!sha || !Number.isFinite(time)) continue;
      for (const path of paths) {
        if (path === "") continue;
        const known = byPath.get(path);
        if (known === undefined || known.time < time) byPath.set(path, { sha, time });
      }
    }
  } catch {
    return byPath;
  }
  // A working-tree diff runs on a scratch index copy, never the user's own (bd tea-rags-mcp-s5kpv).
  const workingTreeListings = [
    async () =>
      execWorktreeDiffOnScratchIndex(projectRoot, ["diff", "--no-ext-diff", "--name-only", "--relative", "HEAD"], {
        stallTimeoutMs: CALL_TIMEOUT_MS,
      }),
    async () => git(projectRoot, ["ls-files", "--others", "--exclude-standard"]),
  ];
  for (const list of workingTreeListings) {
    try {
      for (const path of (await list()).split("\n")) {
        if (path !== "") byPath.set(path, UNCOMMITTED);
      }
    } catch {
      // An unreadable working-tree state leaves the committed times.
    }
  }
  return byPath;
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
