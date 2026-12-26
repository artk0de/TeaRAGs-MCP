/**
 * The verdict table of a declared boundary policy. Shared by every renderer of
 * the policy: each one must answer these cases exactly as
 * `compileBoundaryPolicy` does.
 */
import type {
  BoundaryEdge,
  BoundaryEdgeVerdict,
  BoundaryException,
  BoundaryPolicy,
  BoundaryRuleSet,
} from "../../../../src/core/contracts/types/boundary-policy.js";

export interface BoundaryPolicyCase {
  name: string;
  policy: BoundaryPolicy;
  edge: BoundaryEdge;
  verdict: BoundaryEdgeVerdict;
}

const PROJECT_SOURCE = ".tea-rags/boundaries.yml";
const EXPLORE_ROOT = "src/core/domains/explore";
const EXPLORE_SOURCE = `${EXPLORE_ROOT}/.tea-rags/boundaries.yml`;

const MCP_EXCEPTION: BoundaryException = {
  from: "src/mcp/legacy/**",
  to: "src/core/api/internal/**",
  reason: "legacy tools are retired with the v2 surface",
};
const ISOLATION_EXCEPTION: BoundaryException = {
  from: "src/core/domains/maintenance/**",
  to: "src/core/domains/ingest/sync/**",
  reason: "maintenance replays the sync snapshot",
};
const TYPE_ONLY_EXCEPTION: BoundaryException = {
  from: "src/core/primitives/ids/**",
  to: "src/core/contracts/**",
  reason: "ids reuse one contract constant",
};
/** Covers edges that are allowed anyway, so it must never show up in a verdict. */
const REDUNDANT_EXCEPTION: BoundaryException = {
  from: "src/core/api/**",
  to: "src/core/contracts/**",
  reason: "covers nothing forbidden",
};
/** Tries to lift, from the project file, what the explore domain forbids. */
const EXPLORE_EXCEPTION: BoundaryException = {
  from: "src/core/domains/explore/rerank/**",
  to: "src/core/domains/explore/strategies/**",
  reason: "accepted by the project file only",
};

const PROJECT_RULE_SET: BoundaryRuleSet = {
  source: PROJECT_SOURCE,
  layers: [
    { name: "mcp", paths: ["src/mcp/**"], mayDependOn: [{ layer: "api-public" }] },
    {
      name: "api-public",
      paths: ["src/core/api/public/**"],
      mayDependOn: [{ layer: "contracts" }, { layer: "primitives" }],
    },
    {
      name: "api",
      paths: ["src/core/api/**"],
      mayDependOn: [
        { layer: "api-public" },
        { layer: "domains" },
        { layer: "contracts" },
        { layer: "primitives" },
        { layer: "adapters" },
      ],
    },
    {
      name: "domains",
      paths: ["src/core/domains/*/**"],
      isolated: true,
      mayDependOn: [{ layer: "contracts" }, { layer: "primitives" }, { layer: "adapters" }],
    },
    {
      name: "primitives",
      paths: ["src/core/primitives/**"],
      mayDependOn: [{ layer: "contracts", typeOnly: true }],
    },
    { name: "contracts", paths: ["src/core/contracts/**"], mayDependOn: [] },
    { name: "adapters", paths: ["src/core/adapters/**"], mayDependOn: [{ layer: "contracts" }] },
  ],
  exceptions: [MCP_EXCEPTION, ISOLATION_EXCEPTION, TYPE_ONLY_EXCEPTION, REDUNDANT_EXCEPTION, EXPLORE_EXCEPTION],
};

const EXPLORE_RULE_SET: BoundaryRuleSet = {
  source: EXPLORE_SOURCE,
  root: EXPLORE_ROOT,
  layers: [
    {
      name: "strategies",
      paths: ["src/core/domains/explore/strategies/**"],
      mayDependOn: [{ layer: "rerank" }],
    },
    { name: "rerank", paths: ["src/core/domains/explore/rerank/**"], mayDependOn: [] },
  ],
  exceptions: [],
};

/** The spec's sample matrix: the project rule set alone. */
export const PROJECT_BOUNDARY_POLICY: BoundaryPolicy = { ruleSets: [PROJECT_RULE_SET] };

/** The project rule set plus a stricter one covering `src/core/domains/explore`. */
export const DOMAIN_BOUNDARY_POLICY: BoundaryPolicy = { ruleSets: [PROJECT_RULE_SET, EXPLORE_RULE_SET] };

