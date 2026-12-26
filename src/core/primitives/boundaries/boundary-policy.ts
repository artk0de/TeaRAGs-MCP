/**
 * The verdict of a declared boundary policy on one file edge. The report,
 * planned edges, review and the generated linter rules all answer by this
 * module, and the generated rules run without picomatch: every match goes
 * through a RegExp source a renderer can embed as is.
 */

import type {
  BoundaryBreachKind,
  BoundaryEdge,
  BoundaryEdgeVerdict,
  BoundaryException,
  BoundaryLayer,
  BoundaryPolicy,
  BoundaryRuleSet,
  CompiledBoundaryPolicy,
} from "../../contracts/types/boundary-policy.js";
import { compileGlobGrammarRegExp, compileGlobRegExp } from "../paths/index.js";

/**
 * Stands in for the slice segment while picomatch compiles the glob. Word
 * characters only: picomatch may escape any other, and the escape would corrupt
 * the capture that replaces it.
 */
const SLICE_PLACEHOLDER = "BOUNDARY_SLICE_SEGMENT";
const SLICE_CAPTURE = "([^/]+?)";

/** Strictest first: of several rule sets' verdicts, the earliest kind here wins. */
const VERDICT_STRICTNESS: readonly BoundaryEdgeVerdict["kind"][] = [
  "forbidden",
  "allowedTypeOnly",
  "excepted",
  "allowed",
  "unassigned",
];

interface CompiledBoundaryLayer {
  layer: BoundaryLayer;
  globs: readonly { path: RegExp; slice: RegExp | undefined }[];
}

/** The layer that owns a file and, when that layer is isolated, the file's slice of it. */
interface BoundaryLayerMembership {
  layer: BoundaryLayer;
  slice: string | undefined;
}

interface CompiledBoundaryRuleSet {
  membershipOf: (relPath: string) => BoundaryLayerMembership | undefined;
  /** `undefined` when the edge has an end outside the set's `root`. */
  judge: (edge: BoundaryEdge) => BoundaryEdgeVerdict | undefined;
}

/** RegExp source (no flags) matching the repo-relative paths a boundary glob selects. */
export function boundaryGlobPattern(glob: string): string {
  return compileGlobRegExp(glob).source;
}

/**
 * RegExp source (no flags) matching the same paths as {@link boundaryGlobPattern},
 * whose only capture group is the slice: the text of the glob's first path
 * segment that is exactly `*`. `undefined` when the glob has none, or has it
 * inside a brace or paren group, where not every match would carry a slice.
 * One path differs: the glob's own text, when only its literal reading matches.
 */
