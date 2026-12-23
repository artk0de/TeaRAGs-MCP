/**
 * The `TrackedEnvNames` port over the git CLI (bd tea-rags-mcp-rgogz).
 *
 * `accountedFor` is ONE `git grep` over the working-tree copy of the tracked
 * non-doc files, printing matches only (`-h -o`), never a line. PCRE, not
 * `-E`: measured on 12k files, an alternation of 400 names takes 0.4 s with
 * `-P` and 90 s with `-E`. A git built without PCRE fails the call, which the
 * caller reads as "cannot answer".
 *
 * A name assembled at runtime has no literal in the tree, so the same call
 * looks for its pieces, cut at `_`: a tail after an interpolation, a format
 * verb or a `+` (`${prefix}_CONE_MAX`, `"%s_URL"`, `p + "_URL"`), a head before
 * one (`TEA_RAGS_${key}`, `"TEA_RAGS_" + key`). A bare quoted piece
 * (`endsWith("_TOKEN")`) or a comment's `QDRANT_*` assembles nothing.
 */
import type { TrackedEnvNames } from "../../../../contracts/types/tracked-env-names.js";
import { resolveGitExecutable } from "../git-executable.js";
import { TREE_LISTING_STALL_MS } from "./exec.js";
import { splitNulTerminated } from "./parsers.js";
import { execWithStallGuard } from "./stall-guard-exec.js";

/** Git exits 1 when nothing matched — an answer, not a failure. */
const NO_MATCH_EXIT = 1;
/** A name that is safe to put in a pattern; anything else is not an env name and is not asked. */
const ENV_NAME = /^[A-Z][A-Z0-9_]*$/;
/** Docs, and `.jsonl`: an issue export or a transcript talks ABOUT names, it defines none. */
const PROSE_EXCLUDES = ["md", "mdx", "markdown", "rst", "adoc", "jsonl"].map((ext) => `:(exclude,icase)*.${ext}`);
const SAMPLE_PATHSPECS = [".env.sample", ".env.template", ".env.*.sample", "*.env.example"].map(
  (glob) => `:(glob)**/${glob}`,
);

/** Every proper `_`-cut of `name`: `A_B_C` → heads `A_`, `A_B_`, tails `_B_C`, `_C`. */
function piecesOf(name: string): { heads: string[]; tails: string[] } {
  const heads: string[] = [];
  const tails: string[] = [];
  for (let at = name.indexOf("_", 1); at > 0 && at < name.length - 1; at = name.indexOf("_", at + 1)) {
    heads.push(name.slice(0, at + 1));
    tails.push(name.slice(at));
  }
  return { heads, tails };
}

async function accountedFor(projectRoot: string, names: readonly string[]): Promise<ReadonlySet<string>> {
  const asked = names.filter((name) => ENV_NAME.test(name));
  if (asked.length === 0) return new Set();
  const pieces = new Map(asked.map((name) => [name, piecesOf(name)]));
  const anyOf = (words: Iterable<string>): string => `(?:${[...new Set(words)].join("|")})`;
  const patterns = [`(?<!\\w)${anyOf(asked)}(?!\\w)`];
  const heads = [...pieces.values()].flatMap((cut) => cut.heads);
  const tails = [...pieces.values()].flatMap((cut) => cut.tails);
  if (heads.length > 0) {
    patterns.push(`(?<!\\w)${anyOf(heads)}(?=[$#%{]|["'\`]\\s*\\+)`);
    patterns.push(`(?:\\}|%[sdv]|\\+\\s*["'\`])\\K${anyOf(tails)}(?!\\w)`);
  }
  const out = await execWithStallGuard(
    resolveGitExecutable(),
    // A user's `grep.fallbackToNoIndex` would walk a plain directory and answer for untracked files.
    ["-c", "grep.fallbackToNoIndex=false", "grep", "--no-color", "-h", "-o", "-I", "-P"].concat(
      patterns.flatMap((pattern) => ["-e", pattern]),
      ["--", ".", ...PROSE_EXCLUDES],
    ),
    { cwd: projectRoot, stallTimeoutMs: TREE_LISTING_STALL_MS, answerExitCodes: [NO_MATCH_EXIT] },
  );
  const found = new Set(out.split("\n"));
  return new Set(
    asked.filter((name) => {
      const cut = pieces.get(name);
      return found.has(name) || cut?.heads.some((p) => found.has(p)) || cut?.tails.some((p) => found.has(p));
    }),
  );
}

async function sampleFiles(projectRoot: string): Promise<readonly string[]> {
  const out = await execWithStallGuard(resolveGitExecutable(), ["ls-files", "-z", "--", ...SAMPLE_PATHSPECS], {
    cwd: projectRoot,
    stallTimeoutMs: TREE_LISTING_STALL_MS,
  });
  return splitNulTerminated(out);
}

export const gitTrackedEnvNames: TrackedEnvNames = { accountedFor, sampleFiles };
