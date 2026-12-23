/**
 * The `docReferences` review section (bd tea-rags-mcp-kv08a T4): the markdown
 * doc sections a change makes stale, read against the index's stored doc
 * references (`cg_doc_*`, built by the `DocReferenceBuilder` completion hook).
 *
 * - `referencing` — doc sections whose stored edge targets a file the change
 *   touches (a link) or a symbol it edits or removes. A symbol is CHANGED when
 *   a tree chunk declaring it overlaps the change's added lines, and REMOVED
 *   when it is indexed in a changed file the tree no longer declares anywhere
 *   in the reviewed files, or indexed in a file the change deleted (the shared
 *   `readReviewChangeEdges` overlay names those). A section citing the
 *   directory of a file the change adds or deletes is listed too, `via:
 *   "directory membership"` (bd tea-rags-mcp-bwilt). A cited type (class,
 *   interface, enum, type alias, module) is judged on its member surface
 *   (`judgeMemberSurfaces`): a member-body edit drops its citers, a header or
 *   member-set change lists them `via: "member surface"` (bd tea-rags-mcp-bwilt.2).
 * - `brokenIntroduced` — mentions broken after the change and not broken in
 *   the index: a changed doc re-extracted from the tree with the SAME
 *   extraction the hook stores (`extractSectionReferences`) against the index
 *   symbols adjusted by the change, and every stored edge whose target the
 *   change removes.
 *
 * - `undocumentedEnv` — env variables the change starts reading that the
 *   working tree documents nowhere (`judgeEnvVariableChanges`, bd
 *   tea-rags-mcp-rgogz).
 *
 * Absence: no doc reference ever built (`docFiles === 0`) leaves every changed
 * file `notJudged` (`docReferencesNotBuilt`) — "no doc references this" is
 * never inferred from an empty table. A changed doc with no splitter wired, or
 * whose text the tree does not yield, is `notJudged` on its own.
 */

import { posix } from "node:path";

import type {
  DocBrokenReferenceRow,
  DocReferenceEdgeRow,
  SymbolDefinition,
} from "../../../../contracts/types/codegraph.js";
import type { DocHistory } from "../../../../contracts/types/doc-history.js";
import type { DocSection } from "../../../../contracts/types/doc-section-splitter.js";
import {
  createDocReferenceResolver,
  docSectionOrdinals,
  everTrackedPaths,
  extractSectionReferences,
  isArchiveDoc,
  type DocReferenceResolver,
  type DocSymbolEntry,
} from "../../../../domains/trajectory/codegraph/doc-references/index.js";
import { fileContentHash } from "../../../../primitives/ids/index.js";
import { compileCollectionScope } from "../../../../primitives/paths/index.js";
import type {
  DocBrokenIntroducedRow,
  DocReferenceChange,
  DocReferencesSectionPayload,
  DocReferencingSectionRow,
  ReviewSectionNotJudgedEntry,
} from "../../../public/dto/review.js";
import { judgeEnvVariableChanges } from "./env-variable-changes.js";
import { citedSymbolIds, judgeMemberSurfaces, type MemberSurfaceVerdicts } from "./member-surface-changes.js";
import type {
  ReviewDocReferenceGraphDb,
  ReviewSectionContext,
  ReviewSectionProvider,
  ReviewTreeChunkRow,
} from "./review-section-provider.js";

/** Rows each list carries; the rest are counted in `truncated`. */
const ROW_CAP = 50;
/** Rows one store read returns — the section counts past it from the page total. */
const READ_LIMIT = 1000;
/** Stored edges of the re-extracted docs, read in one batch; docs past the cap are judged without them. */
const EDGE_READ_LIMIT = 5000;
const DOC_REFERENCES_NOT_BUILT = "docReferencesNotBuilt";
const SPLITTER_UNAVAILABLE = "docSectionSplitterUnavailable";
const DOC_TEXT_UNAVAILABLE = "docTextUnavailable";
const STORED_EDGES_TRUNCATED = "docStoredEdgesTruncated";
const MARKDOWN_FILE = /\.mdx?$/iu;
const PART_SUFFIX = /#part\d+$/u;
const SYMBOL_SEPARATOR = /::|#|\./u;
const SYMBOL_SEPARATORS = /::|#|\./gu;

