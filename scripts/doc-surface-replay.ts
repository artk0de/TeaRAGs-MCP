#!/usr/bin/env tsx
/**
 * Member surface recall gate (bd tea-rags-mcp-bwilt.2.8, spec
 * `docs/superpowers/specs/2026-12-20-doc-drift-surface-targets-design.md`
 * "Measurement gate"). Offline and read-only: for each type-kind doc target,
 * replays the last N commits that touched its file and asks, per commit,
 * whether the production surface hash moved where an independent oracle saw a
 * surface change. Not shipped.
 *
 *   Keys — `--project <alias>` (default `tea-rags`): every `surface` key the
 *     stored stamps cite (`cg_doc_section_stamps`), plus every `symbol` key
 *     whose HEAD definition is a type kind (a revision-10 index cites types by
 *     symbol key). The graph DB opens READ_ONLY, or through the daemon's
 *     snapshot export when the daemon holds it (`lib/residual-graph-source.ts`).
 *     `--repo <path>`: no stamps, every type-kind definition of HEAD's tracked
 *     code files — for a checkout with no index.
 *   Replay — per key, per commit C of `git log -n <commits> -- <file>`, the
 *     file text at `C^` and `C` (`git show`), extracted by the production
 *     `extractFileInMemory`, gives:
 *       body    — `symbolBodyHash` over the key's definitions (the old stamp);
 *       surface — `memberSurfaceHash` of `MemberSurfaceIndex#linesOf` (new);
 *       oracle  — `oracleSurfaceOf`, below.
 *   Oracle — a separate code path over the tree-sitter tree, sharing only the
 *     walker's symbol rows (which definitions exist, their line ranges): the
 *     direct members are the definitions inside a type row whose nearest
 *     enclosing definition is that row; each member's header is its AST node
 *     text up to its `body` field (through `definition` / `declaration` /
 *     `value` wrappers, so an arrow field keeps its parameters); the residual
 *     is the type node text minus the member nodes. Comment nodes are dropped
 *     everywhere — a comment edit the surface hashes is accepted noise. It
 *     never calls the header lexer of `member-surface.ts`.
 *   Report — per kind: oracle × surface confusion, the body hash beside it
 *     (`bodyMovedSurfaceStill` = the noise the surface removes), recall
 *     (required 1) and precision, every miss, a sample of surface-only moves.
 *
 * Exit codes: 0 recall 1 over pairs > 0; 1 a miss; 2 shallow clone (no history);
 * 3 nothing measured (0 pairs).
 *
 * Usage:
 *   npx tsx scripts/doc-surface-replay.ts [--project tea-rags] [--commits 50] [--max-keys N] [--json]
 *   npx tsx scripts/doc-surface-replay.ts --repo <checkout> [--commits 50] [--max-keys N] [--json]
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import Parser from "tree-sitter";

import type { SymbolDefinition } from "../src/core/contracts/types/codegraph.js";
import { collectSymbols, DefaultSymbolIdComposer, LanguageFactory } from "../src/core/domains/language/index.js";
import {
  isMemberSurfaceKind,
  memberSurfaceHash,
  MemberSurfaceIndex,
} from "../src/core/domains/trajectory/codegraph/doc-references/member-surface.js";
import { symbolBodyHash } from "../src/core/domains/trajectory/codegraph/doc-references/target-body-hash.js";
import { decodeDocTargetKey } from "../src/core/domains/trajectory/codegraph/doc-references/target-key.js";
import { symbolDefinitionsOf } from "../src/core/domains/trajectory/codegraph/index.js";
import {
  CODEGRAPH_LANGUAGES,
  extensionOf,
  loadCodegraphGrammarSync,
} from "../src/core/domains/trajectory/codegraph/symbols/file-extractor.js";
import {
  extractFileInMemory,
  type InMemoryExtractionDeps,
} from "../src/core/domains/trajectory/codegraph/symbols/in-memory-extraction.js";
import { fileContentHash } from "../src/core/primitives/ids/index.js";
import { openResidualSources, resolveResidualSourcePaths } from "./lib/residual-graph-source.js";

export interface DocSurfaceKey {
  relPath: string;
  symbolId: string;
}

export interface SurfaceConfusionCounts {
  /** Commits where the type exists on both sides. */
  pairs: number;
  oracleAndSurface: number;
  /** A miss: the oracle saw a surface change, the surface hash did not move. */
  oracleOnly: number;
  surfaceOnly: number;
  neither: number;
  bodyMoved: number;
  /** The body hash moved and the surface did not: noise the surface removes. */
  bodyMovedSurfaceStill: number;
  /** Commits where the type is missing on either side (added, removed, renamed). */
  absent: number;
  /** Members or type rows the oracle could not match to an AST node (line text used). */
  oracleFallbacks: number;
}

