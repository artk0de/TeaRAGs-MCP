/** What `tea-rags boundaries check` found, and the exit code it means. */

import {
  BOUNDARY_DRAFT_FILE,
  renderRecomputeCommand,
  WORKING_TREE_GRAPH_BUILDING_REASON,
  type BoundaryLinterCheck,
} from "../../core/api/index.js";
import { TeaRagsError, type App } from "../../core/api/public/index.js";

type ArchitectureReport = Awaited<ReturnType<App["getArchitectureReport"]>>;
type JudgedBoundaries = Extract<NonNullable<ArchitectureReport["summary"]["declaredBoundaries"]>, { built: true }>;

export type DeclaredBoundaryViolation = Extract<
  NonNullable<ArchitectureReport["violations"]["declaredBoundaries"]>[number],
  { detector: "declaredBoundaries" }
>;

/** Why a part of the check could not run, and what to do about it. */
export interface BoundaryCheckFailure {
  reason: string;
  remedy?: string;
}

export type BoundaryCodeCheck =
  | { state: "skipped" }
  | ({ state: "failed" } & BoundaryCheckFailure)
  | {
      state: "judged";
      judgedEdgeCount: number;
      /** All of them, each with all its edges. */
      violations: Omit<DeclaredBoundaryViolation, "detector">[];
      exceptedEdgeCount: number;
      staleExceptions: JudgedBoundaries["staleExceptions"];
      unassigned: JudgedBoundaries["unassigned"];
      languages: { judged: string[]; notJudged: string[] };
      /** Why part of what was asked was not checked; non-empty makes the check fail. */
      incomplete: BoundaryCheckFailure[];
      /** Changed files of the tree that could not be parsed. */
      unparsed: string[];
      /** Set when the judged graph of the tree lacks something no judgement uses. */
      treeNotice?: string;
    };

export interface BoundaryCheck {
  root: string;
  /** Set when `.tea-rags/boundaries.draft.yml` was asked about instead of the declaration. */
  draft?: true;
  /** Set with `draft`: `linters` is empty because none was looked at. */
  lintersChecked?: false;
  /** False when the file to judge by does not exist; nothing was checked then. */
  declared: boolean;
  /** The check as a whole could not run: the declaration is invalid. */
  failure?: BoundaryCheckFailure;
  linters: readonly BoundaryLinterCheck[];
  code: BoundaryCodeCheck;
}

/** What is judged: the project at `root`, by its declaration or by its draft. */
export type BoundaryCheckTarget = Pick<BoundaryCheck, "root" | "draft">;

interface LayerFileMissingFromGraph {
  relPath: string;
  /** The declared sub-collection holding it. */
  collection?: string;
  /** Why the last index run could not read or parse it. */
  failure?: string;
}

/** Reads the index of the project at one root. */
export interface BoundaryCodeReader {
  getArchitectureReport: App["getArchitectureReport"];
  /** `undefined` without a codegraph. */
  listProductionLanguages: () => Promise<string[] | undefined>;
  /** Why the graph is not whole; `undefined` when its enrichment finished. */
  readUnfinishedEnrichment: () => Promise<string | undefined>;
  /** The languages of the files a layer owns; `undefined` without a codegraph. */
  listLayerOwnedLanguages: () => Promise<string[] | undefined>;
  /** `undefined` when the tree could not be measured. */
  listChangedCodeFiles: () => Promise<readonly string[] | undefined>;
  /** The source files a layer owns that an index run would give the judged graph, and it lacks. */
  listLayerFilesMissingFromGraph: () => Promise<LayerFileMissingFromGraph[]>;
  /** Which of `languages` have a graph an older tea-rags built; `undefined` when none has. */
  findOutdatedGraph: (languages: readonly string[]) => Promise<OutdatedBoundaryGraph | undefined>;
  isInGitRepository: () => boolean;
}

export interface OutdatedBoundaryGraph {
  languages: readonly string[];
  /** What brings the graph up to date. */
  command: string;
}

/** How long `check` waits for the graph of a changed tree, which this process builds. */
export interface TreeGraphWait {
  limitMs: number;
  pollMs: number;
  /** Default: `Date.now`. */
  now?: () => number;
  /** Default: a `setTimeout` delay. */
  sleep?: (ms: number) => Promise<void>;
}

/** A little over the time one tree graph build is given. */
export const BOUNDARY_TREE_GRAPH_WAIT: TreeGraphWait = { limitMs: 130_000, pollMs: 1_000 };

/** How many changed files the text names. */
const CHANGED_FILES_SHOWN = 10;

/** Ends a remedy with the check that needs no index; `--draft` refuses that one. */
const orCheckLintersOnly = ({ draft }: BoundaryCheckTarget): string =>
  draft ? "" : "; to check the linters alone, pass --linters-only";