/** What the change does to indexed symbols. */
interface SymbolChangeSets {
  changed: ReadonlySet<string>;
  removed: ReadonlySet<string>;
  /** Symbols the tree declares in the reviewed files — what a changed doc may mention. */
  declared: readonly DocSymbolEntry[];
}

export const docReferencesSectionProvider: ReviewSectionProvider = {
  id: "docReferences",
  consumesReviewChangeEdges: true,

  isBuilt: (context) => {
    if (context.graphDb === undefined) {
      return { built: false, reason: "codegraph database unavailable for the addressed collection" };
    }
    return docReferenceReader(context.graphDb) === undefined
      ? { built: false, reason: "codegraph reader answers no doc-reference reads" }
      : { built: true };
  },

  run: async (context): Promise<DocReferencesSectionPayload & { notJudged?: ReviewSectionNotJudgedEntry[] }> => {
    const { scope } = context;
    const graphDb = context.graphDb === undefined ? undefined : docReferenceReader(context.graphDb);
    const summary = graphDb === undefined ? undefined : await graphDb.docReferenceSummary();
    if (graphDb === undefined || summary === undefined || summary.docFiles === 0) {
      return {
        ...emptyPayload(),
        ...(scope.files.length > 0
          ? { notJudged: scope.files.map((relPath) => ({ relPath, reason: DOC_REFERENCES_NOT_BUILT })) }
          : {}),
      };
    }
    const deleted = await readDeletedFiles(context);
    const liveFiles = scope.files.filter((relPath) => !deleted.has(relPath));
    const definitions = await graphDb.listAllSymbols();
    const treeRows = await readTreeRows(context, liveFiles);
    const symbolChanges = classifySymbols(context, definitions, treeRows, liveFiles, deleted);
    const surfaces = await judgeMemberSurfaces(context, definitions, liveFiles, symbolChanges.removed);

    const referencing = await readReferencing(
      graphDb,
      scope.touchedFiles,
      liveFiles,
      deleted,
      symbolChanges,
      surfaces,
      scope.renamedFrom,
    );
    await placeStoredOrdinals(context, graphDb, referencing.rows);
    const env = await judgeEnvVariableChanges(context, context.graphDb ?? {}, liveFiles, deleted);
    const notJudged: ReviewSectionNotJudgedEntry[] = [...env.notJudged];
    const reextracted = await reextractChangedDocs(
      context,
      graphDb,
      liveFiles,
      deleted,
      definitions,
      symbolChanges,
      env.envVerdict,
      notJudged,
    );
    // Archive docs are dated records, not guidance (spec decision 1): counted, never listed.
    // A doc the project's docDrift.ignore routes is neither listed nor counted.
    const ignoredScopes = (context.docDriftIgnoredScopes ?? []).map(compileCollectionScope);
    const isIgnored = (docRelPath: string): boolean => ignoredScopes.some((routes) => routes(docRelPath));
    const archived = new Set<string>();
    const live = <Row extends { docRelPath: string; startLine: number }>(rows: readonly Row[]): Row[] =>
      rows.filter((row) => {
        if (isIgnored(row.docRelPath)) return false;
        if (!isArchiveDoc(row.docRelPath)) return true;
        archived.add(`${row.docRelPath}\u0000${row.startLine}`);
        return false;
      });
    const liveReferencing = live(referencing.rows);
    const referencingTotal = referencing.total - (referencing.rows.length - liveReferencing.length);
    const removedBroken: DocBrokenIntroducedRow[] = liveReferencing
      .filter((row) => row.change === "removed")
      .map((row) => ({
        docRelPath: row.docRelPath,
        headingPath: row.headingPath,
        startLine: row.startLine,
        endLine: row.endLine,
        ...(row.ordinal === undefined ? {} : { ordinal: row.ordinal }),
        kind: row.kind,
        mention: row.mention,
        cause: "targetRemoved",
        target: row.target,
      }));
    // A removed target the re-extraction also sees broken is reported once, as targetRemoved.
    const removedKeys = new Set(removedBroken.map(docBrokenKey));
    const broken = live([...reextracted.broken.filter((row) => !removedKeys.has(docBrokenKey(row))), ...removedBroken]);
    const keptReferencing = liveReferencing.slice(0, ROW_CAP).map(({ kind: _kind, ...row }) => row);
    const keptBroken = broken.slice(0, ROW_CAP);
    const undocumentedEnv = env.undocumented.slice(0, ROW_CAP);
    const truncated =
      referencingTotal -
      keptReferencing.length +
      (broken.length - keptBroken.length) +
      (env.undocumented.length - undocumentedEnv.length);
    return {
      referencing: keptReferencing,
      brokenIntroduced: keptBroken,
      undocumentedEnv,
      counts: {
        referencing: referencingTotal,
        brokenIntroduced: broken.length,
        undocumentedEnv: env.undocumented.length,
        changedSymbols: symbolChanges.changed.size,
        removedSymbols: symbolChanges.removed.size,
        reextractedDocs: reextracted.docs,
        archived: archived.size,
      },
      ...(truncated > 0 ? { truncated } : {}),
      ...(notJudged.length > 0 ? { notJudged } : {}),
    };
  },
};

