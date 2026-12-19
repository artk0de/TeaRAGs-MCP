#!/usr/bin/env tsx
/**
 * Directory membership noise gate (bd tea-rags-mcp-bwilt.1). Offline and
 * read-only: measures how often a doc section citing a directory would turn
 * dirty under the membership rule of `directory-membership.ts`, replayed over
 * recent history with git only. Not shipped.
 *
 *   1. Cited directories — every tracked markdown doc of HEAD is split by the
 *      production `MarkdownDocSectionSplitter` and run through the production
 *      `extractSectionReferences`; an accepted `link` edge whose target is a
 *      directory of the tracked file set (not a file) is a cited directory.
 *      Stored edges do not carry the target kind, so `cg_doc_references` is not
 *      the source. The resolver gets no symbol table: only links can target a
 *      directory, and `hasCodeUnder` is derived from code-file extensions.
 *   2. Replay — for each of the last N first-parent commits of HEAD, the diff
 *      against its first parent (`git diff --name-status --no-renames` and
 *      `-U0`), per cited directory:
 *        file layer    — a file added or deleted directly in the directory;
 *        subdir layer  — an immediate subdirectory appearing or disappearing;
 *        entity layer  — a type declaration added or removed in a direct-level
 *                        TS/JS file, from `-U0` lines matching ENTITY_LINE
 *                        (TS-only approximation; a name both added and removed
 *                        in one file is an edit, not a move).
 *      The entity layer runs twice: kinds class|interface|enum|type, and the
 *      tightened class|interface|enum.
 *   3. Report — markdown on stdout: moves per directory and per 100 commits,
 *      the median cited directory's moves per 20 commits, and 10 seeded samples
 *      with the commit subject.
 *
 * Usage:
 *   npx tsx scripts/doc-drift-directory-noise.ts [--commits 200] [--samples 10] [--seed 1]
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";

import { MarkdownDocSectionSplitter } from "../src/core/api/internal/ops/markdown-doc-section-splitter.js";
import {
  createDocReferenceResolver,
  extractSectionReferences,
} from "../src/core/domains/trajectory/codegraph/doc-references/index.js";
import { DOC_FILE } from "../src/core/domains/trajectory/codegraph/doc-references/target-body-hash.js";

const ROOT = process.cwd();
/** Production ingest chunk size default (`ingest.chunkSize`). */
const DOC_CHUNK_SIZE = 2500;
const CODE_FILE = /\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs|rb|py|rs|go|swift|java|kt|php|cs|c|cc|cpp|h|hpp)$/u;
const ENTITY_SOURCE = /\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/u;
const ENTITY_LINE = {
  wide: /^[+-]\s*(?:export\s+)?(?:declare\s+)?(?:abstract\s+)?(?:class|interface|enum|type)\s+([A-Za-z_]\w*)/u,
  tight: /^[+-]\s*(?:export\s+)?(?:declare\s+)?(?:abstract\s+)?(?:class|interface|enum)\s+([A-Za-z_]\w*)/u,
} as const;
type EntityVariant = keyof typeof ENTITY_LINE;
const VARIANTS: readonly EntityVariant[] = ["wide", "tight"];

function git(args: string[]): string {
  return execFileSync("git", args, {
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 1 << 30,
    stdio: ["ignore", "pipe", "ignore"],
  });
}

function argValue(name: string, fallback: number): number {
  const index = process.argv.indexOf(`--${name}`);
  const raw = index === -1 ? undefined : process.argv[index + 1];
  return raw === undefined ? fallback : Number.parseInt(raw, 10);
}

function dirOf(relPath: string): string {
  const dir = posix.dirname(relPath);
  return dir === "." ? "" : dir;
}

function compareCodeUnits(a: string, b: string): number {
  if (a < b) return -1;
  return a > b ? 1 : 0;
}

