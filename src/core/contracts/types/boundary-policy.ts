/**
 * Declared layer boundaries (bd tea-rags-mcp-r8hme.55): the rule sets a project
 * writes in `.tea-rags/boundaries.yml` and the verdict one file edge gets from
 * them. Every path and glob, `root` included, is repo-relative POSIX.
 */

/** A layer another layer may depend on; `typeOnly` permits type-only edges alone. */
export interface BoundaryPermission {
  layer: string;
  typeOnly?: true;
}

export interface BoundaryLayer {
  name: string;
  /** Picomatch globs; a file belongs to the first declared layer one of whose globs matches. */
  paths: readonly string[];
  /** Each value of a glob's first single-`*` segment is a slice; slices must not depend on each other. */
  isolated?: true;
  /** Not transitive. A dependency absent here is a violation. */
  mayDependOn: readonly BoundaryPermission[];
}

/** An accepted deviation: edges from a file matching `from` to one matching `to`. */
export interface BoundaryException {
  from: string;
  to: string;
  reason: string;
}

export interface BoundaryRuleSet {
  /** The yml the set was read from. */
  source: string;
  /** Domain files only: the directory the set covers. Absent on the project rule set. */
  root?: string;
  /** In declaration order, which decides ownership. */
  layers: readonly BoundaryLayer[];
  exceptions: readonly BoundaryException[];
}

export interface BoundaryPolicy {
  ruleSets: readonly BoundaryRuleSet[];
}

/** What reading a tree's `.tea-rags/boundaries.yml` gave; `message` names the file and the key at fault. */
export type BoundaryPolicyRead =
  | { state: "absent" }
  | { state: "invalid"; message: string }
  | { state: "declared"; policy: BoundaryPolicy };

/** Reads the declaration of the working tree at `root`, afresh on every call. Never throws: a failed read is `invalid`. */
export type BoundaryPolicyLookup = (root: string) => BoundaryPolicyRead;

export interface BoundaryEdge {
  source: string;
  target: string;
  /** Absent when it is unknown whether a runtime reference exists. */
  typeOnly?: boolean;
}

export type BoundaryBreachKind = "forbidden" | "isolation" | "typeOnlyBreach";

/** The layers a verdict is about and the rule set that gave it. */
export interface BoundaryLayerPair {
  ruleSource: string;
  sourceLayer: string;
  targetLayer: string;
}

export type BoundaryEdgeVerdict =
  | { kind: "allowed" }
  /** Allowed only if the edge is type-only, which the edge does not say. */
  | ({ kind: "allowedTypeOnly" } & BoundaryLayerPair)
  | ({ kind: "excepted"; exception: BoundaryException } & BoundaryLayerPair)
  | ({ kind: "forbidden"; breach: BoundaryBreachKind } & BoundaryLayerPair)
  /** `relPaths`: the ends of the edge that no layer owns. */
  | { kind: "unassigned"; relPaths: readonly string[] };

export interface CompiledBoundaryPolicy {
  /** The owning layer in the project rule set (the one without `root`). */
  layerOf: (relPath: string) => string | undefined;
  judge: (edge: BoundaryEdge) => BoundaryEdgeVerdict;
}