export function boundarySlicePattern(glob: string): string | undefined {
  if (/^!(?!\()/.test(glob)) return undefined;
  const segments = glob.split("/");
  const sliceIndex = segments.indexOf("*");
  if (sliceIndex === -1 || endsInsideGroup(segments.slice(0, sliceIndex).join("/"))) return undefined;

  const withPlaceholder = segments.with(sliceIndex, SLICE_PLACEHOLDER).join("/");
  const slicePattern = withoutCaptureGroups(compileGlobGrammarRegExp(withPlaceholder).source).replace(
    SLICE_PLACEHOLDER,
    SLICE_CAPTURE,
  );
  // picomatch lets `x/**` match `x` itself but not `*/**` match `a`, so the
  // placeholder glob alone would take a file beside the slices for a slice.
  return `(?=${withoutCaptureGroups(boundaryGlobPattern(glob))})${slicePattern}`;
}

/** Compile a valid policy: its declarations are checked where they are read. */
export function compileBoundaryPolicy(policy: BoundaryPolicy): CompiledBoundaryPolicy {
  const ruleSets = policy.ruleSets.map(compileRuleSet);
  const projectRuleSet = ruleSets[policy.ruleSets.findIndex(({ root }) => root === undefined)];

  return {
    layerOf: (relPath) => projectRuleSet?.membershipOf(relPath)?.layer.name,
    judge: (edge) => {
      const verdicts = ruleSets.map(({ judge }) => judge(edge)).filter((verdict) => verdict !== undefined);
      const strictest = strictestVerdict(verdicts);
      // Unassigned in every set: the project set's files are the ones no layer owns repo-wide.
      if (strictest?.kind === "unassigned") return projectRuleSet?.judge(edge) ?? strictest;
      return strictest ?? unassignedVerdict([edge.source, edge.target]);
    },
  };
}

function compileRuleSet(ruleSet: BoundaryRuleSet): CompiledBoundaryRuleSet {
  const layers = ruleSet.layers.map(compileLayer);
  const exceptions = ruleSet.exceptions.map((exception) => ({
    exception,
    from: new RegExp(boundaryGlobPattern(exception.from)),
    to: new RegExp(boundaryGlobPattern(exception.to)),
  }));
  const membershipOf = (relPath: string): BoundaryLayerMembership | undefined => findMembership(layers, relPath);
  const exceptionFor = ({ source, target }: BoundaryEdge): BoundaryException | undefined =>
    exceptions.find(({ from, to }) => from.test(source) && to.test(target))?.exception;

  return {
    membershipOf,
    judge: (edge) => {
      if (!isUnderRoot(edge.source, ruleSet.root) || !isUnderRoot(edge.target, ruleSet.root)) return undefined;
      const source = membershipOf(edge.source);
      const target = membershipOf(edge.target);
      if (source === undefined || target === undefined) {
        return unassignedVerdict([
          ...(source === undefined ? [edge.source] : []),
          ...(target === undefined ? [edge.target] : []),
        ]);
      }

      const finding = judgeMemberships(source, target, edge.typeOnly);
      if (finding === "allowed") return { kind: "allowed" };
      const pair = { ruleSource: ruleSet.source, sourceLayer: source.layer.name, targetLayer: target.layer.name };
      const exception = exceptionFor(edge);
      if (exception !== undefined) return { kind: "excepted", exception, ...pair };
      if (finding === "allowedTypeOnly") return { kind: "allowedTypeOnly", ...pair };
      return { kind: "forbidden", breach: finding, ...pair };
    },
  };
}

function compileLayer(layer: BoundaryLayer): CompiledBoundaryLayer {
  return {
    layer,
    globs: layer.paths.map((glob) => {
      const slicePattern = layer.isolated ? boundarySlicePattern(glob) : undefined;
      return {
        path: new RegExp(boundaryGlobPattern(glob)),
        slice: slicePattern === undefined ? undefined : new RegExp(slicePattern),
      };
    }),
  };
}

function findMembership(
  layers: readonly CompiledBoundaryLayer[],
  relPath: string,
): BoundaryLayerMembership | undefined {
  for (const { layer, globs } of layers) {
    const owner = globs.find(({ path }) => path.test(relPath));
    if (owner !== undefined) return { layer, slice: owner.slice?.exec(relPath)?.[1] };
  }
  return undefined;
}

/** What the layers alone say, before any exception. */
function judgeMemberships(
  source: BoundaryLayerMembership,
  target: BoundaryLayerMembership,
  typeOnly: boolean | undefined,
): BoundaryBreachKind | "allowed" | "allowedTypeOnly" {
  if (source.layer === target.layer) return source.slice === target.slice ? "allowed" : "isolation";
  const permissions = source.layer.mayDependOn.filter(({ layer }) => layer === target.layer.name);
  if (permissions.length === 0) return "forbidden";
  if (typeOnly === true || permissions.some((permission) => !permission.typeOnly)) return "allowed";
  return typeOnly === false ? "typeOnlyBreach" : "allowedTypeOnly";
}

/** Among verdicts of one kind the first rule set's stands; `unassigned` is the caller's to settle. */
function strictestVerdict(verdicts: readonly BoundaryEdgeVerdict[]): BoundaryEdgeVerdict | undefined {
  for (const kind of VERDICT_STRICTNESS) {
    const verdict = verdicts.find((candidate) => candidate.kind === kind);
    if (verdict !== undefined) return verdict;
  }
  return undefined;
}

function unassignedVerdict(relPaths: readonly string[]): BoundaryEdgeVerdict {
  return { kind: "unassigned", relPaths: [...new Set(relPaths)] };
}

function isUnderRoot(relPath: string, root: string | undefined): boolean {
  return root === undefined || relPath.startsWith(`${root}/`);
}

/** Whether a glob prefix leaves a `{` or `(` open. */
function endsInsideGroup(globPrefix: string): boolean {
  const unescaped = globPrefix.replace(/\\./g, "");
  return (unescaped.match(/[{(]/g)?.length ?? 0) > (unescaped.match(/[})]/g)?.length ?? 0);
}

/** Turn every `(…)` of a RegExp source into `(?:…)`, leaving escapes and character classes alone. */
function withoutCaptureGroups(source: string): string {
  return source.replace(/\\.|\[(?:\\.|[^\]\\])*\]|\((?!\?)/g, (token) => (token === "(" ? "(?:" : token));
}