/** Route groups put parentheses, a glob metacharacter, into real directory names. */
const ROUTE_GROUP_EXCEPTION: BoundaryException = {
  from: "app/(auth)/page.tsx",
  to: "db/**",
  reason: "the sign-in page reads the session row",
};

export const ROUTE_GROUP_BOUNDARY_POLICY: BoundaryPolicy = {
  ruleSets: [
    {
      source: PROJECT_SOURCE,
      layers: [
        { name: "pages", paths: ["app/**"], mayDependOn: [] },
        { name: "db", paths: ["db/**"], mayDependOn: [] },
      ],
      exceptions: [ROUTE_GROUP_EXCEPTION],
    },
  ],
};

function projectCase(
  name: string,
  edge: [source: string, target: string, typeOnly?: boolean],
  verdict: BoundaryEdgeVerdict,
): BoundaryPolicyCase {
  return { name, policy: PROJECT_BOUNDARY_POLICY, edge: edgeOf(edge), verdict };
}

function domainCase(
  name: string,
  edge: [source: string, target: string, typeOnly?: boolean],
  verdict: BoundaryEdgeVerdict,
): BoundaryPolicyCase {
  return { name, policy: DOMAIN_BOUNDARY_POLICY, edge: edgeOf(edge), verdict };
}

function edgeOf([source, target, typeOnly]: [string, string, boolean?]): BoundaryEdge {
  return { source, target, ...(typeOnly === undefined ? {} : { typeOnly }) };
}

function projectPair(sourceLayer: string, targetLayer: string) {
  return { ruleSource: PROJECT_SOURCE, sourceLayer, targetLayer };
}

