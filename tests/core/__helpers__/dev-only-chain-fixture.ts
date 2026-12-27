/**
 * The chain of bd tea-rags-mcp-r8hme.55.15: an entry point only a test imports,
 * the command it imports, and the adapter that one imports, which imports a
 * package declared for development only. All three are inferred test support, as
 * is the helper in `testkit/`.
 */
import type { BoundaryPolicy } from "../../../src/core/contracts/types/boundary-policy.js";
import type { FileDependencyEdge, FileDependencyGraph } from "../../../src/core/contracts/types/codegraph.js";
import type { IndexedFileImports } from "../../../src/core/domains/trajectory/codegraph/symbols/boundary-diagnostics/index.js";

export const DEV_ONLY_PACKAGE = "eslint";
export const DEV_ONLY_CHAIN = ["src/cli/index.ts", "src/cli/command.ts", "src/adapters/linter.ts"];
/** Inferred test support outside every layer. */
export const UNOWNED_HELPER = "testkit/render.ts";
/** Non-production by its path. */
export const TOOLING_SCRIPT = "scripts/tool.ts";

const edge = (sourceRelPath: string, targetRelPath: string): FileDependencyEdge => ({
  sourceRelPath,
  targetRelPath,
  callWeight: 1,
  importText: `./${targetRelPath}`,
});

/** {@link devOnlyChainPolicy} forbids `command.ts` -> `linter.ts`, and would forbid the script's import. */
export const devOnlyChainGraph = (): FileDependencyGraph => ({
  files: [...DEV_ONLY_CHAIN, UNOWNED_HELPER, TOOLING_SCRIPT, "src/api/app.ts", "src/api/ops.ts"].map((relPath) => ({
    relPath,
    language: "typescript",
    symbolCount: 1,
  })),
  edges: [
    edge("src/cli/index.ts", "src/cli/command.ts"),
    edge("src/cli/command.ts", "src/adapters/linter.ts"),
    edge("src/cli/command.ts", "src/api/app.ts"),
    edge("src/api/app.ts", "src/api/ops.ts"),
    edge(UNOWNED_HELPER, "src/api/app.ts"),
    edge(TOOLING_SCRIPT, "src/api/app.ts"),
  ],
});

export const readDevOnlyChainImports = async (): Promise<Map<string, IndexedFileImports>> =>
  new Map([
    [
      "tests/cli.test.ts",
      { isTest: true, specifiers: ["../src/cli/index.js", "../testkit/render.js", DEV_ONLY_PACKAGE] },
    ],
    ["src/cli/index.ts", { isTest: false, specifiers: ["./command.js"] }],
    ["src/cli/command.ts", { isTest: false, specifiers: ["../adapters/linter.js", "../api/app.js"] }],
    ["src/adapters/linter.ts", { isTest: false, specifiers: [DEV_ONLY_PACKAGE] }],
    [UNOWNED_HELPER, { isTest: false, specifiers: [DEV_ONLY_PACKAGE, "../src/api/app.js"] }],
  ]);

/** A layer owns the script too: its path still keeps it out. */
export function devOnlyChainPolicy({ withCli = true } = {}): BoundaryPolicy {
  return {
    ruleSets: [
      {
        source: ".tea-rags/boundaries.yml",
        layers: [
          ...(withCli ? [{ name: "cli", paths: ["src/cli/**"], mayDependOn: [{ layer: "api" }] }] : []),
          { name: "api", paths: ["src/api/**"], mayDependOn: [] },
          { name: "adapters", paths: ["src/adapters/**"], mayDependOn: [] },
          { name: "scripts", paths: ["scripts/**"], mayDependOn: [] },
        ],
        exceptions: [],
      },
    ],
  };
}
