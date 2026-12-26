import type { BoundaryPolicyRead } from "../../../../contracts/types/boundary-policy.js";
import type { FileDependencyEdge } from "../../../../contracts/types/codegraph.js";
import type { DeclaredBoundariesReport } from "../../../../domains/trajectory/codegraph/symbols/index.js";
import type {
  ArchitectureViolation,
  DeclaredBoundariesReportSummary,
  DeclaredBoundaryFileEdge,
  GetArchitectureReportResponse,
} from "../../../public/dto/architecture.js";

const NOTHING_DECLARED = "no .tea-rags/boundaries.yml in this working tree: nothing is declared, so nothing was judged";
const DECLARATION_UNREADABLE = "the working tree's root is unknown, so its .tea-rags/boundaries.yml could not be read";
const NO_GRAPH = "boundaries are declared, but there is no codegraph to judge them against";

/**
 * `wholeGraph` is the run the declaration's own upkeep is read from: in domain
 * mode the domain's sub-graph alone would call every exception and permission
 * used elsewhere unneeded.
 */
export function summariseDeclaredBoundaries(
  { summary }: DeclaredBoundariesReport,
  wholeGraph: DeclaredBoundariesReport,
  limit: number,
): DeclaredBoundariesReportSummary {
  const { exceptedEdges, unassigned } = summary;
  const { staleExceptions, unusedPermissions, permissionCycles } = wholeGraph.summary;
  const topDirectories = unassigned.topDirectories.slice(0, limit).map((directory) => ({ ...directory }));
  const listedFileCount = topDirectories.reduce((total, { fileCount }) => total + fileCount, 0);
  return {
    built: true,
    layerCount: summary.layerCount,
    judgedEdgeCount: summary.judgedEdgeCount,
    violationCount: summary.violationCount,
    ...(summary.scope ? { outOfScopeForbiddenEdgeCount: summary.scope.outOfScopeForbiddenEdgeCount } : {}),
    exceptedEdgeCount: exceptedEdges.length,
    exceptedEdges: exceptedEdges.slice(0, limit).map(({ edge, reason }) => ({
      edge: { sourceRelPath: edge.source, targetRelPath: edge.target },
      reason,
    })),
    staleExceptionCount: staleExceptions.length,
    staleExceptions: staleExceptions.slice(0, limit).map((exception) => ({ ...exception })),
    unusedPermissionCount: unusedPermissions.length,
    unusedPermissions: unusedPermissions.slice(0, limit).map((permission) => ({ ...permission })),
    permissionCycleCount: permissionCycles.length,
    permissionCycles: permissionCycles
      .slice(0, limit)
      .map(({ ruleSource, layers }) => ({ ruleSource, layers: [...layers] })),
    unassigned: {
      fileCount: unassigned.fileCount,
      topDirectories,
      otherDirectoriesFileCount: unassigned.fileCount - listedFileCount,
    },
    notJudged: {
      withoutImportText: { ...summary.notJudged.withoutImportText },
      modelOrigin: summary.notJudged.modelOrigin,
    },
    languages: { judged: [...summary.languages.judged], notJudged: [...summary.languages.notJudged] },
  };
}

export function declaredBoundaryViolations(report: DeclaredBoundariesReport, limit: number): ArchitectureViolation[] {
  return report.violations.slice(0, limit).map(
    (v): ArchitectureViolation => ({
      detector: "declaredBoundaries",
      kind: v.breach,
      ruleSource: v.ruleSource,
      sourceLayer: v.sourceLayer,
      targetLayer: v.targetLayer,
      evidence: { fileEdgeCount: v.fileEdges.length, fileEdges: v.fileEdges.map(publicFileEdge) },
    }),
  );
}

/**
 * The report with a `declaredBoundaries` block saying why nothing was judged.
 * A judgement never holds this: its cache key is blind to an invalid yml and to
 * a deleted one, so the answer comes from the call's own `read`. An undeclared
 * project hears of the detector only when it asks for it by name.
 */
export function withUnjudgedBoundariesReason(
  report: GetArchitectureReportResponse,
  read: BoundaryPolicyRead | undefined,
  askedByName: boolean,
): GetArchitectureReportResponse {
  if (report.summary.declaredBoundaries) return report;
  const reason = unjudgedBoundariesReason(read, askedByName);
  return reason === undefined
    ? report
    : { ...report, summary: { ...report.summary, declaredBoundaries: { built: false, reason } } };
}

function unjudgedBoundariesReason(read: BoundaryPolicyRead | undefined, askedByName: boolean): string | undefined {
  if (read?.state === "invalid") return read.message;
  if (read?.state === "declared") return NO_GRAPH;
  if (!askedByName) return undefined;
  return read ? NOTHING_DECLARED : DECLARATION_UNREADABLE;
}

/** The graph's `typeOnly` mark stays internal: `kind` already says what it decided. */
function publicFileEdge({ typeOnly: _typeOnly, importText, ...edge }: FileDependencyEdge): DeclaredBoundaryFileEdge {
  // The detector judges only edges that carry their import text.
  return { ...edge, importText: importText ?? "" };
}