/** Cited directory → number of doc sections citing it, from the production resolver at HEAD. */
async function collectCitedDirectories(): Promise<{ cited: Map<string, number>; docCount: number }> {
  const filePaths = git(["ls-files", "-z"]).split("\0").filter(Boolean);
  const codeDirs = new Set<string>();
  for (const file of filePaths) {
    if (!CODE_FILE.test(file)) continue;
    for (let dir = dirOf(file); dir !== "" && !codeDirs.has(dir); dir = dirOf(dir)) codeDirs.add(dir);
  }
  const resolver = {
    ...createDocReferenceResolver({
      symbols: [],
      filePaths,
      pathExists: (relPath: string) => existsSync(join(ROOT, relPath)),
    }),
    hasCodeUnder: (dir: string) => codeDirs.has(dir),
  };
  const splitter = new MarkdownDocSectionSplitter({ maxChunkSize: DOC_CHUNK_SIZE });
  const docs = filePaths.filter((relPath) => DOC_FILE.test(relPath));
  const cited = new Map<string, number>();
  for (const relPath of docs) {
    const sections = await splitter.split(relPath, readFileSync(join(ROOT, relPath), "utf8"));
    for (const section of sections) {
      const seen = new Set<string>();
      for (const edge of extractSectionReferences(section, resolver).edges) {
        const target = edge.targetRelPath;
        if (edge.kind !== "link" || target === "" || seen.has(target)) continue;
        if (!resolver.files.hasDir(target) || resolver.files.hasFile(target)) continue;
        seen.add(target);
        cited.set(target, (cited.get(target) ?? 0) + 1);
      }
    }
  }
  return { cited, docCount: docs.length };
}

type MoveLayer = "file" | "subdir" | "entity";

interface MembershipMove {
  sha: string;
  subject: string;
  dir: string;
  layers: MoveLayer[];
  details: string[];
}

interface CommitDiff {
  sha: string;
  subject: string;
  addedOrDeleted: { status: "A" | "D"; path: string }[];
  /** relPath → entity name → net count (+1 added line, -1 removed line), per variant. */
  entities: Record<EntityVariant, Map<string, Map<string, number>>>;
}

function readCommitDiff(sha: string): CommitDiff {
  const subject = git(["log", "-1", "--format=%s", sha]).trim();
  const parent = `${sha}^1`;
  const addedOrDeleted: CommitDiff["addedOrDeleted"] = [];
  for (const line of git(["diff", "--name-status", "--no-renames", parent, sha]).split("\n")) {
    const [status, path] = line.split("\t");
    if ((status === "A" || status === "D") && path !== undefined) addedOrDeleted.push({ status, path });
  }
  const entities: CommitDiff["entities"] = { wide: new Map(), tight: new Map() };
  const patch = git([
    "diff",
    "-U0",
    "--no-renames",
    "--no-color",
    parent,
    sha,
    "--",
    "*.ts",
    "*.tsx",
    "*.mts",
    "*.cts",
    "*.js",
    "*.jsx",
    "*.mjs",
    "*.cjs",
  ]);
  let file: string | null = null;
  for (const line of patch.split("\n")) {
    const header = /^diff --git a\/(.+) b\/(.+)$/u.exec(line);
    if (header) {
      file = header[2] ?? null;
      continue;
    }
    if (file === null || !ENTITY_SOURCE.test(file) || line.startsWith("+++") || line.startsWith("---")) continue;
    const sign = line.startsWith("+") ? 1 : line.startsWith("-") ? -1 : 0;
    if (sign === 0) continue;
    for (const variant of VARIANTS) {
      const name = ENTITY_LINE[variant].exec(line)?.[1];
      if (name === undefined) continue;
      let byName = entities[variant].get(file);
      if (byName === undefined) entities[variant].set(file, (byName = new Map<string, number>()));
      byName.set(name, (byName.get(name) ?? 0) + sign);
    }
  }
  return { sha, subject, addedOrDeleted, entities };
}

/** Immediate subdirectory names of `dir` at `rev`; empty when the directory is absent. */
function subdirsAt(rev: string, dir: string): Set<string> {
  try {
    return new Set(
      git(["ls-tree", "-d", "--name-only", `${rev}:${dir}`])
        .split("\n")
        .filter(Boolean),
    );
  } catch {
    return new Set();
  }
}

