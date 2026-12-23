/**
 * The `TrackedEnvNames` port over the git CLI (bd tea-rags-mcp-rgogz).
 *
 * `accountedFor` is ONE `git grep` over the working-tree copy of the tracked
 * non-doc files, printing matches only (`-h -o`), never a line. The patterns
 * name no variable: every env-shaped word comes back and the asked names are
 * looked up in that set, so the cost does not grow with them. Listing 1,754
 * names in the pattern took 77 s on a 60k-file repository and, unsplit, passed
 * PCRE's 64 KB limit; this takes 5 s. `-P` for the lookarounds: a git built
 * without PCRE fails the call, which the caller reads as "cannot answer".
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
/** What the patterns can find. A one-word name is not: the caller never asks one, it belongs to no family. */
const ENV_NAME = /^[A-Z][A-Z0-9]*_[A-Z0-9_]*[A-Z0-9]$/;
/** Docs, and `.jsonl`: an issue export or a transcript talks ABOUT names, it defines none. */
const PROSE_EXCLUDES = ["md", "mdx", "markdown", "rst", "adoc", "jsonl"].map((ext) => `:(exclude,icase)*.${ext}`);
const SAMPLE_PATHSPECS = [".env.sample", ".env.template", ".env.*.sample", "*.env.example"].map(
  (glob) => `:(glob)**/${glob}`,
);

/** Env-shaped words, then the heads and tails of names assembled at runtime. */
const ENV_WORD_PATTERNS = [
  "(?<!\\w)[A-Z][A-Z0-9]*_[A-Z0-9_]*[A-Z0-9](?!\\w)",
  "(?<!\\w)[A-Z][A-Z0-9_]*_(?=[$#%{]|[\"'`]\\s*\\+)",
  "(?:\\}|%[sdv]|\\+\\s*[\"'`])\\K_[A-Z0-9_]*[A-Z0-9](?!\\w)",
];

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
  const out = await execWithStallGuard(
    resolveGitExecutable(),
    // A user's `grep.fallbackToNoIndex` would walk a plain directory and answer for untracked files.
    ["-c", "grep.fallbackToNoIndex=false", "grep", "--no-color", "-h", "-o", "-I", "-P"].concat(
      ENV_WORD_PATTERNS.flatMap((pattern) => ["-e", pattern]),
      ["--", ".", ...PROSE_EXCLUDES],
    ),
    { cwd: projectRoot, stallTimeoutMs: TREE_LISTING_STALL_MS, answerExitCodes: [NO_MATCH_EXIT] },
  );
  const found = new Set(out.split("\n"));
  return new Set(
    asked.filter((name) => {
      const { heads, tails } = piecesOf(name);
      return found.has(name) || [...heads, ...tails].some((piece) => found.has(piece));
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
