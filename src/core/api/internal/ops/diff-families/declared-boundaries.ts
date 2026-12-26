import type { BoundaryEdge, BoundaryEdgeVerdict, BoundaryPolicy } from "../../../../contracts/types/boundary-policy.js";
import type { DiffDetectorFinding, DiffDetectorStatus } from "../../../../contracts/types/diff-detector-finding.js";
import { compileBoundaryPolicy } from "../../../../primitives/boundaries/index.js";
import type { DiffFamilyDetector, DiffFamilyDetectorContext, OverlayEdge } from "./diff-family-detector.js";
import { detectorStatus, withRenderedSubject } from "./shared.js";

type ForbiddenBoundaryVerdict = Extract<BoundaryEdgeVerdict, { kind: "forbidden" }>;
type JudgeBoundaryEdge = (edge: BoundaryEdge) => BoundaryEdgeVerdict;
/** The breach an edge has now and none of the given old edges had, if any. */
type IntroducedBreachReader = (
  now: BoundaryEdge,
  before: readonly BoundaryEdge[],
) => ForbiddenBoundaryVerdict | undefined;

/**
 * Breaches of `.tea-rags/boundaries.yml` the change introduces (bd
 * tea-rags-mcp-r8hme.55.11), one finding per file edge.
 *
 * Both sides of the change are judged by the policy of the tree under review,
 * each edge at the paths and with the import kind it had there. An edge is a
 * finding when the policy forbids it now and did not forbid the same layer pair
 * to it, to an import it already had, or to the import it is a rewrite of,
 * before. That covers an added edge, an `import type` turned runtime, and a file
 * moved into a layer where its old edge is forbidden. When the diff
 * edits the yml itself, an edge that existed before and is only now forbidden
 * is therefore not a finding of the diff (the whole-repo report lists it); what
 * such a diff leaves undone is the generated linter file, reported as stale.
 *
 * Nothing declared leaves no status row, so an undeclared project's answer
 * carries no trace of the family.
 */
export const declaredBoundariesDetector: DiffFamilyDetector = {
  family: "declaredBoundaries",
  judge: (context) => {
    const { boundaries } = context;
    if (boundaries === undefined || boundaries.read.state === "absent") return { findings: [], status: undefined };
    if (boundaries.read.state === "invalid") {
      return {
        findings: [],
        status: Object.freeze({
          detector: "declaredBoundaries",
          built: false,
          reason: boundaries.read.message,
          findingCount: 0,
        }) satisfies DiffDetectorStatus,
      };
    }
    const { policy } = boundaries.read;
    const { generatedFilesCheckFailure } = boundaries;
    const findings = [
      ...judgeIntroducedBreaches(context, boundaries, introducedBreachReader(policy)),
      ...boundaries.staleGeneratedFiles.map((relPath) =>
        staleLinterFileFinding(
          relPath,
          policy.ruleSets.map(({ source }) => source),
        ),
      ),
    ];
    const status = detectorStatus("declaredBoundaries", findings.length);
    // The forbidden edges stay listed: they were judged, whatever became of the generated files.
    return {
      findings,
      status:
        generatedFilesCheckFailure === undefined
          ? status
          : Object.freeze({ ...status, built: false, reason: generatedFilesCheckFailure }),
    };
  },
};

function judgeIntroducedBreaches(
  { overlay, overlayEdges }: Pick<DiffFamilyDetectorContext, "overlay" | "overlayEdges">,
  {
    edgesBeforeChange,
    edgesRewrittenAs,
    isNonProduction,
  }: Pick<
    NonNullable<DiffFamilyDetectorContext["boundaries"]>,
    "edgesBeforeChange" | "edgesRewrittenAs" | "isNonProduction"
  >,
  readIntroducedBreach: IntroducedBreachReader,
): DiffDetectorFinding[] {
  // The old edges a rewrite already used up: one lost breach excuses one new one.
  const accountedFor = new Set<string>();
  const breachOfNewEdge = (edge: OverlayEdge, now: BoundaryEdge): ForbiddenBoundaryVerdict | undefined => {
    let breach = readIntroducedBreach(now, []);
    for (const old of edgesRewrittenAs(edge)) {
      const oldEdgeKey = `${old.source} -> ${old.target}`;
      if (accountedFor.has(oldEdgeKey)) continue;
      breach = readIntroducedBreach(now, [old]);
      if (breach !== undefined) continue;
      accountedFor.add(oldEdgeKey);
      return undefined;
    }
    return breach;
  };
  return overlayEdges.flatMap((edge) => {
    if (isNonProduction(edge.source) || isNonProduction(edge.target)) return [];
    const read = overlay.edgesFrom(edge.source).find(({ targetRelPath }) => targetRelPath === edge.target);
    if (read === undefined || read.withoutImportText) return [];
    // The reader knows every edge's kind, so an absent flag means a runtime reference, not "unknown".
    const now: BoundaryEdge = { ...edge, typeOnly: read.typeOnly === true };
    if (readIntroducedBreach(now, []) === undefined) return [];
    const before = edgesBeforeChange(edge);
    const breach = before.length > 0 ? readIntroducedBreach(now, before) : breachOfNewEdge(edge, now);
    return breach === undefined ? [] : [forbiddenEdgeFinding(edge, breach)];
  });
}