const asArgument = (path: string): string => (/\s/.test(path) ? `"${path}"` : path);

function indexCommand(root: string, flags = ""): string {
  return `tea-rags index-codebase ${asArgument(root)} ${flags}--wait-enrichments`;
}

/** Addresses the index itself: a linked worktree is judged by the index of another directory. */
export function recomputeGraphCommand(
  { name, path }: { name?: string | null; path: string },
  recompute: Parameters<typeof renderRecomputeCommand>[0],
): string {
  return renderRecomputeCommand(recompute, name ? ` --project ${name}` : ` ${asArgument(path)}`);
}

function rebuildGraphRemedy(target: BoundaryCheckTarget): string {
  return `Run \`${indexCommand(target.root, "--force-enrichments codegraph ")}\`${orCheckLintersOnly(target)}`;
}

export function notIndexed(target: BoundaryCheckTarget): BoundaryCodeCheck {
  return {
    state: "failed",
    reason: "There is no index at this root, so the code was not checked",
    remedy: `Run \`${indexCommand(target.root)}\`${orCheckLintersOnly(target)}`,
  };
}

/** The violations are the architecture report's own, asked for without a cap. */
export async function checkDeclaredCode(
  target: BoundaryCheckTarget,
  reader: BoundaryCodeReader,
  wait: TreeGraphWait = BOUNDARY_TREE_GRAPH_WAIT,
  notice: (text: string) => void = () => undefined,
): Promise<BoundaryCodeCheck> {
  const { root, draft } = target;
  const { report, unjudgedChanges } = await readReportOfTree(root, reader, wait, notice);
  const summary = report.summary.declaredBoundaries;
  const unfinished = summary?.built ? await reader.readUnfinishedEnrichment() : undefined;
  if (unfinished !== undefined) return { state: "failed", reason: unfinished, remedy: rebuildGraphRemedy(target) };
  const languagesInGraph = summary?.built ? await reader.listProductionLanguages() : undefined;
  if (!summary?.built || languagesInGraph === undefined) {
    return {
      state: "failed",
      reason: summary?.built === false ? summary.reason : "The index has no codegraph to judge the code by",
      remedy: `Run \`CODEGRAPH_ENABLED=true ${indexCommand(root)}\`${orCheckLintersOnly(target)}`,
    };
  }
  if (languagesInGraph.length === 0) {
    return { state: "failed", reason: "The code graph has no files", remedy: rebuildGraphRemedy(target) };
  }

  const incomplete: BoundaryCheckFailure[] = [];
  const unparsed = await listUnparsedCode(report, reader);
  // A changed file the tree graph does not cover, or cannot parse, has its own reason below.
  const explained = new Set([...(unjudgedChanges ?? []), ...unparsed]);
  const missing = (await reader.listLayerFilesMissingFromGraph()).filter(({ relPath }) => !explained.has(relPath));
  incomplete.push(...describeMissingFiles(target, missing));
  const owned = (await reader.listLayerOwnedLanguages()) ?? [];
  const outdated = owned.length > 0 ? await reader.findOutdatedGraph(owned) : undefined;
  if (outdated) incomplete.push(describeOutdatedGraph(target, outdated));
  // An outdated graph of every owned language already says why nothing was judged.
  const isExplainedByAge = owned.length > 0 && owned.every((language) => outdated?.languages.includes(language));
  if (summary.judgedEdgeCount === 0 && summary.layerCount > 0 && !isExplainedByAge) {
    // Files the graph lacks are why nothing of theirs is here; the layers' paths are not to blame then.
    if (owned.length > 0) incomplete.push(describeNothingJudged(target, summary, owned));
    else if (missing.length === 0) incomplete.push(describeEmptyLayers(target));
  }
  if (unjudgedChanges === undefined) {
    incomplete.push({
      reason: "The changed files of the working tree could not be listed, so they may not have been judged",
      remedy: "Run the check again",
    });
  } else if (unjudgedChanges.length > 0) {
    incomplete.push(describeUnjudgedChanges(root, report, unjudgedChanges));
  }
  if (unparsed.length > 0) {
    incomplete.push({
      reason: `Changed files could not be parsed, so their imports were not judged: ${nameFiles(unparsed)}`,
      remedy: "Make those files readable and valid, then run the check again",
    });
  }

  const { judged, notJudged } = summary.languages;
  const degraded = report.workingTree?.degraded;
  // With the tree's own graph judged, `degraded` only says it lacks model edges, which are never judged.
  const isTreeUncompared = degraded !== undefined && !report.workingTree?.floors.includes("codegraph");
  if (isTreeUncompared) {
    incomplete.push(
      reader.isInGitRepository()
        ? {
            reason: `The working tree could not be compared with the index, so the list of violations may be incomplete: ${
              degraded.reason
            }`,
            remedy: degraded.remedy,
          }
        : {
            reason:
              "The code check needs a git repository to know whether the index is current; the violations listed are " +
              "those of the last index",
            remedy: draft
              ? "Put the project in a git repository, then run the check again"
              : "Without git, `--linters-only` checks the linters alone",
          },
    );
  }
  return {
    state: "judged",
    judgedEdgeCount: summary.judgedEdgeCount,
    violations: (report.violations.declaredBoundaries ?? []) as DeclaredBoundaryViolation[],
    exceptedEdgeCount: summary.exceptedEdgeCount,
    staleExceptions: summary.staleExceptions,
    unassigned: summary.unassigned,
    languages: {
      judged,
      notJudged: [...new Set([...notJudged, ...languagesInGraph])].filter((name) => !judged.includes(name)).sort(),
    },
    incomplete,
    unparsed: report.workingTree?.unparsed ?? [],
    ...(degraded && !isTreeUncompared ? { treeNotice: `${degraded.reason}. ${degraded.remedy}` } : {}),
  };
}