export interface DocSurfaceReplayRow {
  relPath: string;
  symbolId: string;
  kind: string;
  commit: string;
}

export interface DocSurfaceReplayReport {
  keys: number;
  byKind: Record<string, SurfaceConfusionCounts>;
  totals: SurfaceConfusionCounts & { recall: number | null; precision: number | null };
  misses: DocSurfaceReplayRow[];
  surfaceOnlySamples: DocSurfaceReplayRow[];
  extractionErrors: number;
}

export interface OracleSurface {
  lines: string[];
  fallbacks: number;
}

const SEPARATOR = String.fromCharCode(0);
const BODY_HOLDER_FIELDS = ["definition", "declaration", "value"] as const;
const SURFACE_ONLY_SAMPLE_LIMIT = 10;

function gitIn(cwd: string, args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    maxBuffer: 1 << 30,
    stdio: ["ignore", "pipe", "ignore"],
  });
}

/** A shallow clone has no history to replay: every key would read "absent" and the gate would pass vacuously. */
function isShallowRepository(repoRoot: string): boolean {
  return gitIn(repoRoot, ["rev-parse", "--is-shallow-repository"]).trim() === "true";
}

function showFile(repoRoot: string, rev: string, relPath: string): string | undefined {
  try {
    return gitIn(repoRoot, ["show", `${rev}:${relPath}`]);
  } catch {
    return undefined;
  }
}

function compareCodeUnits(a: string, b: string): number {
  if (a < b) return -1;
  return a > b ? 1 : 0;
}

const collapse = (text: string): string => text.replace(/\s+/gu, " ").trim();

const isRanged = (def: SymbolDefinition): def is SymbolDefinition & { startLine: number; endLine: number } =>
  def.startLine !== undefined && def.endLine !== undefined;

const contains = (outer: SymbolDefinition, inner: SymbolDefinition): boolean =>
  isRanged(outer) && isRanged(inner) && outer.startLine <= inner.startLine && inner.endLine <= outer.endLine;

const spanOf = (def: SymbolDefinition): number => (isRanged(def) ? def.endLine - def.startLine : Infinity);

function definitionsOfText(deps: InMemoryExtractionDeps, relPath: string, text: string): SymbolDefinition[] | null {
  const extraction = extractFileInMemory(deps, relPath, text);
  if (extraction === null) return null;
  return symbolDefinitionsOf(extraction).filter((def) => def.isSchemaColumn !== true);
}

const parsers = new Map<string, Parser>();

function parse(deps: InMemoryExtractionDeps, relPath: string, text: string): Parser.Tree {
  const extension = extensionOf(relPath);
  let parser = parsers.get(extension);
  if (parser === undefined) {
    parser = new Parser();
    parser.setLanguage(loadCodegraphGrammarSync(deps.languageFactory, extension));
    parsers.set(extension, parser);
  }
  return parser.parse(text);
}

