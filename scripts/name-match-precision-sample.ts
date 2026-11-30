#!/usr/bin/env tsx
/**
 * Precision sampler for the dynamic short-name fan-out's SINGLE-SURVIVOR edges
 * (bd tea-rags-mcp-m99j1.2.3).
 *
 * `resolveNarrowedFanout` emits one survivor at confidence 1 — the
 * name-matched fallback. A call whose receiver carries no static type is bound
 * to the one in-project def that spells the member, and that edge counts as
 * resolved; when the receiver is really a stdlib / gem / framework value
 * (`request.format`, `%w(a b).include?`, `account.errors.add`) the recall it
 * adds is a wrong target at full weight. This script measures how often that
 * is, and what a decline predicate costs.
 *
 *   sample — walk the corpus through the production resolver (the tally
 *     harness, `--time-only`), take every single-survivor `dynamic` site,
 *     stratify by receiver kind and shape and draw a seeded sample. Each JSONL
 *     row carries the call with its source window, the chosen target with its
 *     `def`, the mechanical EVIDENCE flags read off the production call
 *     context, and `label: null` for the labeller — the true target's symbol
 *     id, `"none"` when the chosen one is wrong, `"unsure"` when the receiver's
 *     runtime type is not decidable from the code. Pool counts go to stderr
 *     and to `<out>.pool.json`.
 *   score — the labelled sample's precision, overall and per dimension, both
 *     unweighted and weighted back to the strata's population shares (the draw
 *     gives every stratum a row, so the plain mean over-samples the small
 *     ones), with the `unsure` rows reported as the interval they leave open.
 *   apply — walk again, after a resolver change, and report per labelled site
 *     whether the name-matched edge survived: precision before and after, the
 *     correct edges lost and the wrong edges kept, each site listed, next to
 *     the kind-stats block the recall denominator reads.
 *
 * Usage:
 *   npx tsx scripts/name-match-precision-sample.ts sample --corpus <abs path> --n 200 --seed 1 --out /tmp/sample.jsonl
 *   npx tsx scripts/name-match-precision-sample.ts score /tmp/labelled.jsonl
 *   npx tsx scripts/name-match-precision-sample.ts apply --corpus <abs path> --labels /tmp/labelled.jsonl
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join, sep } from "node:path";

import type { CallContext, CallRef } from "../src/core/contracts/types/codegraph.js";
import { receiverIsAssignedLocal } from "../src/core/domains/language/kernel/index.js";
import { classifyRubyLiteralReceiver } from "../src/core/domains/language/ruby/resolver/strategies/ruby-dynamic-dispatch.js";
import {
  receiverChainTailIsExternal,
  receiverIsIndexAccess,
  resolveConstant,
} from "../src/core/domains/language/ruby/resolver/strategies/shared.js";
import { lookupRubySymbolsByShortName } from "../src/core/domains/language/ruby/resolver/strategies/short-name-lookup.js";
import { typeOfReceiver } from "../src/core/domains/language/ruby/resolver/strategies/type-propagation.js";
import type { ReceiverKind } from "../src/core/domains/trajectory/codegraph/symbols/receiver-kind.js";
import { formatKindStatsBlock, run, type TallySite } from "./codegraph-chain-tally.js";
import { receiverShape, stratifiedSample, type LabelledEdge, type ReceiverShape } from "./lib/residual-sample-core.js";

/** Lines of source kept before / after the call line, inside the enclosing `def`. */
const LINES_BEFORE = 24;
const LINES_AFTER = 8;
/** Lines of the chosen target's `def` shown after its signature. */
const TARGET_BODY = 14;