/** A tree graph that is being built, or waits its turn, will be ready without anything being done. */
function isTreeGraphPending(reason: string | undefined): boolean {
  return reason === WORKING_TREE_GRAPH_BUILDING_REASON || reason?.startsWith("queued:") === true;
}

/** One entry per reason the graph lacks a file: a sub-collection holds it, the last run failed on it, or it is not indexed. */
function describeMissingFiles(
  target: BoundaryCheckTarget,
  missing: readonly LayerFileMissingFromGraph[],
): BoundaryCheckFailure[] {
  const { root } = target;
  const described: BoundaryCheckFailure[] = [];
  const fileCounts = new Map<string, number>();
  const failed: string[] = [];
  const unindexed: string[] = [];
  for (const { relPath, collection, failure } of missing) {
    if (collection !== undefined) fileCounts.set(collection, (fileCounts.get(collection) ?? 0) + 1);
    else if (failure !== undefined) failed.push(`${relPath} (${failure})`);
    else unindexed.push(relPath);
  }
  if (fileCounts.size > 0) described.push(describeCarvedCollections(target, fileCounts));
  if (failed.length > 0) {
    described.push({
      reason: `The last index run failed on ${countSourceFiles(failed)}, so their imports were not judged: ${nameFiles(failed)}`,
      remedy: `Make those files readable and valid, then reindex with \`${indexCommand(root)}\``,
    });
  }
  if (unindexed.length > 0) {
    described.push({
      reason: `The index does not hold ${countSourceFiles(unindexed)}, so their imports were not judged: ${nameFiles(unindexed)}`,
      remedy: `Reindex with \`${indexCommand(root)}\`${orCheckLintersOnly(target)}`,
    });
  }
  return described;
}

function countSourceFiles({ length }: readonly string[]): string {
  return `${length} source file${length === 1 ? "" : "s"} that layers own`;
}

function describeCarvedCollections(
  target: BoundaryCheckTarget,
  fileCounts: ReadonlyMap<string, number>,
): BoundaryCheckFailure {
  const named = [...fileCounts].map(([collection, fileCount]) => `${collection} holds ${fileCount}`).join(", ");
  const subject = fileCounts.size === 1 ? "Sub-collection" : "Sub-collections:";
  return {
    reason: `${subject} ${named} source files that layers own, and only the main collection is judged`,
    remedy: `Take those files out of the sub-collections in .tea-rags/collections.yml and reindex${orCheckLintersOnly(target)}`,
  };
}

/** Layers own files and not one import was judged: what can change that depends on what the graph records of them. */
function describeNothingJudged(
  target: BoundaryCheckTarget,
  { languages, notJudged }: JudgedBoundaries,
  owned: readonly string[],
): BoundaryCheckFailure {
  const { root, draft } = target;
  const reason = `Nothing could be checked: layers own ${owned.join(", ")} files, but not one import was judged`;
  if (!owned.every((language) => languages.notJudged.includes(language))) {
    return {
      reason,
      remedy: `Check that the layers' paths match the files that import one another. ${rebuildGraphRemedy(target)}`,
    };
  }
  if (!owned.some((language) => (notJudged.withoutImportText[language] ?? 0) > 0)) {
    return {
      reason: `${reason}: the graph records no import of them`,
      remedy:
        `If they do import one another, rebuild the graph with \`${indexCommand(root, "--force-enrichments codegraph ")}\`; ` +
        `if that changes nothing, tea-rags cannot judge these files${draft ? "" : ", and only --linters-only applies"}`,
    };
  }
  return {
    reason: `${reason}: their imports carry no import text`,
    remedy:
      `A graph built by an older tea-rags gets it from \`${indexCommand(root, "--force-enrichments codegraph ")}\`; ` +
      `a language whose imports name no file never does${draft ? "" : ", and then only --linters-only applies"}`,
  };
}