/** The node spanning exactly the definition's rows, the one named `shortName` first, else the outermost. */
function nodeOfDefinition(root: Parser.SyntaxNode, def: SymbolDefinition): Parser.SyntaxNode | undefined {
  if (!isRanged(def)) return undefined;
  const firstRow = def.startLine - 1;
  const lastRow = def.endLine - 1;
  const candidates: Parser.SyntaxNode[] = [];
  const stack: Parser.SyntaxNode[] = [root];
  for (let node = stack.pop(); node !== undefined; node = stack.pop()) {
    if (node.startPosition.row > firstRow || node.endPosition.row < lastRow) continue;
    if (node.startPosition.row === firstRow && node.endPosition.row === lastRow) candidates.push(node);
    stack.push(...[...node.namedChildren].reverse());
  }
  const named = candidates.find((node) => nameOfNode(node) === def.shortName);
  return named ?? candidates[0];
}

/** The length of the `;` terminator right after a member node, on the same line; 0 when none follows. */
function memberTerminatorLength(node: Parser.SyntaxNode): number {
  const next = node.nextSibling;
  if (next?.type !== ";" || next.startPosition.row !== node.endPosition.row) return 0;
  return next.endIndex - node.endIndex;
}

function nameOfNode(node: Parser.SyntaxNode): string | undefined {
  const name = node.childForFieldName("name");
  if (name) return name.text;
  for (const field of BODY_HOLDER_FIELDS) {
    const inner = node.childForFieldName(field);
    if (inner) return nameOfNode(inner);
  }
  return undefined;
}

/** End of a member's header: where its `body` field starts, looked up through the wrapper fields. */
function headerEnd(node: Parser.SyntaxNode): number {
  const body = node.childForFieldName("body");
  if (body) return body.startIndex;
  for (const field of BODY_HOLDER_FIELDS) {
    const inner = node.childForFieldName(field);
    if (inner) {
      const end = headerEnd(inner);
      if (end < inner.endIndex) return end;
    }
  }
  return node.endIndex;
}

function commentRanges(node: Parser.SyntaxNode): [number, number][] {
  const ranges: [number, number][] = [];
  const stack: Parser.SyntaxNode[] = [node];
  for (let current = stack.pop(); current !== undefined; current = stack.pop()) {
    if (current.type.includes("comment")) ranges.push([current.startIndex, current.endIndex]);
    else stack.push(...current.namedChildren);
  }
  return ranges;
}

/**
 * Ruby gives an empty class/module/method no `body` field, so its header runs
 * to the node end. The closing `end` keyword and the `;` separators are layout,
 * never surface: `class A; end`, `class A` + `end`, and `def f` + a body all
 * share one header. Brace languages carry neither token, so they are left alone.
 */
function rubyLayoutRanges(relPath: string, node: Parser.SyntaxNode): [number, number][] {
  if (!relPath.endsWith(".rb")) return [];
  const ranges: [number, number][] = [];
  for (const child of node.children) {
    if (child.type === ";") ranges.push([child.startIndex, child.endIndex]);
  }
  const last = node.children[node.children.length - 1];
  if (last?.type === "end") ranges.push([last.startIndex, last.endIndex]);
  return ranges;
}

function lineOffsets(text: string): number[] {
  const offsets = [0];
  for (let index = 0; index < text.length; index++) if (text[index] === "\n") offsets.push(index + 1);
  return offsets;
}

function lineSpan(offsets: number[], text: string, def: SymbolDefinition): [number, number] {
  if (!isRanged(def)) return [0, text.length];
  const end = offsets[def.endLine] ?? text.length;
  return [offsets[def.startLine - 1] ?? 0, Math.max(0, end - 1)];
}

/** `text[start, end)` with the excluded ranges removed; newlines always kept, so line structure survives. */
function keptText(text: string, start: number, end: number, excluded: readonly [number, number][]): string {
  let out = "";
  for (let index = start; index < end; index++) {
    const char = text[index];
    if (char === "\n" || !excluded.some(([from, to]) => index >= from && index < to)) out += char;
  }
  return out;
}

