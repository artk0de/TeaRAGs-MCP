#!/usr/bin/env tsx
/**
 * Doc→code edge yield + precision spike (bd tea-rags-mcp-kv08a.1, gate for the
 * associative retrieval epic kv08a). Offline and read-only: doc sections come
 * out of the existing index (`scripts/lib/kv08a/doc-sections.ts`), symbols out
 * of the project's codegraph DuckDB opened READ_ONLY (or through the daemon's
 * snapshot export when the daemon holds the file — `residual-graph-source.ts`).
 * Nothing is written to Qdrant or DuckDB.
 *
 *   extract — per doc section, `link` edges (markdown links, autolinks, repo
 *     paths resolved to an existing tracked file / directory) and `symbol`
 *     edges (identifier mentions resolved through the codegraph symbol table,
 *     `exact` | `unique-name` | `ambiguous` with the candidate count). Writes
 *     the edges JSONL, `<out>.sections.jsonl` (text of every section with an
 *     edge, for the sampler) and `<out>.yield.json` (file / section yield per
 *     kind and per genre, the mention→resolution funnel).
 *   sample — seeded draw stratified by kind × resolution; each row carries the
 *     section window around the mention, the target snippet and `label: null`
 *     (`"correct" | "wrong" | "unsure"` for the labeller). Pool counts go to
 *     `<out>.pool.json`.
 *   score — precision per kind / stratum, unweighted and weighted back to the
 *     pool's stratum shares, the unsure rows as an interval.
 *   rescore — the production acceptance gates (`acceptDocReference`) applied
 *     to a labelled sample and to the full edge pool: kept / dropped per
 *     stratum and per rule, precision of the KEPT doc→code edges (unweighted
 *     and re-weighted to the kept pool), and the section yield before / after
 *     per genre. `hasCodeUnder` comes from `git ls-files` of the project root.
 *     `--reresolve <alias>` first resolves every symbol edge again, by the
 *     current production resolver, against that project's symbol table and
 *     the `<edges>.sections.jsonl` text (`reresolveSymbolEdge`), so a
 *     resolution change is measured on the same pool, before and after.
 *
 * Usage:
 *   npx tsx scripts/kv08a-doc-edges.ts extract --project taxdome --out research/.../edges.jsonl [--path-pattern 'docs/**'] [--from-disk]
 *   npx tsx scripts/kv08a-doc-edges.ts sample --in research/.../edges.jsonl --out research/.../sample.jsonl --n 120 --seed 1
 *   npx tsx scripts/kv08a-doc-edges.ts score --in research/.../sample.labelled.jsonl [--pool research/.../sample.jsonl.pool.json]
 *   npx tsx scripts/kv08a-doc-edges.ts rescore --in research/.../sample.labelled.jsonl --edges research/.../edges.jsonl [--project-root <dir>] [--out <rescore.json>] [--reresolve <alias>]
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, posix, sep } from "node:path";

import {
  bumpFunnel,
  createRepoFileSet,
  docEdgeStratum,
  extractLinkMentions,
  extractSymbolMentions,
  reresolveSymbolEdge,
  resolveLinkTarget,
  scoreLabelledDocEdges,
  summarizeDocEdgeYield,
  summarizeDocReferenceRescore,
  SymbolMentionIndex,
  type CodegraphSymbolRow,
  type DocEdge,
  type DocEdgeFunnel,
  type DocEdgeLabel,
  type DocEdgePool,
  type DocEdgePrecisionCell,
  type DocReferenceContext,
  type LabelledDocEdgeRow,
  type LinkTargetMatch,
  type RepoFileSet,
  type SymbolEdgeResolution,
} from "./lib/kv08a/doc-edges-core.js";
import {
  chunkDocSectionsFromDisk,
  lookupDocProject,
  readDocSections,
  type DocSection,
} from "./lib/kv08a/doc-sections.js";
import { openResidualSources, resolveResidualSourcePaths } from "./lib/residual-graph-source.js";
import { stratifiedSample } from "./lib/residual-sample-core.js";

/** Lines of section text kept before / after the mention line. */
const WINDOW_BEFORE = 4;
const WINDOW_AFTER = 4;
/** Lines of target shown. */
const TARGET_LINES = 16;