const DOC_REFERENCE_READS = [
  "docReferencesToSymbols",
  "docReferencesToFiles",
  "docBrokenReferences",
  "docReferenceEdgesOf",
  "docReferenceSummary",
  "storedDocReferenceFiles",
  "listAllSymbols",
  "listFileContentHashes",
] as const satisfies readonly (keyof ReviewDocReferenceGraphDb)[];

/** The reader as the section needs it, or `undefined` when it lacks any doc-reference read. */
function docReferenceReader(graphDb: Partial<ReviewDocReferenceGraphDb>): ReviewDocReferenceGraphDb | undefined {
  const complete = (reader: Partial<ReviewDocReferenceGraphDb>): reader is ReviewDocReferenceGraphDb =>
    DOC_REFERENCE_READS.every((read) => typeof reader[read] === "function");
  return complete(graphDb) ? graphDb : undefined;
}

function emptyPayload(): DocReferencesSectionPayload {
  return {
    referencing: [],
    brokenIntroduced: [],
    undocumentedEnv: [],
    counts: {
      referencing: 0,
      brokenIntroduced: 0,
      undocumentedEnv: 0,
      changedSymbols: 0,
      removedSymbols: 0,
      reextractedDocs: 0,
      archived: 0,
    },
  };
}

/** The files the change deleted, from the shared change-edge read; none when it is not wired. */
async function readDeletedFiles(context: ReviewSectionContext): Promise<ReadonlySet<string>> {
  if (context.readReviewChangeEdges === undefined) return new Set();
  const { overlay } = await context.readReviewChangeEdges();
  return overlay.deleted;
}

async function readTreeRows(
  context: ReviewSectionContext,
  liveFiles: readonly string[],
): Promise<ReadonlyMap<string, readonly ReviewTreeChunkRow[]> | undefined> {
  const codeFiles = liveFiles.filter((relPath) => !MARKDOWN_FILE.test(relPath));
  if (context.readTreeChunks === undefined || codeFiles.length === 0) return undefined;
  return context.readTreeChunks(codeFiles);
}

const baseSymbolId = (symbolId: string): string => symbolId.replace(PART_SUFFIX, "");

function overlapsAddedLines(row: ReviewTreeChunkRow, ranges: readonly { start: number; end: number }[]): boolean {
  const { startLine, endLine } = row;
  if (startLine === undefined || endLine === undefined) return false;
  return ranges.some((range) => range.start <= endLine && range.end >= startLine);
}