/**
 * The oracle's view of the surface of `symbolId` in `text`: sorted lines of
 * member headers (`m`) and residual type text (`r`), comments dropped.
 * `undefined` when the file defines no type-kind row of that id.
 */
export function oracleSurfaceOf(
  deps: InMemoryExtractionDeps,
  relPath: string,
  text: string,
  symbolId: string,
  definitions?: readonly SymbolDefinition[],
): OracleSurface | undefined {
  const defs = definitions ?? definitionsOfText(deps, relPath, text);
  if (!defs) return undefined;
  const types = defs
    .filter((def) => def.symbolId === symbolId && isMemberSurfaceKind(def.symbolKind))
    .sort((a, b) => (a.startLine ?? 0) - (b.startLine ?? 0));
  if (types.length === 0) return undefined;
  const others = defs.filter((def) => !types.includes(def) && isRanged(def));
  // A definition spanning its whole type row (an implicit constructor) is a
  // member, never the enclosing scope of the others.
  const between = (type: SymbolDefinition, member: SymbolDefinition): boolean =>
    others.some(
      (other) =>
        other !== member &&
        contains(type, other) &&
        spanOf(other) < spanOf(type) &&
        contains(other, member) &&
        spanOf(other) > spanOf(member),
    );
  const members = others.filter((member) => types.some((type) => contains(type, member) && !between(type, member)));

  const root = parse(deps, relPath, text).rootNode;
  const offsets = lineOffsets(text);
  let fallbacks = 0;
  const lines: string[] = [];
  const typeNodes = types.map((type) => nodeOfDefinition(root, type));
  // A member whose node is (or encloses) a type node keeps the type text in the residual.
  const coversType = (node: Parser.SyntaxNode): boolean =>
    typeNodes.some(
      (type) => type !== undefined && node.startIndex <= type.startIndex && node.endIndex >= type.endIndex,
    );

  const memberSpans: [number, number][] = [];
  const seen = new Map<string, number>();
  for (const member of [...members].sort((a, b) => (a.startLine ?? 0) - (b.startLine ?? 0))) {
    const node = nodeOfDefinition(root, member);
    const count = (seen.get(member.symbolId) ?? 0) + 1;
    seen.set(member.symbolId, count);
    const key = count === 1 ? member.symbolId : `${member.symbolId}~${count}`;
    // bd tea-rags-mcp-lfj89: a member the walker recorded private is cut from the residual and gets no line.
    const surfaced = member.visibility !== "private";
    if (node === undefined) {
      fallbacks++;
      const span = lineSpan(offsets, text, member);
      memberSpans.push(span);
      if (surfaced) lines.push(["m", key, collapse(text.slice(span[0], span[1]))].join(SEPARATOR));
      continue;
    }
    // A field's `;` is a sibling token in the class body, not part of the field node: it goes with the member.
    if (!coversType(node)) memberSpans.push([node.startIndex, node.endIndex + memberTerminatorLength(node)]);
    if (!surfaced) continue;
    const header = keptText(text, node.startIndex, headerEnd(node), [
      ...commentRanges(node),
      ...rubyLayoutRanges(relPath, node),
    ]);
    lines.push(["m", key, collapse(header)].join(SEPARATOR));
  }

  let order = 0;
  for (const [index, type] of types.entries()) {
    const node = typeNodes[index];
    if (node === undefined) fallbacks++;
    const [start, end] = node ? [node.startIndex, node.endIndex] : lineSpan(offsets, text, type);
    const excluded = [...memberSpans, ...(node ? commentRanges(node) : [])];
    for (const line of keptText(text, start, end, excluded).split("\n")) {
      const normalized = collapse(line);
      if (normalized !== "") lines.push(["r", String(order++), normalized].join(SEPARATOR));
    }
  }
  return { lines: lines.sort(compareCodeUnits), fallbacks };
}

interface VersionView {
  oracle: OracleSurface;
  surface: string;
  body: string;
  kind: string;
}