function argValue(flag: string): string | undefined {
  const index = process.argv.indexOf(flag);
  return index === -1 ? undefined : process.argv[index + 1];
}

const hasFlag = (flag: string): boolean => process.argv.includes(flag);

function readJsonl<T>(path: string): T[] {
  return readFileSync(path, "utf8")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line) as T);
}

// ---------------------------------------------------------------------------
// extract
// ---------------------------------------------------------------------------

function repoFileSet(projectRoot: string): RepoFileSet {
  return createRepoFileSet(
    execFileSync("git", ["-C", projectRoot, "ls-files", "-z"], { encoding: "utf8", maxBuffer: 512 * 1024 * 1024 })
      .split("\0")
      .filter(Boolean),
  );
}

async function loadSymbols(
  projectAlias: string,
): Promise<{ index: SymbolMentionIndex; graphDb: string; readVia: string }> {
  const paths = await resolveResidualSourcePaths({ project: projectAlias });
  const sources = await openResidualSources({ ...paths, verdictDb: null });
  try {
    const rows = await sources.graph.queryAll<{
      symbol_id: string;
      short_name: string;
      rel_path: string;
      start_line: number;
      end_line: number;
    }>(
      `SELECT symbol_id, short_name, rel_path, start_line, end_line FROM cg_symbols ORDER BY rel_path, start_line`,
      [],
    );
    const index = new SymbolMentionIndex(
      rows.map(
        (r): CodegraphSymbolRow => ({
          symbolId: r.symbol_id,
          shortName: r.short_name,
          relPath: r.rel_path,
          startLine: Number(r.start_line),
          endLine: Number(r.end_line),
        }),
      ),
    );
    return { index, graphDb: paths.graphDb, readVia: sources.readVia };
  } finally {
    await sources.close();
  }
}

/** A link edge's resolution on the same scale as a symbol edge's. */
const LINK_RESOLUTION: Record<LinkTargetMatch, SymbolEdgeResolution> = {
  exact: "exact",
  "unique-suffix": "unique-name",
  "ambiguous-suffix": "ambiguous",
};

const lineOf = (text: string, offset: number): number => text.slice(0, offset).split("\n").length - 1;

function edgesOfSection(
  section: DocSection,
  files: RepoFileSet,
  symbols: SymbolMentionIndex,
  funnel: DocEdgeFunnel,
): DocEdge[] {
  const heading = section.headingPath.join(" > ");
  const base = { sourcePointId: section.pointId, sourcePath: section.relativePath, sourceHeading: heading };
  const edges = new Map<string, DocEdge>();
  const add = (edge: DocEdge): void => {
    const key = `${edge.kind}\u0000${edge.target}\u0000${edge.mention}`;
    const held = edges.get(key);
    if (held === undefined) edges.set(key, edge);
    else held.occurrences = Number(held.occurrences) + 1;
  };
  for (const link of extractLinkMentions(section.text)) {
    const verdict = resolveLinkTarget(section.relativePath, link, files);
    bumpFunnel(funnel, `link:${link.form}`, verdict.status === "resolved" ? verdict.match : verdict.status);
    if (verdict.status !== "resolved") continue;
    // The section's own file is a self-reference, not an edge.
    if (verdict.path === section.relativePath) continue;
    add({
      kind: "link",
      ...base,
      mention: link.raw,
      targetKind: verdict.targetKind,
      target: verdict.anchor === null ? verdict.path : `${verdict.path}#${verdict.anchor}`,
      candidates: verdict.candidates,
      resolution: LINK_RESOLUTION[verdict.match],
      form: link.form,
      targetPath: verdict.path,
      targetLine: 1,
      mentionLine: lineOf(section.text, link.offset),
      occurrences: 1,
    });
  }
  for (const mention of extractSymbolMentions(section.text)) {
    const verdict = symbols.resolve(mention.mention, mention.shape, section.relativePath);
    bumpFunnel(funnel, `symbol:${mention.context}`, verdict?.resolution ?? "unresolved");
    bumpFunnel(funnel, `symbol-shape:${mention.shape}`, verdict?.resolution ?? "unresolved");
    if (verdict === null) continue;
    add({
      kind: "symbol",
      ...base,
      mention: mention.raw,
      targetKind: "symbol",
      target: verdict.target,
      candidates: verdict.candidates,
      resolution: verdict.resolution,
      shape: mention.shape,
      context: mention.context,
      matchedPart: verdict.matchedPart,
      targetPath: verdict.targetPath,
      targetLine: verdict.targetLine,
      candidateSample: verdict.candidateSample,
      mentionLine: lineOf(section.text, mention.offset),
      occurrences: 1,
    });
  }
  return [...edges.values()];
}