function movesOfCommit(diff: CommitDiff, cited: ReadonlySet<string>, variant: EntityVariant): MembershipMove[] {
  const byDir = new Map<string, MembershipMove>();
  const moveOf = (dir: string): MembershipMove => {
    let move = byDir.get(dir);
    if (move === undefined) {
      byDir.set(dir, (move = { sha: diff.sha, subject: diff.subject, dir, layers: [], details: [] }));
    }
    return move;
  };
  const record = (dir: string, layer: MoveLayer, detail: string): void => {
    const move = moveOf(dir);
    if (!move.layers.includes(layer)) move.layers.push(layer);
    move.details.push(detail);
  };
  const deeperTouched = new Set<string>();
  for (const { status, path } of diff.addedOrDeleted) {
    const parent = dirOf(path);
    if (cited.has(parent)) record(parent, "file", `${status} ${posix.basename(path)}`);
    // Every directory strictly above the file's own directory may see a subdirectory appear or vanish.
    let ancestor = parent;
    while (ancestor !== "") {
      ancestor = dirOf(ancestor);
      if (cited.has(ancestor)) deeperTouched.add(ancestor);
    }
  }
  for (const dir of deeperTouched) {
    const before = subdirsAt(`${diff.sha}^1`, dir);
    const after = subdirsAt(diff.sha, dir);
    for (const name of after) if (!before.has(name)) record(dir, "subdir", `+dir ${name}`);
    for (const name of before) if (!after.has(name)) record(dir, "subdir", `-dir ${name}`);
  }
  for (const [file, byName] of diff.entities[variant]) {
    const dir = dirOf(file);
    if (!cited.has(dir)) continue;
    for (const [name, net] of byName) {
      if (net !== 0) record(dir, "entity", `${net > 0 ? "+" : "-"}${name} (${posix.basename(file)})`);
    }
  }
  return [...byDir.values()];
}

function median(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? (sorted[mid] ?? 0) : ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2;
}

/** Deterministic Fisher–Yates draw (mulberry32). */
function seededSample<T>(items: readonly T[], count: number, seed: number): T[] {
  let state = seed >>> 0;
  const next = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const pool = [...items];
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return pool.slice(0, count);
}

interface VariantSummary {
  moves: MembershipMove[];
  perDir: Map<string, number>;
  layerCounts: Record<MoveLayer, number>;
  medianPer20: number;
  movedMedianPer20: number;
  p75Per20: number;
  p90Per20: number;
  meanPer20: number;
  per100: number;
  movedDirs: number;
}

function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)] ?? 0;
}

function summarize(moves: MembershipMove[], cited: ReadonlyMap<string, number>, commits: number): VariantSummary {
  const perDir = new Map([...cited.keys()].map((dir) => [dir, 0]));
  const layerCounts: Record<MoveLayer, number> = { file: 0, subdir: 0, entity: 0 };
  for (const move of moves) {
    perDir.set(move.dir, (perDir.get(move.dir) ?? 0) + 1);
    for (const layer of move.layers) layerCounts[layer]++;
  }
  const counts = [...perDir.values()];
  const per20 = (n: number): number => (n / commits) * 20;
  return {
    moves,
    perDir,
    layerCounts,
    medianPer20: per20(median(counts)),
    movedMedianPer20: per20(median(counts.filter((n) => n > 0))),
    p75Per20: per20(percentile(counts, 75)),
    p90Per20: per20(percentile(counts, 90)),
    meanPer20: per20(counts.reduce((sum, n) => sum + n, 0) / Math.max(1, counts.length)),
    per100: (moves.length / commits) * 100,
    movedDirs: counts.filter((n) => n > 0).length,
  };
}

const fmt = (n: number): string => (Number.isInteger(n) ? String(n) : n.toFixed(2));