function viewOf(
  deps: InMemoryExtractionDeps,
  relPath: string,
  text: string,
  symbolId: string,
  definitionsCache: Map<string, SymbolDefinition[] | null>,
): VersionView | undefined {
  let defs = definitionsCache.get(text);
  if (defs === undefined) {
    defs = definitionsOfText(deps, relPath, text);
    definitionsCache.set(text, defs);
  }
  if (!defs) return undefined;
  const oracle = oracleSurfaceOf(deps, relPath, text, symbolId, defs);
  if (!oracle) return undefined;
  const surfaceLines = new MemberSurfaceIndex({
    definitions: defs,
    readFile: (path) => (path === relPath ? text : undefined),
  }).linesOf(relPath, symbolId);
  if (!surfaceLines) return undefined;
  const own = defs.filter((def) => def.symbolId === symbolId);
  const body = own.every(isRanged)
    ? symbolBodyHash(
        text,
        own.map((def) => ({ startLine: def.startLine, endLine: def.endLine })),
      )
    : fileContentHash(text);
  const kind = own.find((def) => isMemberSurfaceKind(def.symbolKind))?.symbolKind ?? "unknown";
  return { oracle, surface: memberSurfaceHash(surfaceLines), body, kind };
}

const emptyCounts = (): SurfaceConfusionCounts => ({
  pairs: 0,
  oracleAndSurface: 0,
  oracleOnly: 0,
  surfaceOnly: 0,
  neither: 0,
  bodyMoved: 0,
  bodyMovedSurfaceStill: 0,
  absent: 0,
  oracleFallbacks: 0,
});

function addCounts(into: SurfaceConfusionCounts, from: SurfaceConfusionCounts): void {
  for (const field of Object.keys(into) as (keyof SurfaceConfusionCounts)[]) into[field] += from[field];
}

const sameLines = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((line, index) => line === b[index]);

/** Replays every key over the last `commits` commits of its file. */
export function replayDocSurface(input: {
  repoRoot: string;
  keys: readonly DocSurfaceKey[];
  commits: number;
  deps: InMemoryExtractionDeps;
}): DocSurfaceReplayReport {
  const { repoRoot, deps } = input;
  const byKind: Record<string, SurfaceConfusionCounts> = {};
  const misses: DocSurfaceReplayRow[] = [];
  const surfaceOnlySamples: DocSurfaceReplayRow[] = [];
  let extractionErrors = 0;

  const keysByFile = new Map<string, string[]>();
  for (const { relPath, symbolId } of input.keys) {
    const ids = keysByFile.get(relPath) ?? [];
    if (!ids.includes(symbolId)) ids.push(symbolId);
    keysByFile.set(relPath, ids);
  }

  for (const [relPath, symbolIds] of keysByFile) {
    const log = gitIn(repoRoot, ["log", "-n", String(input.commits), "--format=%H", "--", relPath]);
    const commits = log.split("\n").filter((sha) => sha !== "");
    // One extraction per distinct file text, shared by every key of the file.
    const definitionsCache = new Map<string, SymbolDefinition[] | null>();
    for (const commit of commits) {
      const before = showFile(repoRoot, `${commit}^`, relPath);
      const after = showFile(repoRoot, commit, relPath);
      for (const symbolId of symbolIds) {
        let older: VersionView | undefined;
        let newer: VersionView | undefined;
        try {
          older = before === undefined ? undefined : viewOf(deps, relPath, before, symbolId, definitionsCache);
          newer = after === undefined ? undefined : viewOf(deps, relPath, after, symbolId, definitionsCache);
        } catch {
          extractionErrors++;
          continue;
        }
        const kind = newer?.kind ?? older?.kind ?? "unknown";
        const counts = (byKind[kind] ??= emptyCounts());
        if (older === undefined || newer === undefined) {
          counts.absent++;
          continue;
        }
        counts.pairs++;
        counts.oracleFallbacks += older.oracle.fallbacks + newer.oracle.fallbacks;
        const oracleMoved = !sameLines(older.oracle.lines, newer.oracle.lines);
        const surfaceMoved = older.surface !== newer.surface;
        const bodyMoved = older.body !== newer.body;
        const row = { relPath, symbolId, kind, commit: commit.slice(0, 12) };
        if (oracleMoved && surfaceMoved) counts.oracleAndSurface++;
        else if (oracleMoved) {
          counts.oracleOnly++;
          misses.push(row);
        } else if (surfaceMoved) {
          counts.surfaceOnly++;
          if (surfaceOnlySamples.length < SURFACE_ONLY_SAMPLE_LIMIT) surfaceOnlySamples.push(row);
        } else counts.neither++;
        if (bodyMoved) counts.bodyMoved++;
        if (bodyMoved && !surfaceMoved) counts.bodyMovedSurfaceStill++;
      }
    }
  }

  const totals = emptyCounts();
  for (const counts of Object.values(byKind)) addCounts(totals, counts);
  const positives = totals.oracleAndSurface + totals.oracleOnly;
  const moved = totals.oracleAndSurface + totals.surfaceOnly;
  return {
    keys: input.keys.length,
    byKind,
    totals: {
      ...totals,
      recall: positives === 0 ? null : totals.oracleAndSurface / positives,
      precision: moved === 0 ? null : totals.oracleAndSurface / moved,
    },
    misses,
    surfaceOnlySamples,
    extractionErrors,
  };
}