/** The ids enclosing a symbol id, outermost first: `A#b.c` → `A`, `A#b`. */
function enclosingSymbolIds(symbolId: string): string[] {
  const enclosing: string[] = [];
  for (const match of symbolId.matchAll(SYMBOL_SEPARATORS)) {
    if (match.index > 0) enclosing.push(symbolId.slice(0, match.index));
  }
  return enclosing;
}

/** One declared chunk id's line span in the tree: its `#partN` rows merged. */
interface DeclaredChunkSpan {
  relPath: string;
  startLine: number;
  endLine: number;
}

function namesIdentifier(text: string, shortName: string): boolean {
  const escaped = shortName.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  return new RegExp(`(?<![\\w$])${escaped}(?![\\w$])`, "u").test(text);
}

/**
 * Whether the tree still holds an indexed definition no chunk row names
 * itself (bd tea-rags-mcp-mn0tv). Chunk rows are the tree's resolution: a
 * class too large for one chunk is split into member chunks, so it is present
 * when any declared id descends from it; a function nested in a method lives
 * inside that method's chunk, so it is present when the nearest declared
 * enclosing chunk's tree text still names it. No tree text → not present.
 */
function heldWithoutOwnChunk(
  context: ReviewSectionContext,
  definition: SymbolDefinition,
  enclosingDeclared: ReadonlySet<string>,
  spans: ReadonlyMap<string, DeclaredChunkSpan>,
): boolean {
  if (enclosingDeclared.has(definition.symbolId)) return true;
  const owner = enclosingSymbolIds(definition.symbolId)
    .reverse()
    .map((symbolId) => spans.get(symbolId))
    .find((span) => span !== undefined);
  if (owner === undefined) return false;
  const text = context.readTreeFileText?.(owner.relPath);
  if (text === undefined) return false;
  const body = text
    .split("\n")
    .slice(owner.startLine - 1, owner.endLine)
    .join("\n");
  return namesIdentifier(body, definition.shortName);
}

function declaredChunkSpans(
  treeRows: ReadonlyMap<string, readonly ReviewTreeChunkRow[]> | undefined,
): Map<string, DeclaredChunkSpan> {
  const spans = new Map<string, DeclaredChunkSpan>();
  for (const [relPath, rows] of treeRows ?? []) {
    for (const { symbolId: rowSymbolId, startLine, endLine } of rows) {
      if (rowSymbolId === undefined || startLine === undefined || endLine === undefined) continue;
      const symbolId = baseSymbolId(rowSymbolId);
      const span = spans.get(symbolId);
      if (span === undefined) spans.set(symbolId, { relPath, startLine, endLine });
      else if (span.relPath === relPath) {
        span.startLine = Math.min(span.startLine, startLine);
        span.endLine = Math.max(span.endLine, endLine);
      }
    }
  }
  return spans;
}

/**
 * Changed = an indexed symbol a tree chunk overlapping the added lines
 * declares; removed = an indexed symbol of a deleted file, or of a changed
 * file whose tree rows were read, that no reviewed file declares any more (a
 * symbol moved to another reviewed file is not removed) and the tree does not
 * hold without a chunk of its own (`heldWithoutOwnChunk`).
 */