function describeOutdatedGraph(
  target: BoundaryCheckTarget,
  { languages, command }: OutdatedBoundaryGraph,
): BoundaryCheckFailure {
  return {
    reason:
      `An older tea-rags built the graph of the ${languages.join(", ")} files, and a file unchanged since may lack ` +
      "imports there, so the list of violations may be incomplete",
    remedy: `Run \`${command}\`${orCheckLintersOnly(target)}`,
  };
}

function describeEmptyLayers({ root, draft }: BoundaryCheckTarget): BoundaryCheckFailure {
  return {
    reason: "No indexed file belongs to any declared layer",
    remedy:
      `Correct the layers' paths in ${draft ? BOUNDARY_DRAFT_FILE : ".tea-rags/boundaries.yml"} ` +
      "(a moved source directory leaves them matching nothing); " +
      `if they are right, reindex with \`${indexCommand(root)}\``,
  };
}

/** The changed code files the tree could not parse; every unparsed one when it is not known which are code. */
async function listUnparsedCode(report: ArchitectureReport, reader: BoundaryCodeReader): Promise<string[]> {
  const unparsed = report.workingTree?.unparsed ?? [];
  if (unparsed.length === 0) return [];
  const changedCode = await reader.listChangedCodeFiles();
  return changedCode === undefined ? unparsed : unparsed.filter((path) => changedCode.includes(path));
}

async function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** The report over the tree's own graph when it gets ready in time, with the changed code it does not cover. */
async function readReportOfTree(
  root: string,
  reader: BoundaryCodeReader,
  { limitMs, pollMs, now = Date.now, sleep = defaultSleep }: TreeGraphWait,
  notice: (text: string) => void,
): Promise<{ report: ArchitectureReport; unjudgedChanges: readonly string[] | undefined }> {
  const readReport = async () =>
    reader.getArchitectureReport({
      path: root,
      detectors: ["declaredBoundaries"],
      limit: Number.MAX_SAFE_INTEGER,
      evidenceLimit: "all",
    });
  const deadline = now() + limitMs;
  let announced = false;
  for (;;) {
    const report = await readReport();
    const tree = report.workingTree;
    const coversTree = !tree || tree.floors.includes("codegraph") || tree.changedFiles + tree.deletedFiles === 0;
    const unjudgedChanges = coversTree ? [] : await reader.listChangedCodeFiles();
    const isWorthWaiting = (unjudgedChanges?.length ?? 0) > 0 && isTreeGraphPending(tree?.treeGraphUnavailable);
    if (!isWorthWaiting || now() >= deadline) return { report, unjudgedChanges };
    if (!announced) notice(`Waiting for the graph of the working tree, up to ${Math.ceil(limitMs / 1000)} s\n`);
    announced = true;
    await sleep(pollMs);
  }
}

function nameFiles(files: readonly string[]): string {
  const more = files.length - CHANGED_FILES_SHOWN;
  return files.slice(0, CHANGED_FILES_SHOWN).join(", ") + (more > 0 ? ` and ${more} more` : "");
}

function describeUnjudgedChanges(
  root: string,
  { workingTree }: ArchitectureReport,
  files: readonly string[],
): BoundaryCheckFailure {
  const why = workingTree?.treeGraphUnavailable ?? "no graph of the working tree";
  const named = nameFiles(files);
  const reindex = `\`${indexCommand(root)}\``;
  let remedy = `Reindex with ${reindex}`;
  if (isTreeGraphPending(why)) remedy = `Run the check again; if the graph is still not ready, reindex with ${reindex}`;
  else if (why.includes("disabled")) remedy = `Reindex with \`CODEGRAPH_ENABLED=true ${indexCommand(root)}\``;
  return { reason: `Changed code judged as the index last saw it (${why}): ${named}`, remedy };
}

/** 2 when any part could not run, else 1 for a violation or a linter that does not agree, else 0. */
export function boundaryCheckExitCode({ declared, failure, linters, code }: BoundaryCheck): 0 | 1 | 2 {
  if (failure) return 2;
  if (!declared) return 0;
  const isCodeUnchecked = code.state === "failed" || (code.state === "judged" && code.incomplete.length > 0);
  if (isCodeUnchecked || linters.some(({ state }) => state === "failed")) return 2;
  const hasViolation = code.state === "judged" && code.violations.length > 0;
  return hasViolation || linters.some(({ state }) => state !== "inSync") ? 1 : 0;
}

export function boundaryFailureOf(error: unknown): BoundaryCheckFailure {
  if (error instanceof TeaRagsError) return { reason: error.message, remedy: error.hint };
  return { reason: error instanceof Error ? error.message : String(error) };
}