/** Every type-kind definition of the tracked code files of `repoRoot`'s working tree, by file then line. */
export function typeKeysOfTree(repoRoot: string, deps: InMemoryExtractionDeps): DocSurfaceKey[] {
  const keys: DocSurfaceKey[] = [];
  const files = gitIn(repoRoot, ["ls-files"])
    .split("\n")
    .filter((relPath) => relPath !== "" && CODEGRAPH_LANGUAGES[extensionOf(relPath)] !== undefined)
    .sort(compareCodeUnits);
  for (const relPath of files) {
    let defs: SymbolDefinition[] | null;
    try {
      defs = definitionsOfText(deps, relPath, readFileSync(join(repoRoot, relPath), "utf8"));
    } catch {
      continue;
    }
    const seen = new Set<string>();
    for (const def of (defs ?? []).sort((a, b) => (a.startLine ?? 0) - (b.startLine ?? 0))) {
      if (!isMemberSurfaceKind(def.symbolKind) || seen.has(def.symbolId)) continue;
      seen.add(def.symbolId);
      keys.push({ relPath, symbolId: def.symbolId });
    }
  }
  return keys;
}

/** Type-kind keys the stored stamps of `project` cite; a symbol key counts when HEAD defines it as a type. */
async function stampedTypeKeys(
  project: string,
  deps: InMemoryExtractionDeps,
): Promise<{ repoRoot: string; keys: DocSurfaceKey[] }> {
  const paths = await resolveResidualSourcePaths({ project });
  const sources = await openResidualSources(paths);
  let rows: { target_key: string }[];
  try {
    rows = await sources.graph.queryAll<{ target_key: string }>(
      "SELECT DISTINCT target_key FROM cg_doc_section_stamps",
    );
  } finally {
    await sources.close();
  }
  const repoRoot = paths.projectRoot ?? process.cwd();
  const keys: DocSurfaceKey[] = [];
  const headDefs = new Map<string, SymbolDefinition[] | null>();
  for (const { target_key: key } of rows) {
    const target = decodeDocTargetKey(key);
    if (target?.kind === "surface") keys.push({ relPath: target.relPath, symbolId: target.symbolId });
    if (target?.kind !== "symbol") continue;
    if (!headDefs.has(target.relPath)) {
      const text = showFile(repoRoot, "HEAD", target.relPath);
      try {
        headDefs.set(target.relPath, text === undefined ? null : definitionsOfText(deps, target.relPath, text));
      } catch {
        headDefs.set(target.relPath, null);
      }
    }
    const isType = headDefs
      .get(target.relPath)
      ?.some((def) => def.symbolId === target.symbolId && isMemberSurfaceKind(def.symbolKind));
    if (isType) keys.push({ relPath: target.relPath, symbolId: target.symbolId });
  }
  const unique = new Map(keys.map((entry) => [`${entry.relPath}${SEPARATOR}${entry.symbolId}`, entry]));
  return { repoRoot, keys: [...unique.values()] };
}