function classifySymbols(
  context: ReviewSectionContext,
  definitions: readonly SymbolDefinition[],
  treeRows: ReadonlyMap<string, readonly ReviewTreeChunkRow[]> | undefined,
  liveFiles: readonly string[],
  deleted: ReadonlySet<string>,
): SymbolChangeSets {
  const indexed = new Set(definitions.map((definition) => definition.symbolId));
  const declaredIds = new Set<string>();
  const touched = new Set<string>();
  const docSymbolEntries: DocSymbolEntry[] = [];
  for (const [relPath, rows] of treeRows ?? []) {
    const ranges = context.scope.addedRanges.get(relPath) ?? [];
    for (const row of rows) {
      if (row.symbolId === undefined) continue;
      const symbolId = baseSymbolId(row.symbolId);
      if (!declaredIds.has(symbolId)) {
        declaredIds.add(symbolId);
        docSymbolEntries.push({
          symbolId,
          shortName: symbolId.split(SYMBOL_SEPARATOR).at(-1) ?? symbolId,
          relPath,
          startLine: row.startLine,
          endLine: row.endLine,
        });
      }
      if (overlapsAddedLines(row, ranges)) touched.add(symbolId);
    }
  }
  const judgedFiles = new Set(liveFiles.filter((relPath) => treeRows?.has(relPath) === true));
  const enclosingDeclared = new Set([...declaredIds].flatMap(enclosingSymbolIds));
  const spans = declaredChunkSpans(treeRows);
  const removed = new Set<string>();
  for (const definition of definitions) {
    if (declaredIds.has(definition.symbolId)) continue;
    if (deleted.has(definition.relPath)) removed.add(definition.symbolId);
    else if (
      judgedFiles.has(definition.relPath) &&
      !heldWithoutOwnChunk(context, definition, enclosingDeclared, spans)
    ) {
      removed.add(definition.symbolId);
    }
  }
  const changed = new Set([...touched].filter((symbolId) => indexed.has(symbolId) && !removed.has(symbolId)));
  return { changed, removed, declared: docSymbolEntries };
}

/** A referencing row, still carrying its kind for the broken-introduced projection. */
type ReferencingRead = DocReferencingSectionRow & { kind: DocReferenceEdgeRow["kind"] };

/** `removed` first, then the store's order; one row per section, target and mention. */
async function readReferencing(
  graphDb: ReviewDocReferenceGraphDb,
  touchedFiles: ReadonlySet<string>,
  liveFiles: readonly string[],
  deleted: ReadonlySet<string>,
  symbols: SymbolChangeSets,
  surfaces: MemberSurfaceVerdicts,
  renamedFrom: ReadonlyMap<string, string> | undefined,
): Promise<{ rows: ReferencingRead[]; total: number }> {
  const symbolIds = citedSymbolIds(symbols.changed, symbols.removed, surfaces);
  const targetFiles = [...liveFiles, ...deleted];
  const symbolPage =
    symbolIds.length === 0 ? { rows: [], total: 0 } : await graphDb.docReferencesToSymbols(symbolIds, READ_LIMIT);
  const filePage =
    targetFiles.length === 0 ? { rows: [], total: 0 } : await graphDb.docReferencesToFiles(targetFiles, READ_LIMIT);
  const directories = await membershipChangedDirectories(graphDb, liveFiles, deleted, renamedFrom);
  const directoryPage =
    directories.size === 0 ? { rows: [], total: 0 } : await graphDb.docReferencesToFiles([...directories], READ_LIMIT);
  const toRow = (row: DocReferenceEdgeRow, change: DocReferenceChange): ReferencingRead => ({
    docRelPath: row.docRelPath,
    headingPath: [...row.headingPath],
    startLine: row.sectionStart,
    endLine: row.sectionEnd,
    mention: row.mention,
    target: row.targetSymbolId ?? row.targetRelPath,
    change,
    kind: row.kind,
    ...(touchedFiles.has(row.docRelPath) ? { docInDiff: true as const } : {}),
  });
  const rows = new Map<string, ReferencingRead>();
  const add = (row: ReferencingRead): void => {
    if (deleted.has(row.docRelPath)) return;
    const key = `${row.docRelPath}\u0000${row.startLine}\u0000${row.target}\u0000${row.mention}`;
    if (!rows.has(key)) rows.set(key, row);
  };
  for (const row of symbolPage.rows) {
    if (row.targetSymbolId === null) continue;
    if (symbols.removed.has(row.targetSymbolId)) add(toRow(row, "removed"));
    else if (!surfaces.surfaceChanged.has(row.targetSymbolId)) add(toRow(row, "changed"));
    else add({ ...toRow(row, "changed"), via: "member surface" });
  }
  // A file page also answers the symbol edges INTO the file; only its links are file-level references.
  for (const row of filePage.rows) {
    if (row.targetSymbolId !== null) continue;
    add(toRow(row, deleted.has(row.targetRelPath) ? "removed" : "changed"));
  }
  for (const row of directoryPage.rows) {
    if (row.targetSymbolId !== null || !directories.has(row.targetRelPath)) continue;
    add({ ...toRow(row, "changed"), via: "directory membership" });
  }
  const ordered = [...rows.values()].sort((a, b) => rank(a.change) - rank(b.change));
  const unread =
    symbolPage.total -
    symbolPage.rows.length +
    (filePage.total - filePage.rows.length) +
    (directoryPage.total - directoryPage.rows.length);
  return { rows: ordered, total: ordered.length + Math.max(0, unread) };
}

