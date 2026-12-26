/** What `tea-rags boundaries check` found, and the exit code it means. */

import { WORKING_TREE_GRAPH_BUILDING_REASON, type BoundaryLinterCheck } from "../../core/api/index.js";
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
  /** False when there is no `boundaries.yml`; nothing was checked then. */
  declared: boolean;
  /** The check as a whole could not run: the declaration is invalid. */
  failure?: BoundaryCheckFailure;
  linters: readonly BoundaryLinterCheck[];
  code: BoundaryCodeCheck;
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
  listChangedCodeFiles: () => Promise<readonly string[]>;
}

/** How long `check` waits for the graph of a changed tree, which this process builds. */
export interface TreeGraphWait {
  limitMs: number;
  pollMs: number;
}

/** A little over the time one tree graph build is given. */
export const BOUNDARY_TREE_GRAPH_WAIT: TreeGraphWait = { limitMs: 130_000, pollMs: 1_000 };

/** How many changed files the text names. */
const CHANGED_FILES_SHOWN = 10;

const CHECK_LINTERS_ONLY = "to check the linters alone, pass --linters-only";

function indexCommand(root: string, flags = ""): string {
  const target = /\s/.test(root) ? `"${root}"` : root;
  return `tea-rags index-codebase ${target} ${flags}--wait-enrichments`;
}

function rebuildGraphRemedy(root: string): string {
  return `Run \`${indexCommand(root, "--force-enrichments codegraph ")}\`; ${CHECK_LINTERS_ONLY}`;
}

export function notIndexed(root: string): BoundaryCodeCheck {
  return {
    state: "failed",
    reason: "There is no index at this root, so the code was not checked",
    remedy: `Run \`${indexCommand(root)}\`; ${CHECK_LINTERS_ONLY}`,
  };
}

/** The violations are the architecture report's own, asked for without a cap. */
export async function checkDeclaredCode(
  root: string,
  reader: BoundaryCodeReader,
  wait: TreeGraphWait = BOUNDARY_TREE_GRAPH_WAIT,
): Promise<BoundaryCodeCheck> {
  const { report, unjudgedChanges } = await readReportOfTree(root, reader, wait);
  const summary = report.summary.declaredBoundaries;
  const unfinished = summary?.built ? await reader.readUnfinishedEnrichment() : undefined;
  if (unfinished !== undefined) return { state: "failed", reason: unfinished, remedy: rebuildGraphRemedy(root) };
  const languagesInGraph = summary?.built ? await reader.listProductionLanguages() : undefined;
  if (!summary?.built || languagesInGraph === undefined) {
    return {
      state: "failed",
      reason: summary?.built === false ? summary.reason : "The index has no codegraph to judge the code by",
      remedy: `Run \`CODEGRAPH_ENABLED=true ${indexCommand(root)}\`; ${CHECK_LINTERS_ONLY}`,
    };
  }
  if (languagesInGraph.length === 0) {
    return { state: "failed", reason: "The code graph has no files", remedy: rebuildGraphRemedy(root) };
  }

  const incomplete: BoundaryCheckFailure[] = [];
  const ownedLanguages = summary.judgedEdgeCount === 0 ? ((await reader.listLayerOwnedLanguages()) ?? []) : [];
  if (ownedLanguages.length > 0) {
    incomplete.push({
      reason: `Nothing could be checked: layers own ${ownedLanguages.join(", ")} files, but not one import was judged`,
      remedy: `Check that the layers' paths match the files that import one another. ${rebuildGraphRemedy(root)}`,
    });
  }
  if (unjudgedChanges.length > 0) incomplete.push(describeUnjudgedChanges(root, report, unjudgedChanges));

  const { judged, notJudged } = summary.languages;
  const degraded = report.workingTree?.degraded;
  // With the tree's own graph judged, `degraded` only says it lacks model edges, which are never judged.
  const isTreeUncompared = degraded !== undefined && !report.workingTree?.floors.includes("codegraph");
  if (isTreeUncompared) {
    incomplete.push({
      reason: `The working tree could not be compared with the index, so the list of violations may be incomplete: ${
        degraded.reason
      }`,
      remedy: degraded.remedy,
    });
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

/** The report over the tree's own graph when it gets ready in time, with the changed code it does not cover. */
async function readReportOfTree(
  root: string,
  reader: BoundaryCodeReader,
  { limitMs, pollMs }: TreeGraphWait,
): Promise<{ report: ArchitectureReport; unjudgedChanges: readonly string[] }> {
  const readReport = async () =>
    reader.getArchitectureReport({
      path: root,
      detectors: ["declaredBoundaries"],
      limit: Number.MAX_SAFE_INTEGER,
      evidenceLimit: "all",
    });
  const deadline = Date.now() + limitMs;
  for (;;) {
    const report = await readReport();
    const tree = report.workingTree;
    const coversTree = !tree || tree.floors.includes("codegraph") || tree.changedFiles + tree.deletedFiles === 0;
    const unjudgedChanges = coversTree ? [] : await reader.listChangedCodeFiles();
    const isWorthWaiting = unjudgedChanges.length > 0 && isTreeGraphPending(tree?.treeGraphUnavailable);
    if (!isWorthWaiting || Date.now() >= deadline) return { report, unjudgedChanges };
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
}

function describeUnjudgedChanges(
  root: string,
  { workingTree }: ArchitectureReport,
  files: readonly string[],
): BoundaryCheckFailure {
  const why = workingTree?.treeGraphUnavailable ?? "no graph of the working tree";
  const more = files.length - CHANGED_FILES_SHOWN;
  const named = files.slice(0, CHANGED_FILES_SHOWN).join(", ") + (more > 0 ? ` and ${more} more` : "");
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