async function extract(): Promise<void> {
  const project = argValue("--project");
  const out = argValue("--out");
  if (project === undefined || out === undefined) {
    throw new Error(
      "usage: kv08a-doc-edges.ts extract --project <alias> --out <edges.jsonl> [--path-pattern <glob>] [--from-disk]",
    );
  }
  const fromDisk = hasFlag("--from-disk");
  const opts = { pathPattern: argValue("--path-pattern") };
  const { projectRoot } = lookupDocProject(project);
  const sections = fromDisk ? await chunkDocSectionsFromDisk(project, opts) : await readDocSections(project, opts);
  const files = repoFileSet(projectRoot);
  const { index: symbols, graphDb, readVia } = await loadSymbols(project);
  process.stderr.write(`${project}: ${sections.length} doc sections, ${symbols.size} codegraph symbols (${readVia})\n`);

  const funnel: DocEdgeFunnel = {};
  const edges: DocEdge[] = [];
  const withEdges: DocSection[] = [];
  for (const section of sections) {
    const found = edgesOfSection(section, files, symbols, funnel);
    if (found.length > 0) withEdges.push(section);
    edges.push(...found);
  }
  writeFileSync(out, edges.map((e) => JSON.stringify(e)).join("\n") + (edges.length > 0 ? "\n" : ""));
  writeFileSync(`${out}.sections.jsonl`, `${withEdges.map((s) => JSON.stringify(s)).join("\n")}\n`);
  const byStratum: Record<string, number> = {};
  for (const edge of edges) byStratum[docEdgeStratum(edge)] = (byStratum[docEdgeStratum(edge)] ?? 0) + 1;
  const report = {
    project,
    projectRoot,
    sectionSource: fromDisk ? "disk (production MarkdownChunker)" : "index",
    graphDb,
    graphReadVia: readVia,
    codegraphSymbols: symbols.size,
    pathPattern: opts.pathPattern ?? null,
    edges: edges.length,
    edgesByStratum: byStratum,
    ...summarizeDocEdgeYield(sections, edges, funnel),
  };
  writeFileSync(`${out}.yield.json`, `${JSON.stringify(report, null, 2)}\n`);
  const pct = (v: number): string => `${(v * 100).toFixed(1)}%`;
  process.stderr.write(
    `edges ${edges.length} · any-edge files ${pct(report.any.filesPct)} sections ${pct(report.any.sectionsPct)} · ` +
      `code-edge files ${pct(report.code.filesPct)} sections ${pct(report.code.sectionsPct)}\n`,
  );
}

// ---------------------------------------------------------------------------
// sample
// ---------------------------------------------------------------------------

interface DocEdgeSampleRow extends LabelledDocEdgeRow {
  id: string;
  edge: DocEdge;
  sectionWindow: string;
  targetSnippet: string;
}

function sectionWindow(section: DocSection | undefined, line: number): string {
  if (section === undefined) return "";
  const lines = section.text.split("\n");
  const from = Math.max(0, line - WINDOW_BEFORE);
  return lines
    .slice(from, Math.min(lines.length, line + WINDOW_AFTER + 1))
    .map((text, i) => `${from + i === line ? ">" : " "} ${text}`)
    .join("\n");
}