/** What the receiver's own text and the project's symbol table say about its type — read, never guessed. */
interface Evidence {
  /** The last dotted segment of the receiver when it names a member; null for a bare identifier. */
  tail: string | null;
  /** `tail` is an identifier NO Ruby file in the project defines — a framework / gem / generated reader. */
  tailNoProjectDef: boolean;
  /** `tail` has no `def` but is a persisted column of a model (`db/schema.rb`). */
  tailIsColumn: boolean;
  /** The chain's root is a constant that resolves to no in-project file. */
  rootConstantExternal: boolean;
  /** The core class of a literal receiver (`"s"`, `[]`, `{}`, `:sym`); null when not a literal. */
  literal: string | null;
  /** `tail` is one of `EXTERNAL_CHAIN_TAILS`. */
  tailVocabExternal: boolean;
  /** The receiver's outermost operation is an element reference. */
  indexAccess: boolean;
  /** The caller's def assigns this local (`conn = …`); params and block params are excluded. */
  assignedLocal: boolean;
  /** The form of the type the propagation engine gives the receiver; `untyped` when it gives none. */
  typeForm: string;
  /** The receiver is typed class / instance and that class resolves to no in-project file. */
  typeExternal: boolean;
  /**
   * A bare identifier the enclosing def does not bind — not a parameter, not a
   * block parameter, not an assigned or typed local — so it is a method of
   * `self` (read off the source text; approximate for multi-line parameter lists).
   */
  bareUnbound: boolean;
  /** For a bare identifier: how many in-project definitions spell it; undefined for a chain. */
  receiverProjectDefs?: number;
}

/** One sampled name-matched edge; `label` is the labeller's. */
interface NameMatchRow extends LabelledEdge {
  receiverKind: ReceiverKind;
  relPath: string;
  line: number;
  callText: string;
  receiver: string;
  member: string;
  targetRelPath: string;
  evidence: Evidence;
  /** The enclosing `def`, when it sits above the window. */
  head: string;
  source: string;
  target: string;
  /** The labeller's one-line reason and best guess at the receiver's runtime type. */
  reason?: string;
  receiverType?: string;
}

interface PoolStats {
  corpus: string;
  /** Single-survivor `dynamic` sites — the population the sample is drawn from. */
  singleSurvivor: number;
  /** Sites the fan-out answered with two or more `dynamic` edges, and the edges they carry. */
  fanSites: number;
  fanEdges: number;
  byStratum: Record<string, number>;
  byEvidence: Record<string, number>;
}

/** A site's answer in a walk — what a labelled site is compared against after a resolver change. */
interface AfterSite {
  outcome: string;
  missBucket: string | null;
  receiverKind: ReceiverKind;
  /** Every edge the site pushes: `edgeKind@confidence → target`. */
  edges: string[];
  /** The target of its single-survivor `dynamic` edge; absent when it has none. */
  nameMatched: string | null;
}

/** One single-survivor `dynamic` site with the evidence read off its context. */
interface MatchedSite extends TallySite {
  evidence: Evidence;
  shape: ReceiverShape;
}

interface Walk {
  /** Every name-matched site, keyed with its occurrence ordinal. */
  matched: Map<string, MatchedSite>;
  /** Every site's answer, keyed without the ordinal. */
  every: Map<string, AfterSite>;
  fanSites: number;
  fanEdges: number;
  kindStats: string;
}

const UNSURE = "unsure";

function argValue(flag: string): string | undefined {
  const index = process.argv.indexOf(flag);
  return index === -1 ? undefined : process.argv[index + 1];
}

const readJsonl = <T>(path: string): T[] =>
  readFileSync(path, "utf8")
    .split("\n")
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as T);

/** A call site's key across two walks: its place, its member and its text; the walk order breaks ties. */
function siteKey(site: Pick<TallySite, "relPath" | "call">): string {
  return [site.relPath, site.call.startLine, site.call.member, site.call.callText.replace(/[\t\r\n]/g, " ")].join(
    "\u0000",
  );
}

/**
 * Root and tail identifiers of a dotted receiver with its call arguments and
 * indexes removed. The tail is null for a bare identifier — no member to read.
 */