/**
 * Each rule set is compared with itself, so an edge that already broke one is
 * still a finding when it newly breaks another. Of several, the one the
 * whole-repo report names is reported, so that both share the violation's key.
 */
function introducedBreachReader(policy: BoundaryPolicy): IntroducedBreachReader {
  const { judge: judgeAsReport } = compileBoundaryPolicy(policy);
  const judgesByRuleSet = policy.ruleSets.map((ruleSet) => compileBoundaryPolicy({ ruleSets: [ruleSet] }).judge);
  return (now, before) => {
    const reported = breachOf(judgeAsReport, now);
    if (reported === undefined) return undefined;
    const introduced = judgesByRuleSet.flatMap((judge) => {
      const breach = breachOf(judge, now);
      if (breach === undefined) return [];
      return before.some((edge) => isSameLayerPair(breachOf(judge, edge), breach)) ? [] : [breach];
    });
    return introduced.find((breach) => isSameLayerPair(breach, reported)) ?? introduced[0];
  };
}

function breachOf(judge: JudgeBoundaryEdge, edge: BoundaryEdge): ForbiddenBoundaryVerdict | undefined {
  const verdict = judge(edge);
  return verdict.kind === "forbidden" ? verdict : undefined;
}

function isSameLayerPair(before: ForbiddenBoundaryVerdict | undefined, now: ForbiddenBoundaryVerdict): boolean {
  return (
    before?.ruleSource === now.ruleSource &&
    before.sourceLayer === now.sourceLayer &&
    before.targetLayer === now.targetLayer
  );
}

function forbiddenEdgeFinding(edge: OverlayEdge, verdict: ForbiddenBoundaryVerdict): DiffDetectorFinding {
  const { breach, ruleSource, sourceLayer, targetLayer } = verdict;
  return withRenderedSubject({
    detector: "declaredBoundaries",
    endpoints: { kind: "fileEdge", sourceRelPath: edge.source, targetRelPath: edge.target },
    evidence: { kind: "forbiddenEdge", breach, ruleSource, sourceLayer, targetLayer },
    detail:
      `the diff makes ${edge.source} (layer ${sourceLayer}) depend on ${edge.target} (layer ${targetLayer}), ` +
      `and ${brokenRuleWording(verdict)}; ${breachRemedy(verdict)}`,
  });
}

function brokenRuleWording({ breach, ruleSource, sourceLayer, targetLayer }: ForbiddenBoundaryVerdict): string {
  switch (breach) {
    case "forbidden":
      return `${ruleSource} does not let ${sourceLayer} depend on ${targetLayer}`;
    case "isolation":
      return `${ruleSource} isolates that layer: slices of ${sourceLayer} must not depend on each other`;
    case "typeOnlyBreach":
      return `${ruleSource} lets ${sourceLayer} depend on ${targetLayer} only through type-only imports`;
  }
}

/** Loosening the declaration is its owner's decision, so the text never tells the reader to edit it. */
function breachRemedy({ breach, ruleSource, sourceLayer, targetLayer }: ForbiddenBoundaryVerdict): string {
  const askOwner = `if the dependency is intended, ask the owner of ${ruleSource} to`;
  const except = "this import to `exceptions` with a reason";
  switch (breach) {
    case "forbidden":
      return (
        `import through a layer ${sourceLayer} may depend on; ` +
        `${askOwner} add ${targetLayer} to ${sourceLayer}'s \`mayDependOn\` or ${except}`
      );
    case "isolation":
      return `move what both slices need into a layer ${sourceLayer} may depend on; ${askOwner} add ${except}`;
    case "typeOnlyBreach":
      return (
        "make it a type-only import, in the form its language has; " +
        `${askOwner} drop \`typeOnly\` from that permission or add ${except}`
      );
  }
}

function staleLinterFileFinding(relPath: string, ruleSources: readonly string[]): DiffDetectorFinding {
  return withRenderedSubject({
    detector: "declaredBoundaries",
    endpoints: { kind: "file", relPath },
    evidence: { kind: "staleLinterFile" },
    detail: `${relPath} does not match what ${ruleSources.join(", ")} renders; run \`tea-rags boundaries sync\``,
  });
}