/**
 * Each row's stored section ordinal (bd tea-rags-mcp-lg9o5), set in place.
 * Stored edges carry a section's lines, not its ordinal, and the ordinal
 * counts every same-heading section — one citing nothing included — so it is
 * re-derived the way the stamping assigned it: the doc split again and counted
 * by {@link docSectionOrdinals}. Only from the very text the index stored (the
 * tree text's content hash equals the stored doc hash); another text's
 * ordinals may name another section, so its rows carry none.
 */
async function placeStoredOrdinals(
  context: ReviewSectionContext,
  graphDb: ReviewDocReferenceGraphDb,
  rows: ReferencingRead[],
): Promise<void> {
  const splitter = context.docSectionSplitter;
  if (rows.length === 0 || splitter === undefined || context.readTreeFileText === undefined) return;
  const storedHashes = new Map((await graphDb.storedDocReferenceFiles()).map((row) => [row.relPath, row.contentHash]));
  const sectionKey = (headingPath: readonly string[], startLine: number): string =>
    `${JSON.stringify(headingPath)}\u0000${startLine}`;
  for (const docRelPath of new Set(rows.map((row) => row.docRelPath))) {
    const text = context.readTreeFileText(docRelPath);
    if (text === undefined || fileContentHash(text) !== storedHashes.get(docRelPath)) continue;
    const sections = await splitter.split(docRelPath, text);
    const ordinals = docSectionOrdinals(sections);
    const byKey = new Map(
      sections.map((section, at) => [sectionKey(section.headingPath, section.startLine), ordinals[at]]),
    );
    for (const row of rows) {
      if (row.docRelPath !== docRelPath) continue;
      const ordinal = byKey.get(sectionKey(row.headingPath, row.startLine));
      if (ordinal !== undefined) row.ordinal = ordinal;
    }
  }
}

/**
 * The directories whose membership the change moves (bd tea-rags-mcp-bwilt):
 * the parent of every file it adds (live, but not in the index) or deletes,
 * and both parents of every file it renames or moves (`renamedFrom`: new path
 * -> old path) — the index may already hold the new path. A modified file
 * leaves its directory's membership as it was; a root-level file has no
 * directory a doc can cite.
 */
async function membershipChangedDirectories(
  graphDb: ReviewDocReferenceGraphDb,
  liveFiles: readonly string[],
  deleted: ReadonlySet<string>,
  renamedFrom: ReadonlyMap<string, string> | undefined,
): Promise<ReadonlySet<string>> {
  const indexed =
    liveFiles.length === 0
      ? new Set<string>()
      : new Set(
          (await Promise.all([graphDb.listFileContentHashes(), graphDb.storedDocReferenceFiles()])).flatMap((rows) =>
            rows.map((row) => row.relPath),
          ),
        );
  const directories = new Set<string>();
  const moved = [...(renamedFrom ?? new Map<string, string>())].flat();
  for (const relPath of [...liveFiles.filter((file) => !indexed.has(file)), ...deleted, ...moved]) {
    const dir = posix.dirname(relPath);
    if (dir !== ".") directories.add(dir);
  }
  return directories;
}

const rank = (change: DocReferenceChange): number => (change === "removed" ? 0 : 1);

/**
 * Every changed doc, re-extracted from the tree against the index symbols the
 * change keeps plus the ones it declares; a broken mention the index already
 * holds for that doc is not introduced, and neither is one the index RESOLVED
 * for that doc (a stored edge) to a target the change keeps — the index
 * resolves against every indexed file, the tree resolver only against code
 * files, so a test or non-code path the doc already named re-extracts broken
 * without the edit touching it (kv08a T8).
 */