function argValue(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? undefined : process.argv[index + 1];
}

const ratio = (value: number | null): string => (value === null ? "n/a" : value.toFixed(4));

function renderMarkdown(report: DocSurfaceReplayReport, source: string, commits: number): string {
  const out = [
    `# Member surface replay — ${source}, last ${commits} commits per file, ${report.keys} keys`,
    "",
    "| kind | pairs | oracle∧surface | oracle only (miss) | surface only | neither | body moved | body moved, surface still | absent | oracle fallbacks |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
  ];
  const rows: [string, SurfaceConfusionCounts][] = [...Object.entries(report.byKind), ["total", report.totals]];
  for (const [kind, c] of rows) {
    out.push(
      `| ${kind} | ${c.pairs} | ${c.oracleAndSurface} | ${c.oracleOnly} | ${c.surfaceOnly} | ${c.neither} | ${c.bodyMoved} | ${c.bodyMovedSurfaceStill} | ${c.absent} | ${c.oracleFallbacks} |`,
    );
  }
  out.push(
    "",
    `recall ${ratio(report.totals.recall)} (required 1) · precision ${ratio(report.totals.precision)} · extraction errors ${report.extractionErrors}`,
    "",
    `## Misses (${report.misses.length})`,
    ...report.misses.map((row) => `- ${row.kind} ${row.relPath} ${row.symbolId} @ ${row.commit}`),
    "",
    `## Surface-only samples (${report.surfaceOnlySamples.length})`,
    ...report.surfaceOnlySamples.map((row) => `- ${row.kind} ${row.relPath} ${row.symbolId} @ ${row.commit}`),
  );
  return out.join("\n");
}

async function main(): Promise<void> {
  const commits = Number.parseInt(argValue("commits") ?? "50", 10);
  const maxKeys = argValue("max-keys");
  const repo = argValue("repo");
  const deps: InMemoryExtractionDeps = {
    languageFactory: await LanguageFactory.preloaded(),
    collectSymbols,
    composer: new DefaultSymbolIdComposer(),
  };
  const project = argValue("project") ?? "tea-rags";
  const { repoRoot, keys } =
    repo === undefined ? await stampedTypeKeys(project, deps) : { repoRoot: repo, keys: typeKeysOfTree(repo, deps) };
  if (isShallowRepository(repoRoot)) {
    process.stderr.write(
      `doc-surface-replay: ${repoRoot} is a shallow clone (no history to replay); unshallow it or pick another checkout\n`,
    );
    process.exitCode = 2;
    return;
  }
  const selected = maxKeys === undefined ? keys : keys.slice(0, Number.parseInt(maxKeys, 10));
  process.stderr.write(`doc-surface-replay: ${keys.length} type-kind keys, replaying ${selected.length}\n`);
  const report = replayDocSurface({ repoRoot, keys: selected, commits, deps });
  const source = repo === undefined ? `project ${project}` : `repo ${repo}`;
  process.stdout.write(
    `${process.argv.includes("--json") ? JSON.stringify(report, null, 2) : renderMarkdown(report, source, commits)}\n`,
  );
  if (report.totals.oracleOnly > 0) {
    process.exitCode = 1;
  } else if (report.totals.pairs === 0) {
    process.stderr.write("doc-surface-replay: nothing measured (0 pairs)\n");
    process.exitCode = 3;
  }
}

if (process.argv[1]?.endsWith("doc-surface-replay.ts")) {
  await main();
}