export const BOUNDARY_POLICY_CASES: readonly BoundaryPolicyCase[] = [
  projectCase("a permitted layer", ["src/mcp/a.ts", "src/core/api/public/x.ts"], { kind: "allowed" }),
  projectCase("an undeclared dependency", ["src/mcp/a.ts", "src/core/api/internal/x.ts"], {
    kind: "forbidden",
    breach: "forbidden",
    ...projectPair("mcp", "api"),
  }),
  projectCase("a permission is not transitive", ["src/mcp/a.ts", "src/core/contracts/x.ts"], {
    kind: "forbidden",
    breach: "forbidden",
    ...projectPair("mcp", "contracts"),
  }),
  projectCase("a forbidden layer stays forbidden for types", ["src/mcp/a.ts", "src/core/api/internal/x.ts", true], {
    kind: "forbidden",
    breach: "forbidden",
    ...projectPair("mcp", "api"),
  }),
  projectCase("the first matching layer owns the file", ["src/core/api/public/x.ts", "src/core/domains/explore/y.ts"], {
    kind: "forbidden",
    breach: "forbidden",
    ...projectPair("api-public", "domains"),
  }),
  projectCase("an edge inside one layer", ["src/mcp/a.ts", "src/mcp/tools/b.ts"], { kind: "allowed" }),
  projectCase("two slices of an isolated layer", ["src/core/domains/explore/a.ts", "src/core/domains/ingest/b.ts"], {
    kind: "forbidden",
    breach: "isolation",
    ...projectPair("domains", "domains"),
  }),
  projectCase(
    "two slices of an isolated layer, type-only",
    ["src/core/domains/explore/a.ts", "src/core/domains/ingest/b.ts", true],
    { kind: "forbidden", breach: "isolation", ...projectPair("domains", "domains") },
  ),
  projectCase(
    "slices sharing a name prefix are different slices",
    ["src/core/domains/lang/a.ts", "src/core/domains/language/b.ts"],
    { kind: "forbidden", breach: "isolation", ...projectPair("domains", "domains") },
  ),
  projectCase("one slice", ["src/core/domains/explore/a.ts", "src/core/domains/explore/q/b.ts"], { kind: "allowed" }),
  projectCase("a type-only permission, type-only edge", ["src/core/primitives/a.ts", "src/core/contracts/b.ts", true], {
    kind: "allowed",
  }),
  projectCase("a type-only permission, runtime edge", ["src/core/primitives/a.ts", "src/core/contracts/b.ts", false], {
    kind: "forbidden",
    breach: "typeOnlyBreach",
    ...projectPair("primitives", "contracts"),
  }),
  projectCase("a type-only permission, unknown edge", ["src/core/primitives/a.ts", "src/core/contracts/b.ts"], {
    kind: "allowedTypeOnly",
    ...projectPair("primitives", "contracts"),
  }),
  projectCase("an excepted dependency", ["src/mcp/legacy/a.ts", "src/core/api/internal/x.ts"], {
    kind: "excepted",
    exception: MCP_EXCEPTION,
    ...projectPair("mcp", "api"),
  }),
  projectCase("an exception does not cover the reverse edge", ["src/core/api/internal/x.ts", "src/mcp/legacy/a.ts"], {
    kind: "forbidden",
    breach: "forbidden",
    ...projectPair("api", "mcp"),
  }),
  projectCase(
    "an excepted slice crossing",
    ["src/core/domains/maintenance/a.ts", "src/core/domains/ingest/sync/b.ts"],
    { kind: "excepted", exception: ISOLATION_EXCEPTION, ...projectPair("domains", "domains") },
  ),
  projectCase("an excepted runtime edge", ["src/core/primitives/ids/a.ts", "src/core/contracts/b.ts", false], {
    kind: "excepted",
    exception: TYPE_ONLY_EXCEPTION,
    ...projectPair("primitives", "contracts"),
  }),
  projectCase("an excepted edge of unknown kind", ["src/core/primitives/ids/a.ts", "src/core/contracts/b.ts"], {
    kind: "excepted",
    exception: TYPE_ONLY_EXCEPTION,
    ...projectPair("primitives", "contracts"),
  }),
  projectCase("an exception over a type-only edge", ["src/core/primitives/ids/a.ts", "src/core/contracts/b.ts", true], {
    kind: "allowed",
  }),
  projectCase("an exception over an allowed edge", ["src/core/api/internal/a.ts", "src/core/contracts/b.ts"], {
    kind: "allowed",
  }),
  projectCase("a source in no layer", ["scripts/x.ts", "src/mcp/a.ts"], {
    kind: "unassigned",
    relPaths: ["scripts/x.ts"],
  }),
  projectCase("a target in no layer", ["src/mcp/a.ts", "scripts/x.ts"], {
    kind: "unassigned",
    relPaths: ["scripts/x.ts"],
  }),
  projectCase("both ends in no layer", ["scripts/x.ts", "website/y.ts"], {
    kind: "unassigned",
    relPaths: ["scripts/x.ts", "website/y.ts"],
  }),
  projectCase("a file beside the slices is in no layer", ["src/core/domains/README.md", "src/core/contracts/b.ts"], {
    kind: "unassigned",
    relPaths: ["src/core/domains/README.md"],
  }),
  projectCase("a dotfile matches like any file", ["src/mcp/.hidden/.a.ts", "src/core/api/internal/x.ts"], {
    kind: "forbidden",
    breach: "forbidden",
    ...projectPair("mcp", "api"),
  }),
  domainCase(
    "a domain rule set forbids what the project allows and excepts",
    ["src/core/domains/explore/rerank/a.ts", "src/core/domains/explore/strategies/b.ts"],
    {
      kind: "forbidden",
      breach: "forbidden",
      ruleSource: EXPLORE_SOURCE,
      sourceLayer: "rerank",
      targetLayer: "strategies",
    },
  ),
  domainCase(
    "both rule sets allow",
    ["src/core/domains/explore/strategies/b.ts", "src/core/domains/explore/rerank/a.ts"],
    { kind: "allowed" },
  ),
  domainCase(
    "a domain rule set is silent when the target is outside its root",
    ["src/core/domains/explore/rerank/a.ts", "src/core/contracts/b.ts"],
    { kind: "allowed" },
  ),
  domainCase(
    "a domain rule set is silent when the source is outside its root",
    ["src/core/domains/explore-extras/a.ts", "src/core/domains/explore/rerank/b.ts"],
    { kind: "forbidden", breach: "isolation", ...projectPair("domains", "domains") },
  ),
  domainCase(
    "unassigned in the domain yields to allowed in the project",
    ["src/core/domains/explore/other.ts", "src/core/domains/explore/rerank/a.ts"],
    { kind: "allowed" },
  ),
  {
    name: "an exception naming one file under a parenthesised directory",
    policy: ROUTE_GROUP_BOUNDARY_POLICY,
    edge: { source: "app/(auth)/page.tsx", target: "db/session.ts" },
    verdict: { kind: "excepted", exception: ROUTE_GROUP_EXCEPTION, ...projectPair("pages", "db") },
  },
];