async function reextractChangedDocs(
  context: ReviewSectionContext,
  graphDb: ReviewDocReferenceGraphDb,
  liveFiles: readonly string[],
  deleted: ReadonlySet<string>,
  definitions: readonly SymbolDefinition[],
  symbols: SymbolChangeSets,
  envVerdict: DocReferenceResolver["envVerdict"],
  notJudged: ReviewSectionNotJudgedEntry[],
): Promise<{ broken: DocBrokenIntroducedRow[]; docs: number }> {
  const docs = liveFiles.filter((relPath) => MARKDOWN_FILE.test(relPath));
  if (docs.length === 0) return { broken: [], docs: 0 };
  const splitter = context.docSectionSplitter;
  if (splitter === undefined) {
    for (const relPath of docs) notJudged.push({ relPath, reason: SPLITTER_UNAVAILABLE });
    return { broken: [], docs: 0 };
  }
  // bd tea-rags-mcp-ze483: a dead inline path asks history; until it is read the answer is "tracked" (broken).
  let historyAsked = false;
  let everTracked = (_relPath: string): boolean => {
    historyAsked = true;
    return true;
  };
  const resolver = await treeResolver(
    graphDb,
    liveFiles,
    deleted,
    definitions,
    symbols,
    context.treePathExists,
    context.readTreeFileText,
    context.admitsDocLinkTarget,
    context.openTreeHistory ? (relPath) => everTracked(relPath) : undefined,
    envVerdict,
  );
  const texts = new Map<string, string>();
  for (const relPath of docs) {
    const text = context.readTreeFileText?.(relPath);
    if (text === undefined) notJudged.push({ relPath, reason: DOC_TEXT_UNAVAILABLE });
    else texts.set(relPath, text);
  }
  const sectionsByDoc = new Map<string, DocSection[]>();
  for (const [relPath, text] of texts) sectionsByDoc.set(relPath, await splitter.split(relPath, text));
  if (context.openTreeHistory) {
    for (const section of [...sectionsByDoc.values()].flat()) extractSectionReferences(section, resolver);
    if (historyAsked) everTracked = (await treeEverTracked(context.openTreeHistory)) ?? (() => true);
  }
  const resolved = await readResolvedMentions(graphDb, [...texts.keys()], deleted, symbols, notJudged);
  const broken: DocBrokenIntroducedRow[] = [];
  for (const [relPath, sections] of sectionsByDoc) {
    const stored = await graphDb.docBrokenReferences({ docRelPaths: [relPath], limit: READ_LIMIT });
    const known = new Set([...stored.rows.map(brokenKey), ...(resolved.get(relPath) ?? [])]);
    const ordinals = docSectionOrdinals(sections);
    for (const [at, section] of sections.entries()) {
      for (const row of extractSectionReferences(section, resolver).broken) {
        if (known.has(brokenKey(row))) continue;
        broken.push({
          docRelPath: row.docRelPath,
          headingPath: row.headingPath,
          startLine: row.sectionStart,
          endLine: row.sectionEnd,
          ...(ordinals[at] === undefined ? {} : { ordinal: ordinals[at] }),
          kind: row.kind,
          mention: row.mention,
          cause: "docEdited",
        });
      }
    }
  }
  return { broken, docs: texts.size };
}

const brokenKey = (row: Pick<DocBrokenReferenceRow, "kind" | "mention">): string => `${row.kind}\u0000${row.mention}`;

const docBrokenKey = (row: Pick<DocBrokenIntroducedRow, "docRelPath" | "kind" | "mention">): string =>
  `${row.docRelPath}\u0000${brokenKey(row)}`;

/**
 * Per doc, the (kind, mention) keys of its stored edges whose target the
 * change keeps — one batched read. An edge to a removed symbol or deleted file
 * stays a broken candidate. Past the cap, the docs at or after the last row
 * read (the store orders by doc path) are `notJudged` for the unread edges and
 * judged without them.
 */