function targetSnippet(projectRoot: string, edge: DocEdge): string {
  const path = join(projectRoot, typeof edge.targetPath === "string" ? edge.targetPath : "");
  if (edge.targetKind === "dir") {
    return existsSync(path) ? `[directory] ${typeof edge.targetPath === "string" ? edge.targetPath : ""}/` : "";
  }
  if (!existsSync(path) || !statSync(path).isFile()) return "";
  const lines = readFileSync(path, "utf8").split("\n");
  let start = Math.max(0, Number(edge.targetLine ?? 1) - 1);
  const anchor = typeof edge.target === "string" && edge.target.includes("#") ? edge.target.split("#")[1] : undefined;
  if (anchor !== undefined) {
    const slug = (text: string): string =>
      text
        .toLowerCase()
        .replace(/[^\w\s-]/gu, "")
        .trim()
        .replace(/\s+/gu, "-");
    const hit = lines.findIndex((l) => /^#{1,6}\s/u.test(l) && slug(l.replace(/^#+\s*/u, "")) === anchor);
    if (hit !== -1) start = hit;
  }
  return lines
    .slice(start, start + TARGET_LINES)
    .map((text, i) => `${start + i + 1}: ${text}`)
    .join("\n");
}

function sample(): void {
  const input = argValue("--in");
  const out = argValue("--out");
  if (input === undefined || out === undefined) {
    throw new Error("usage: kv08a-doc-edges.ts sample --in <edges.jsonl> --out <sample.jsonl> [--n 120] [--seed 1]");
  }
  const n = Number(argValue("--n") ?? "120");
  const seed = Number(argValue("--seed") ?? "1");
  const report = JSON.parse(readFileSync(`${input}.yield.json`, "utf8")) as { projectRoot: string; project: string };
  const edges = readJsonl<DocEdge>(input);
  const sections = new Map(readJsonl<DocSection>(`${input}.sections.jsonl`).map((s) => [s.pointId, s]));
  const candidates = edges.map((edge, index) => ({ edge, id: String(index), stratum: docEdgeStratum(edge) }));
  const picked = stratifiedSample(candidates, n, seed);
  const pool: DocEdgePool & { project: string; sampled: number } = {
    project: report.project,
    total: edges.length,
    byStratum: {},
    sampled: picked.length,
  };
  for (const candidate of candidates) pool.byStratum[candidate.stratum] = (pool.byStratum[candidate.stratum] ?? 0) + 1;
  writeFileSync(`${out}.pool.json`, `${JSON.stringify(pool, null, 2)}\n`);
  const rows = picked.map(
    (candidate): DocEdgeSampleRow => ({
      id: candidate.id,
      stratum: candidate.stratum,
      kind: candidate.edge.kind,
      resolution: candidate.edge.resolution,
      label: null,
      edge: candidate.edge,
      sectionWindow: sectionWindow(sections.get(candidate.edge.sourcePointId), Number(candidate.edge.mentionLine ?? 0)),
      targetSnippet: targetSnippet(report.projectRoot, candidate.edge),
    }),
  );
  writeFileSync(out, `${rows.map((row) => JSON.stringify(row)).join("\n")}\n`);
  process.stderr.write(
    `pool ${edges.length} edges in ${Object.keys(pool.byStratum).length} strata -> sampled ${rows.length}\n`,
  );
}

// ---------------------------------------------------------------------------
// score
// ---------------------------------------------------------------------------

const percent = (value: number): string => `${(value * 100).toFixed(1)}%`;

const renderCell = (key: string, cell: DocEdgePrecisionCell): string =>
  `  ${key}  ${cell.correct}/${cell.correct + cell.wrong} (${percent(cell.precision)})${
    cell.unsure > 0
      ? ` · unsure ${cell.unsure} → [${percent(cell.unsureInterval[0])}, ${percent(cell.unsureInterval[1])}]`
      : ""
  }`;

function score(): void {
  const input = argValue("--in");
  if (input === undefined) {
    throw new Error("usage: kv08a-doc-edges.ts score --in <labelled.jsonl> [--pool <pool.json>]");
  }
  const rows = readJsonl<LabelledDocEdgeRow>(input);
  const poolPath = argValue("--pool") ?? `${input}.pool.json`;
  const pool = existsSync(poolPath) ? (JSON.parse(readFileSync(poolPath, "utf8")) as DocEdgePool) : undefined;
  const result = scoreLabelledDocEdges(rows, pool);
  const lines = [
    `labelled ${result.labelled}/${rows.length}`,
    renderCell("overall", result.overall),
    result.weighted === null
      ? "stratum-weighted: no pool file"
      : `stratum-weighted ${percent(result.weighted.precision)} (pool coverage ${percent(result.weighted.poolCoverage)}) · ${Object.entries(
          result.weighted.byKind,
        )
          .map(([kind, value]) => `${kind} ${percent(value)}`)
          .join(" · ")}`,
    "by kind:",
    ...Object.entries(result.byKind).map(([k, c]) => renderCell(k, c)),
    "by kind × resolution:",
    ...Object.entries(result.byStratum).map(([k, c]) => renderCell(k, c)),
  ];
  process.stdout.write(`${lines.join("\n")}\n`);
}

// ---------------------------------------------------------------------------
// rescore
// ---------------------------------------------------------------------------

const CODE_FILE =
  /\.(?:[cm]?[jt]sx?|rb|rake|erb|py|go|rs|java|kt|swift|php|cs|c|cc|cpp|h|hpp|scala|exs?|vue|svelte)$/iu;

/** `hasCodeUnder` from `git ls-files`: every ancestor directory of a code file. */
function codeDirContext(projectRoot: string): DocReferenceContext {
  const dirs = new Set<string>();
  const listing = execFileSync("git", ["-C", projectRoot, "ls-files", "-z"], {
    encoding: "utf8",
    maxBuffer: 512 * 1024 * 1024,
  });
  for (const file of listing.split("\0")) {
    if (!CODE_FILE.test(file)) continue;
    for (let dir = posix.dirname(file); dir !== "." && !dirs.has(dir); dir = posix.dirname(dir)) dirs.add(dir);
  }
  return { hasCodeUnder: (dir) => dirs.has(dir) };
}

async function rescore(): Promise<void> {
  const input = argValue("--in");
  const edgesPath = argValue("--edges");
  if (input === undefined || edgesPath === undefined) {
    throw new Error(
      "usage: kv08a-doc-edges.ts rescore --in <labelled.jsonl> --edges <edges.jsonl> [--project-root <dir>] [--out <rescore.json>] [--reresolve <alias>]",
    );
  }
  const yieldReport = JSON.parse(readFileSync(`${edgesPath}.yield.json`, "utf8")) as {
    projectRoot: string;
    byGenre: Record<string, { sections: number }>;
  };
  const context = codeDirContext(argValue("--project-root") ?? yieldReport.projectRoot);
  let labelled = readJsonl<{ edge: DocEdge; label: DocEdgeLabel | null; sectionWindow?: string }>(input);
  let edges = readJsonl<DocEdge>(edgesPath);
  const reresolveProject = argValue("--reresolve");
  const outcomeLines: string[] = [];
  if (reresolveProject !== undefined) {
    const { index } = await loadSymbols(reresolveProject);
    const sectionText = new Map(
      readJsonl<{ pointId: string; text: string }>(`${edgesPath}.sections.jsonl`).map((s) => [s.pointId, s.text]),
    );
    const again = (edge: DocEdge, fallbackText?: string): ReturnType<typeof reresolveSymbolEdge> =>
      reresolveSymbolEdge(edge, sectionText.get(edge.sourcePointId) ?? fallbackText, index);
    const asRecord = (edge: DocEdge, out: ReturnType<typeof reresolveSymbolEdge>): DocEdge =>
      out.edge ?? { ...edge, unresolved: true };
    const poolOutcomes: Record<string, number> = {};
    edges = edges.map((edge) => {
      const out = again(edge);
      poolOutcomes[out.outcome] = (poolOutcomes[out.outcome] ?? 0) + 1;
      return asRecord(edge, out);
    });
    const labelOutcomes: Record<string, number> = {};
    labelled = labelled.flatMap((row) => {
      // The window's lines carry a two-character gutter (`> ` on the mention line).
      const window = row.sectionWindow
        ?.split("\n")
        .map((line) => line.slice(2))
        .join("\n");
      const out = again(row.edge, window);
      labelOutcomes[out.outcome] = (labelOutcomes[out.outcome] ?? 0) + 1;
      // A label judged the OLD target; a retargeted row has no label for its new one.
      return out.outcome === "retargeted" ? [] : [{ ...row, edge: asRecord(row.edge, out) }];
    });
    outcomeLines.push(
      `re-resolved against ${reresolveProject}: pool ${JSON.stringify(poolOutcomes)} · labelled ${JSON.stringify(labelOutcomes)} (retargeted labelled rows excluded)`,
    );
  }
  const result = summarizeDocReferenceRescore({
    labelled,
    edges,
    sections: Object.fromEntries(Object.entries(yieldReport.byGenre).map(([genre, g]) => [genre, g.sections])),
    context,
  });
  const out = argValue("--out");
  if (out !== undefined) writeFileSync(out, `${JSON.stringify(result, null, 2)}\n`);
  const totalSections = Object.values(result.yield.byGenre).reduce((sum, g) => sum + g.sections, 0);
  const genres = Object.entries(result.yield.byGenre)
    .filter(([, g]) => g.before > 0)
    .sort(([, a], [, b]) => b.sections - a.sections)
    .slice(0, Number(argValue("--genres") ?? "12"));
  const lines = [
    ...outcomeLines,
    `doc→code pool ${result.pool.codeBefore} → kept ${result.pool.codeKept} (${percent(result.pool.codeKept / Math.max(1, result.pool.codeBefore))})`,
    renderCell("labelled kept", result.labelled.kept),
    renderCell("labelled dropped", result.labelled.dropped),
    `kept, pool-weighted ${percent(result.weighted.precision)} · unsure → [${percent(result.weighted.unsureInterval[0])}, ${percent(
      result.weighted.unsureInterval[1],
    )}] · coverage ${percent(result.weighted.coverage)}`,
    "kept by stratum:",
    ...Object.entries(result.keptByStratum).map(
      ([k, c]) => `${renderCell(k, c)} · pool ${result.pool.keptByStratum[k] ?? 0}`,
    ),
    "dropped by stratum:",
    ...Object.entries(result.droppedByStratum).map(([k, c]) => renderCell(k, c)),
    "by rule (pool · labelled c/w/u):",
    ...Object.entries(result.byRule)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(
        ([rule, t]) =>
          `  ${t.accepted ? "keep" : "DROP"} ${rule}  pool ${t.pool} · ${t.correct}/${t.wrong}/${t.unsure}`,
      ),
    `yield, sections with ≥1 doc→code edge: ${result.yield.sectionsBefore} → ${result.yield.sectionsAfter} of ${totalSections} (${percent(
      result.yield.sectionsBefore / Math.max(1, totalSections),
    )} → ${percent(result.yield.sectionsAfter / Math.max(1, totalSections))}) · files ${result.yield.filesBefore} → ${result.yield.filesAfter}`,
    "yield by genre (sections: before → after of total):",
    ...genres.map(
      ([genre, g]) =>
        `  ${genre}  ${g.before} → ${g.after} of ${g.sections} (${percent(g.before / g.sections)} → ${percent(g.after / g.sections)})`,
    ),
  ];
  process.stdout.write(`${lines.join("\n")}\n`);
}

async function main(): Promise<void> {
  const command = process.argv[2];
  if (command === "extract") {
    await extract();
    return;
  }
  if (command === "sample") {
    sample();
    return;
  }
  if (command === "score") {
    score();
    return;
  }
  if (command === "rescore") {
    await rescore();
    return;
  }
  throw new Error("usage: kv08a-doc-edges.ts extract|sample|score|rescore (see the file header)");
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split(sep).pop() ?? "")) {
  main()
    .then(() => process.exit(process.exitCode ?? 0))
    .catch((error: unknown) => {
      process.stderr.write(`${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`);
      process.exit(1);
    });
}