function chainEnds(receiver: string): { root: string; tail: string | null } {
  let text = receiver.replace(/[\r\n]+/g, " ");
  // Bracket groups go from the inside out; the chain spine is what is left.
  for (let previous = ""; previous !== text; ) {
    previous = text;
    text = text.replace(/\([^()]*\)/g, "").replace(/\[[^\]]*\]/g, "");
  }
  const parts = text
    .split(".")
    .map((part) => part.replace(/[&\s]+/g, ""))
    .filter((part) => part.length > 0);
  return { root: parts[0] ?? "", tail: parts.length > 1 ? (parts[parts.length - 1] ?? null) : null };
}

/** The identifiers a parameter list binds: `a, b = 1, *rest, k: 1, **opts, &blk` → a, b, rest, k, opts, blk. */
function paramIdentifiers(list: string): Set<string> {
  const names = new Set<string>();
  let depth = 0;
  let start = 0;
  const parts: string[] = [];
  for (let i = 0; i < list.length; i++) {
    const ch = list[i];
    if (ch === "(" || ch === "[" || ch === "{") depth++;
    else if (ch === ")" || ch === "]" || ch === "}") depth--;
    else if (ch === "," && depth === 0) {
      parts.push(list.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(list.slice(start));
  for (const part of parts) {
    const name = /^(?:\*\*|\*|&)?\s*([a-z_]\w*)/.exec(part.trim())?.[1];
    if (name !== undefined) names.add(name);
  }
  return names;
}

/** The enclosing `def`'s parameter text — from its `(` to the matching `)`, across lines when wrapped. */
function defParameterList(lines: string[], defIndex: number, callIndex: number): string | null {
  const defLine = lines[defIndex] ?? "";
  const open = defLine.indexOf("(");
  if (open !== -1) {
    let text = defLine.slice(open + 1);
    let index = defIndex;
    while (!text.includes(")") && index < callIndex && index - defIndex < 12) text += lines[++index];
    return text.replace(/\)[\s\S]*$/, "");
  }
  // `def run a, b` — the parameter list runs to the end of the line.
  return /^\s*def\s+[\w.?!=]+\s+([^\n;#]+)/.exec(defLine)?.[1] ?? null;
}

/** Names the enclosing `def` binds before the call: its parameters, its block parameters, its `rescue` bindings. */
function boundIdentifiers(lines: string[], defIndex: number, callIndex: number): Set<string> {
  const names = new Set<string>();
  const params = defParameterList(lines, defIndex, callIndex);
  if (params !== null) {
    for (const name of paramIdentifiers(params)) names.add(name);
  }
  for (let i = defIndex; i < callIndex; i++) {
    const line = lines[i] ?? "";
    for (const block of line.matchAll(/\|\s*([a-z_][\w\s,*]*)\|/g)) {
      for (const name of paramIdentifiers(block[1] ?? "")) names.add(name);
    }
    const rescued = /(?:rescue\b[^\n]*?=>|=>)\s*([a-z_]\w*)\s*$/.exec(line);
    if (rescued?.[1] !== undefined) names.add(rescued[1]);
  }
  return names;
}

function evidenceOf(call: CallRef, ctx: CallContext, lines: string[], callIndex: number): Evidence {
  const receiver = call.receiver ?? "";
  const { root, tail } = chainEnds(receiver);
  const tailIsIdentifier = tail !== null && /^[a-z_]\w*[?!]?$/.test(tail);
  const tailNoProjectDef = tailIsIdentifier && lookupRubySymbolsByShortName(ctx, tail, { role: "callee" }).length === 0;
  const type = typeOfReceiver(receiver, call.startLine, ctx, call.startColumn);
  const typedClass = type !== undefined && (type.form === "class" || type.form === "instance");
  const bare = tail === null && /^[a-z_]\w*[?!]?$/.test(receiver.trim());
  const bound =
    receiverIsAssignedLocal(call, ctx) ||
    Object.hasOwn(ctx.localBindings ?? {}, receiver) ||
    boundIdentifiers(lines, enclosingDefIndex(lines, callIndex), callIndex).has(receiver);
  return {
    tail: tailIsIdentifier ? tail : null,
    tailNoProjectDef,
    tailIsColumn:
      tailNoProjectDef &&
      lookupRubySymbolsByShortName(ctx, tail ?? "", { role: "callee", includeSchemaColumns: true }).some(
        (def) => def.isSchemaColumn === true,
      ),
    rootConstantExternal: tail !== null && /^[A-Z]/.test(root) && resolveConstant(root, ctx) === null,
    literal: classifyRubyLiteralReceiver(receiver),
    tailVocabExternal: receiverChainTailIsExternal(receiver),
    indexAccess: receiverIsIndexAccess(receiver),
    assignedLocal: receiverIsAssignedLocal(call, ctx),
    typeForm: type?.form ?? "untyped",
    typeExternal: typedClass ? resolveConstant(type.name, ctx) === null : false,
    bareUnbound: bare && !bound,
    ...(bare ? { receiverProjectDefs: lookupRubySymbolsByShortName(ctx, receiver, { role: "callee" }).length } : {}),
  };
}

const escapeRe = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Source lines per corpus file, read once per walk. */
class CorpusLines {
  private readonly cache = new Map<string, string[]>();

  constructor(private readonly root: string) {}

  of(relPath: string): string[] {
    let lines = this.cache.get(relPath);
    if (lines === undefined) {
      try {
        lines = readFileSync(join(this.root, relPath), "utf8").split("\n");
      } catch {
        lines = [];
      }
      this.cache.set(relPath, lines);
    }
    return lines;
  }
}

/** Index of the `def` the call sits in — the nearest `def` above it, at any indentation. */
function enclosingDefIndex(lines: string[], callIndex: number): number {
  for (let i = callIndex; i >= 0; i--) {
    if (/^\s*def\s/.test(lines[i] ?? "")) return i;
  }
  return 0;
}

/** The enclosing `def` and the lines around the call (call line marked `>>`). */
function callWindow(lines: string[], callIndex: number): { head: string; source: string } {
  const defIndex = enclosingDefIndex(lines, callIndex);
  const from = Math.max(defIndex, callIndex - LINES_BEFORE);
  const to = Math.min(lines.length - 1, callIndex + LINES_AFTER);
  const numbered = lines
    .slice(from, to + 1)
    .map((line, i) => `${from + i === callIndex ? ">>" : "  "} ${from + i + 1} ${line}`);
  return {
    head: from > defIndex ? `${defIndex + 1} ${lines[defIndex]}` : "",
    source: `${from > defIndex ? "   …\n" : ""}${numbered.join("\n")}${to < lines.length - 1 ? "\n   …" : ""}`,
  };
}

/** The chosen target's `def` (or the declaration that synthesises it) under its class header. */
function targetSnippet(corpus: CorpusLines, relPath: string, symbolId: string): string {
  const lines = corpus.of(relPath);
  const cut = Math.max(symbolId.lastIndexOf("#"), symbolId.lastIndexOf("."));
  const member = cut === -1 ? symbolId : symbolId.slice(cut + 1);
  const find = (pattern: RegExp): number => lines.findIndex((line) => pattern.test(line));
  let index = find(new RegExp(`^\\s*def\\s+(?:self\\.)?${escapeRe(member)}(?![\\w?!])`));
  if (index === -1) index = find(new RegExp(`:${escapeRe(member)}(?![\\w?!])`));
  if (index === -1) return `${relPath} ${symbolId} — declaration line not found`;
  const indent = lines[index].match(/^\s*/)?.[0].length ?? 0;
  let header = -1;
  for (let i = index - 1; i >= 0; i--) {
    if (/^\s*(?:class|module)\s/.test(lines[i] ?? "") && (lines[i].match(/^\s*/)?.[0].length ?? 0) < indent) {
      header = i;
      break;
    }
  }
  const body = lines
    .slice(index, Math.min(lines.length, index + TARGET_BODY + 1))
    .map((line, i) => `  ${index + i + 1} ${line}`);
  return [`${relPath} ${symbolId}`, ...(header === -1 ? [] : [`${header + 1} ${lines[header]}`]), ...body].join("\n");
}

/** Walk the corpus once through the production resolver: every site's answer, the name-matched ones with their evidence. */
async function walk(corpus: string): Promise<Walk> {
  const lines = new CorpusLines(corpus);
  const matched = new Map<string, MatchedSite>();
  const every = new Map<string, AfterSite>();
  const occurrences = new Map<string, number>();
  let fanSites = 0;
  let fanEdges = 0;
  const result = await run(corpus, "ruby", null, Number.MAX_SAFE_INTEGER, true, true, {
    timeOnly: true,
    kindStats: true,
    onSite: (site) => {
      const { verdict } = site;
      const dynamic = verdict.edges.filter((edge) => edge.edgeKind === "dynamic");
      const single = dynamic.length === 1 && dynamic[0]?.confidence === 1 ? (dynamic[0] ?? null) : null;
      if (dynamic.length > 1) {
        fanSites++;
        fanEdges += dynamic.length;
      }
      const key = siteKey(site);
      every.set(key, {
        outcome: verdict.outcome,
        missBucket: verdict.missBucket ?? null,
        receiverKind: verdict.receiverKind,
        edges: verdict.edges.map(
          (edge) => `${edge.edgeKind ?? "exact"}@${edge.confidence ?? 1} ${edge.targetSymbolId ?? "fileOnly"}`,
        ),
        nameMatched: single?.targetSymbolId ?? null,
      });
      if (single === null) return;
      const occurrence = occurrences.get(key) ?? 0;
      occurrences.set(key, occurrence + 1);
      const defIndex = enclosingDefIndex(lines.of(site.relPath), site.call.startLine - 1);
      matched.set(`${key}\u0000${occurrence}`, {
        ...site,
        evidence: evidenceOf(site.call, site.ctx, lines.of(site.relPath), site.call.startLine - 1),
        shape: receiverShape(site.call.receiver ?? "", lines.of(site.relPath)[defIndex] ?? ""),
      });
    },
  });
  return {
    matched,
    every,
    fanSites,
    fanEdges,
    kindStats:
      result.kindStats === undefined
        ? ""
        : formatKindStatsBlock(result.kindStats, result.kindSamples).slice(1).join("\n"),
  };
}

async function sample(): Promise<void> {
  const corpus = argValue("--corpus");
  if (corpus === undefined) {
    throw new Error(
      "usage: name-match-precision-sample.ts sample --corpus <abs path> [--n 200] [--seed 1] [--out sample.jsonl]",
    );
  }
  const out = argValue("--out");
  const n = Number(argValue("--n") ?? "200");
  const seed = Number(argValue("--seed") ?? "1");
  const { matched, fanSites, fanEdges } = await walk(corpus);
  const all = [...matched.values()];
  const stratumOf = (site: MatchedSite): string => `${site.verdict.receiverKind}|${site.shape}`;
  const candidates = all.map((site, index) => ({ site, index, id: String(index), stratum: stratumOf(site) }));
  const picked = new Set(stratifiedSample(candidates, n, seed).map((candidate) => candidate.id));
  const byStratum: Record<string, number> = {};
  for (const candidate of candidates) byStratum[candidate.stratum] = (byStratum[candidate.stratum] ?? 0) + 1;
  const byEvidence: Record<string, number> = {};
  const count = (key: string, hit: boolean): void => {
    if (hit) byEvidence[key] = (byEvidence[key] ?? 0) + 1;
  };
  for (const site of all) {
    count("tailNoProjectDef", site.evidence.tailNoProjectDef);
    count("tailNoProjectDef|chained", site.evidence.tailNoProjectDef && site.shape === "chained");
    count("rootConstantExternal", site.evidence.rootConstantExternal);
    count("tailVocabExternal", site.evidence.tailVocabExternal);
    count("indexAccess", site.evidence.indexAccess);
    count("literal", site.evidence.literal !== null);
    count("assignedLocal", site.evidence.assignedLocal);
    count("bareIdentifier", site.evidence.tail === null);
  }
  const pool: PoolStats = { corpus, singleSurvivor: all.length, fanSites, fanEdges, byStratum, byEvidence };
  process.stderr.write(
    `pool ${all.length} single-survivor dynamic edges (fan: ${fanSites} sites / ${fanEdges} edges) in ${Object.keys(byStratum).length} strata -> sampled ${picked.size}\n`,
  );
  process.stderr.write(`${JSON.stringify(pool, null, 2)}\n`);
  if (out !== undefined) writeFileSync(`${out}.pool.json`, `${JSON.stringify(pool, null, 2)}\n`);
  const source = new CorpusLines(corpus);
  const rows = candidates
    .filter((candidate) => picked.has(candidate.id))
    .map((candidate): NameMatchRow => {
      const { site } = candidate;
      const { call, verdict } = site;
      const edge = verdict.edges[0];
      const lines = source.of(site.relPath);
      const { head, source: window } = callWindow(lines, call.startLine - 1);
      return {
        id: candidate.id,
        stratum: candidate.stratum,
        kind: "nameMatched",
        pBucket: "0.9+",
        menuBucket: "1",
        receiverShape: site.shape,
        chosen: edge.targetSymbolId ?? "",
        p: 1,
        label: null,
        receiverKind: verdict.receiverKind,
        relPath: site.relPath,
        line: call.startLine,
        callText: call.callText.replace(/[\t\r\n]+/g, " "),
        receiver: call.receiver ?? "",
        member: call.member,
        targetRelPath: edge.targetRelPath,
        evidence: site.evidence,
        head,
        source: window,
        target: targetSnippet(source, edge.targetRelPath, edge.targetSymbolId ?? ""),
      };
    });
  const jsonl = rows.map((row) => JSON.stringify(row)).join("\n");
  if (out !== undefined) writeFileSync(out, `${jsonl}\n`);
  else process.stdout.write(`${jsonl}\n`);
}

const percent = (value: number): string => `${(value * 100).toFixed(1)}%`;

/** Wilson score interval at 95% for `correct / n`. */
function wilson(correct: number, n: number): [number, number] {
  if (n === 0) return [0, 0];
  const z = 1.959964;
  const p = correct / n;
  const denom = 1 + (z * z) / n;
  const centre = (p + (z * z) / (2 * n)) / denom;
  const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / denom;
  return [Math.max(0, centre - half), Math.min(1, centre + half)];
}

interface Cell {
  n: number;
  correct: number;
  wrong: number;
  unsure: number;
}

const isCorrect = (row: NameMatchRow): boolean => row.label !== null && row.label === row.chosen;

function cellsBy(rows: NameMatchRow[], keyOf: (row: NameMatchRow) => string): Record<string, Cell> {
  const cells: Record<string, Cell> = {};
  for (const row of rows) {
    if (row.label === null || row.label === undefined) continue;
    const cell = (cells[keyOf(row)] ??= { n: 0, correct: 0, wrong: 0, unsure: 0 });
    cell.n++;
    if (isCorrect(row)) cell.correct++;
    else if (row.label === UNSURE) cell.unsure++;
    else cell.wrong++;
  }
  return cells;
}

const renderCells = (title: string, cells: Record<string, Cell>): string[] => [
  `${title}:`,
  ...Object.entries(cells)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(
      ([key, cell]) =>
        `  ${key}  ${cell.correct}/${cell.n - cell.unsure} (${percent(cell.correct / (cell.n - cell.unsure))})${cell.unsure > 0 ? ` · unsure ${cell.unsure}` : ""}`,
    ),
];

function score(): void {
  const path = process.argv[3];
  if (!path) throw new Error("usage: name-match-precision-sample.ts score <labelled.jsonl> [--pool pool.json]");
  const rows = readJsonl<NameMatchRow>(path);
  const labelled = rows.filter((row) => row.label !== null && row.label !== undefined);
  const correct = labelled.filter(isCorrect).length;
  const unsure = labelled.filter((row) => row.label === UNSURE).length;
  const wrong = labelled.length - correct - unsure;
  const decidable = correct + wrong;
  const [lo, hi] = wilson(correct, decidable);
  const lines = [
    `labelled ${labelled.length}/${rows.length} · correct ${correct} · wrong ${wrong} · unsure ${unsure}`,
    `precision (decidable) ${percent(correct / decidable)} · Wilson 95% [${percent(lo)}, ${percent(hi)}]`,
    `with unsure counted wrong ${percent(correct / (decidable + unsure))} · counted correct ${percent((correct + unsure) / (decidable + unsure))}`,
  ];
  const poolPath = argValue("--pool") ?? `${path}.pool.json`;
  try {
    const pool = JSON.parse(readFileSync(poolPath, "utf8")) as PoolStats;
    const byStratum = cellsBy(rows, (row) => row.stratum);
    let weighted = 0;
    let covered = 0;
    for (const [stratum, size] of Object.entries(pool.byStratum)) {
      const cell = byStratum[stratum];
      if (cell === undefined || cell.n - cell.unsure === 0) continue;
      weighted += (size / pool.singleSurvivor) * (cell.correct / (cell.n - cell.unsure));
      covered += size;
    }
    lines.push(
      `stratum-weighted precision (pool ${pool.singleSurvivor}, strata covering ${percent(covered / pool.singleSurvivor)}) ${percent(weighted)}`,
    );
  } catch {
    lines.push("stratum-weighted precision: no pool file");
  }
  lines.push(
    ...renderCells(
      "by receiverKind",
      cellsBy(rows, (row) => row.receiverKind),
    ),
    ...renderCells(
      "by receiverShape",
      cellsBy(rows, (row) => row.receiverShape),
    ),
    ...renderCells(
      "by evidence.tailNoProjectDef",
      cellsBy(rows, (row) => String(row.evidence.tailNoProjectDef)),
    ),
    ...renderCells(
      "by evidence.tailNoProjectDef x receiverShape",
      cellsBy(rows, (row) => `${row.evidence.tailNoProjectDef}|${row.receiverShape}`),
    ),
    ...renderCells(
      "by evidence.rootConstantExternal",
      cellsBy(rows, (row) => String(row.evidence.rootConstantExternal)),
    ),
    ...renderCells(
      "by evidence.assignedLocal",
      cellsBy(rows, (row) => String(row.evidence.assignedLocal)),
    ),
  );
  process.stdout.write(`${lines.join("\n")}\n`);
}

/** Where a site the fan-out no longer name-matches landed — an edge of another kind, an external skip, or a miss bucket. */
function landedOn(site: AfterSite | undefined): string {
  if (site === undefined) return "siteGone";
  if (site.nameMatched !== null) return "nameMatched";
  if (site.outcome === "resolved") return `resolved: ${site.edges.join(", ") || "fileOnly"}`;
  return site.missBucket ?? site.outcome;
}

async function apply(): Promise<void> {
  const corpus = argValue("--corpus");
  const labels = argValue("--labels");
  if (corpus === undefined || labels === undefined) {
    throw new Error("usage: name-match-precision-sample.ts apply --corpus <abs path> --labels <labelled.jsonl>");
  }
  const rows = readJsonl<NameMatchRow>(labels).filter((row) => row.label !== null && row.label !== undefined);
  const { matched, every, fanSites, fanEdges, kindStats } = await walk(corpus);
  const describe = (row: NameMatchRow): string =>
    `${row.relPath}:${row.line} ${row.receiver}.${row.member} → ${row.chosen}`;
  let keptCorrect = 0;
  let keptWrong = 0;
  let keptUnsure = 0;
  const lostCorrect: string[] = [];
  const retargeted: string[] = [];
  const keptWrongRows: string[] = [];
  const outcomes = new Map<string, number>();
  for (const row of rows) {
    const site = every.get([row.relPath, row.line, row.member, row.callText].join("\u0000"));
    if (site?.nameMatched !== undefined && site.nameMatched !== null) {
      if (site.nameMatched !== row.chosen) {
        retargeted.push(`${describe(row)}  ⇒  ${site.nameMatched}`);
        continue;
      }
      if (isCorrect(row)) keptCorrect++;
      else if (row.label === UNSURE) keptUnsure++;
      else {
        keptWrong++;
        keptWrongRows.push(describe(row));
      }
      continue;
    }
    const where = landedOn(site);
    outcomes.set(where, (outcomes.get(where) ?? 0) + 1);
    if (isCorrect(row)) lostCorrect.push(`${describe(row)}  →  ${where}`);
  }
  const before = {
    correct: rows.filter(isCorrect).length,
    wrong: rows.filter((row) => row.label !== UNSURE && !isCorrect(row)).length,
    unsure: rows.filter((row) => row.label === UNSURE).length,
  };
  const declined = rows.length - keptCorrect - keptWrong - keptUnsure - retargeted.length;
  const declinedCorrect = lostCorrect.length;
  const declinedWrong = before.wrong - keptWrong;
  const [loBefore, hiBefore] = wilson(before.correct, before.correct + before.wrong);
  const [loAfter, hiAfter] = wilson(keptCorrect, keptCorrect + keptWrong);
  const lines = [
    `NAME-MATCH PRECISION · apply · ${corpus}`,
    `  population single-survivor dynamic edges now ${matched.size} (fan: ${fanSites} sites / ${fanEdges} edges)`,
    `  labelled ${rows.length} · correct ${before.correct} · wrong ${before.wrong} · unsure ${before.unsure}`,
    `  precision before (decidable) ${percent(before.correct / (before.correct + before.wrong))} · Wilson 95% [${percent(loBefore)}, ${percent(hiBefore)}]`,
    `  kept ${keptCorrect + keptWrong + keptUnsure} · declined ${declined} · retargeted ${retargeted.length}`,
    `    kept: correct ${keptCorrect} · wrong ${keptWrong} · unsure ${keptUnsure}`,
    `    declined: correct ${declinedCorrect} (LOST) · wrong ${declinedWrong} (removed) · unsure ${declined - declinedCorrect - declinedWrong}`,
    `  precision after (kept, decidable) ${percent(keptCorrect / (keptCorrect + keptWrong))} · Wilson 95% [${percent(loAfter)}, ${percent(hiAfter)}]`,
    "  declined sites landed on:",
    ...[...outcomes.entries()].sort((a, b) => b[1] - a[1]).map(([where, count]) => `    ${count}  ${where}`),
    `  LOST CORRECT (${lostCorrect.length}):`,
    ...lostCorrect.map((line) => `    ${line}`),
    `  RETARGETED (${retargeted.length}):`,
    ...retargeted.map((line) => `    ${line}`),
    `  KEPT WRONG (${keptWrongRows.length}):`,
    ...keptWrongRows.map((line) => `    ${line}`),
    "",
    "KIND STATS (after)",
    kindStats,
  ];
  process.stdout.write(`${lines.join("\n")}\n`);
}

async function main(): Promise<void> {
  const command = process.argv[2];
  if (command === "sample") {
    await sample();
    return;
  }
  if (command === "score") {
    score();
    return;
  }
  if (command === "apply") {
    await apply();
    return;
  }
  throw new Error("usage: name-match-precision-sample.ts sample|score|apply (see the file header)");
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split(sep).pop() ?? "")) {
  main().catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`);
    process.exitCode = 1;
  });
}