async function readResolvedMentions(
  graphDb: ReviewDocReferenceGraphDb,
  docRelPaths: readonly string[],
  deleted: ReadonlySet<string>,
  symbols: SymbolChangeSets,
  notJudged: ReviewSectionNotJudgedEntry[],
): Promise<ReadonlyMap<string, ReadonlySet<string>>> {
  const resolved = new Map<string, Set<string>>();
  if (docRelPaths.length === 0) return resolved;
  const page = await graphDb.docReferenceEdgesOf({ docRelPaths, limit: EDGE_READ_LIMIT });
  for (const row of page.rows) {
    // An env name is judged by the tree's reads, never by the one file its edge names.
    if (row.kind === "env") continue;
    const removed =
      deleted.has(row.targetRelPath) || (row.targetSymbolId !== null && symbols.removed.has(row.targetSymbolId));
    if (removed) continue;
    const keys = resolved.get(row.docRelPath) ?? new Set<string>();
    keys.add(brokenKey(row));
    resolved.set(row.docRelPath, keys);
  }
  const last = page.rows.at(-1)?.docRelPath;
  if (page.total > page.rows.length && last !== undefined) {
    for (const relPath of docRelPaths) {
      if (relPath >= last) notJudged.push({ relPath, reason: STORED_EDGES_TRUNCATED });
    }
  }
  return resolved;
}

/** The resolver a changed doc reads against: the index as the change leaves it. */
async function treeResolver(
  graphDb: ReviewDocReferenceGraphDb,
  liveFiles: readonly string[],
  deleted: ReadonlySet<string>,
  definitions: readonly SymbolDefinition[],
  symbols: SymbolChangeSets,
  pathExists: ((relPath: string) => boolean) | undefined,
  // bd tea-rags-mcp-n2qwk: the hook reads an owner's body to accept `Owner.member`; without it here,
  // every such mention in an edited doc would read as newly broken against the stored rows.
  readFile: ((relPath: string) => string | undefined) | undefined,
  // bd tea-rags-mcp-qlyqw: the files the index links to — `docLinkTargetAdmission`.
  admitsLinkTarget: ((relPath: string) => boolean) | undefined,
  // bd tea-rags-mcp-ze483: the ever-tracked answer the hook judges a dead inline path by.
  everTracked: ((relPath: string) => boolean) | undefined,
  envVerdict: DocReferenceResolver["envVerdict"],
): Promise<DocReferenceResolver> {
  const [contentHashes, docFiles] = await Promise.all([
    graphDb.listFileContentHashes(),
    graphDb.storedDocReferenceFiles(),
  ]);
  const declaredIds = new Set(symbols.declared.map((entry) => entry.symbolId));
  const kept = definitions.filter(
    (definition) =>
      !symbols.removed.has(definition.symbolId) &&
      !declaredIds.has(definition.symbolId) &&
      !deleted.has(definition.relPath),
  );
  const filePaths = [
    ...contentHashes.map((row) => row.relPath),
    ...docFiles.map((row) => row.relPath),
    ...liveFiles,
  ].filter((relPath) => !deleted.has(relPath) && (admitsLinkTarget?.(relPath) ?? true));
  return createDocReferenceResolver({
    symbols: [...kept, ...symbols.declared],
    filePaths,
    ...(pathExists ? { pathExists } : {}),
    ...(readFile ? { readFile } : {}),
    ...(everTracked ? { everTracked } : {}),
    ...(envVerdict ? { envVerdict } : {}),
  });
}

/** The tree's ever-tracked predicate from one history pass; unreadable history → `undefined` (every dead inline path broken). */
async function treeEverTracked(
  openTreeHistory: () => Promise<DocHistory | undefined>,
): Promise<((relPath: string) => boolean) | undefined> {
  try {
    const history = await openTreeHistory();
    return history ? everTrackedPaths(await history.lastCommitByPath()) : undefined;
  } catch {
    return undefined;
  }
}
