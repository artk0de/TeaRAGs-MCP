/** What `tea-rags boundaries check` found, and the exit code it means. */

import type { BoundaryLinterCheck } from "../../core/api/index.js";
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
      /** Set when the answer describes the index and not the tree as it is. */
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
}

const CHECK_LINTERS_ONLY = "to check the linters alone, pass --linters-only";

export const NOT_INDEXED: BoundaryCodeCheck = {
  state: "failed",
  reason: "The project has no index, so the code was not checked",
  remedy: `Run \`tea-rags index-codebase\` first; ${CHECK_LINTERS_ONLY}`,
};

/** The violations are the architecture report's own, asked for without a cap. */
export async function checkDeclaredCode(root: string, reader: BoundaryCodeReader): Promise<BoundaryCodeCheck> {
  const report = await reader.getArchitectureReport({
    path: root,
    detectors: ["declaredBoundaries"],
    limit: Number.MAX_SAFE_INTEGER,
    evidenceLimit: "all",
  });
  const summary = report.summary.declaredBoundaries;
  const languagesInGraph = summary?.built ? await reader.listProductionLanguages() : undefined;
  if (!summary?.built || languagesInGraph === undefined) {
    return {
      state: "failed",
      reason: summary?.built === false ? summary.reason : "The index has no codegraph to judge the code by",
      remedy: `Index the project with CODEGRAPH_ENABLED=true; ${CHECK_LINTERS_ONLY}`,
    };
  }
  const { judged, notJudged } = summary.languages;
  const treeNotice = describeTreeGap(report.workingTree);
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
    ...(treeNotice === undefined ? {} : { treeNotice }),
  };
}

function describeTreeGap(tree: ArchitectureReport["workingTree"]): string | undefined {
  if (tree?.degraded) return `${tree.degraded.reason}. ${tree.degraded.remedy}`;
  const changed = tree ? tree.changedFiles + tree.deletedFiles : 0;
  if (changed === 0 || tree?.floors.includes("codegraph")) return undefined;
  return `${changed} files changed since the last index run and were judged as they were then; reindex to judge them`;
}

/** 2 when any part could not run, else 1 for a violation or a linter that does not agree, else 0. */
export function boundaryCheckExitCode({ declared, failure, linters, code }: BoundaryCheck): 0 | 1 | 2 {
  if (failure) return 2;
  if (!declared) return 0;
  if (code.state === "failed" || linters.some(({ state }) => state === "failed")) return 2;
  const hasViolation = code.state === "judged" && code.violations.length > 0;
  return hasViolation || linters.some(({ state }) => state !== "inSync") ? 1 : 0;
}

export function boundaryFailureOf(error: unknown): BoundaryCheckFailure {
  if (error instanceof TeaRagsError) return { reason: error.message, remedy: error.hint };
  return { reason: error instanceof Error ? error.message : String(error) };
}