async function main(): Promise<void> {
  const commitLimit = argValue("commits", 200);
  const sampleCount = argValue("samples", 10);
  const seed = argValue("seed", 1);
  const head = git(["rev-parse", "--short", "HEAD"]).trim();
  const { cited, docCount } = await collectCitedDirectories();
  const citedSet = new Set(cited.keys());
  const shas = git(["rev-list", "--first-parent", "-n", String(commitLimit), "HEAD"])
    .split("\n")
    .filter(Boolean);
  const diffs = shas.map(readCommitDiff);
  const summaries = Object.fromEntries(
    VARIANTS.map((variant) => [
      variant,
      summarize(
        diffs.flatMap((diff) => movesOfCommit(diff, citedSet, variant)),
        cited,
        shas.length,
      ),
    ]),
  ) as Record<EntityVariant, VariantSummary>;
  const { wide, tight } = summaries;

  const out: string[] = [];
  out.push(`# Doc drift directory membership noise gate (bwilt.1)`, "");
  const command = ["npx tsx scripts/doc-drift-directory-noise.ts", ...process.argv.slice(2)].join(" ");
  out.push(`Command (from the repo root): \`${command}\``);
  out.push(
    "",
    `- HEAD: \`${head}\`; replay: last ${shas.length} **first-parent** commits of HEAD, each diffed against its first parent.`,
  );
  out.push(`- Docs scanned: ${docCount} tracked \`*.md\`/\`*.mdx\` files of HEAD (git ls-files, not the indexed set).`);
  out.push(`- Cited directories (accepted \`link\` edges resolving to a directory): ${cited.size}.`);
  out.push(
    "- Entity layer is a **TS/JS-only regex approximation** of the symbol-kind rule (other languages contribute no entity moves);",
    "  `wide` = class|interface|enum|type, `tight` = class|interface|enum.",
    "- File and subdir layers are identical in both variants; a move = one (commit, directory) pair with any layer firing.",
    "",
  );
  out.push(
    "## Summary",
    "",
    "| Metric | wide (class/interface/enum/type) | tight (class/interface/enum) |",
    "| --- | --- | --- |",
  );
  out.push(`| Median cited dir: moves / 20 commits | ${fmt(wide.medianPer20)} | ${fmt(tight.medianPer20)} |`);
  out.push(
    `| Median of dirs with ≥1 move: moves / 20 commits | ${fmt(wide.movedMedianPer20)} | ${fmt(tight.movedMedianPer20)} |`,
  );
  out.push(
    `| p75 / p90 cited dir: moves / 20 commits | ${fmt(wide.p75Per20)} / ${fmt(wide.p90Per20)} | ${fmt(tight.p75Per20)} / ${fmt(tight.p90Per20)} |`,
  );
  out.push(`| Mean cited dir: moves / 20 commits | ${fmt(wide.meanPer20)} | ${fmt(tight.meanPer20)} |`);
  out.push(`| Moves per 100 commits (all cited dirs) | ${fmt(wide.per100)} | ${fmt(tight.per100)} |`);
  out.push(`| Total (commit, dir) moves | ${wide.moves.length} | ${tight.moves.length} |`);
  out.push(`| Cited dirs with ≥1 move | ${wide.movedDirs} / ${cited.size} | ${tight.movedDirs} / ${cited.size} |`);
  for (const layer of ["file", "subdir", "entity"] as const) {
    out.push(`| Moves with ${layer} layer firing | ${wide.layerCounts[layer]} | ${tight.layerCounts[layer]} |`);
  }
  out.push("", "## Moves per directory (sorted by wide)", "");
  out.push(
    "| Directory | Citing sections | wide moves | wide / 20 cmt | tight moves | tight / 20 cmt |",
    "| --- | --- | --- | --- | --- | --- |",
  );
  const dirs = [...cited.keys()].sort(
    (a, b) => (wide.perDir.get(b) ?? 0) - (wide.perDir.get(a) ?? 0) || compareCodeUnits(a, b),
  );
  for (const dir of dirs) {
    const w = wide.perDir.get(dir) ?? 0;
    const t = tight.perDir.get(dir) ?? 0;
    out.push(
      `| \`${dir}\` | ${cited.get(dir)} | ${w} | ${fmt((w / shas.length) * 20)} | ${t} | ${fmt((t / shas.length) * 20)} |`,
    );
  }
  for (const variant of VARIANTS) {
    out.push("", `## ${sampleCount} sampled moves (${variant}, seed ${seed})`, "");
    out.push("| Commit | Subject | Directory | Layers | Changes |", "| --- | --- | --- | --- | --- |");
    for (const move of seededSample(summaries[variant].moves, sampleCount, seed)) {
      const changes =
        move.details.slice(0, 6).join(", ") + (move.details.length > 6 ? ` … (+${move.details.length - 6})` : "");
      out.push(
        `| \`${move.sha.slice(0, 9)}\` | ${move.subject.replace(/\|/gu, "\\|")} | \`${move.dir}\` | ${move.layers.join("+")} | ${changes} |`,
      );
    }
  }
  process.stdout.write(`${out.join("\n")}\n`);
}

await main();
