/**
 * Two imaginary linters that prove the port and its contract suite: one loads a
 * separate generated file, the other reads rules from a `package.rules` in each
 * governed directory, which users edit too.
 */
import { existsSync, globSync, readFileSync } from "node:fs";
import { join } from "node:path";

import type {
  BoundaryLinterAdapter,
  BoundaryLinterFile,
} from "../../../../src/core/contracts/types/boundary-linter.js";
import type { BoundaryPolicy } from "../../../../src/core/contracts/types/boundary-policy.js";
import { compileBoundaryPolicy } from "../../../../src/core/primitives/boundaries/index.js";
import { boundaryPolicyOf, CONTRACT_POLICY, type BoundaryLinterContractHarness } from "./boundary-linter-contract.js";
import { createTemporaryBoundaryProject, type TemporaryBoundaryProject } from "./temporary-boundary-project.js";

const LINTER_CONFIG = "imaginary-linter.json";
const GENERATED_FILE = ".tea-rags/generated/boundaries.imaginary.json";
const SHARED_FILE = "package.rules";
/** `package.rules` states too little of the policy, so the stand-in remembers which one each content renders. */
const renderedSharedRules = new Map<string, BoundaryPolicy>();
const GENERATED_SECTION = /# boundaries:begin\n[^]*?# boundaries:end\n/;

interface ImaginaryLinterConfig {
  loadsBoundaries: boolean;
  boundariesOffIn: readonly string[];
}

interface ImaginaryLinterStorage {
  id: string;
  readConfigFiles: (root: string) => BoundaryLinterFile[];
  renderFiles: (policy: BoundaryPolicy, configFiles: readonly BoundaryLinterFile[]) => BoundaryLinterFile[];
}

function createImaginaryLinter({ id, readConfigFiles, renderFiles }: ImaginaryLinterStorage): BoundaryLinterAdapter {
  const adapter: BoundaryLinterAdapter = {
    id,
    detect: (root) =>
      existsSync(join(root, LINTER_CONFIG)) ? { state: "supported", configPath: LINTER_CONFIG } : { state: "absent" },
    readRenderFacts: (root) => ({ pathAliases: [], configFiles: readConfigFiles(root) }),
    render: (policy, { configFiles }) => ({
      files: renderFiles(policy, configFiles),
      inexpressible: policy.ruleSets.flatMap(({ layers }) =>
        layers.filter(({ isolated }) => isolated).map(({ name }) => `layer "${name}": isolated`),
      ),
      wiringHint: `Set "loadsBoundaries": true in ${LINTER_CONFIG}`,
    }),
    importRules: async () =>
      Promise.resolve({ ruleSet: { source: LINTER_CONFIG, layers: [], exceptions: [] }, untranslated: [] }),
    verify: async (root, policy) => {
      const config = JSON.parse(readFileSync(join(root, LINTER_CONFIG), "utf8")) as ImaginaryLinterConfig;
      if (!config.loadsBoundaries) return Promise.resolve({ state: "notWired", relPaths: [LINTER_CONFIG] });
      const stale = adapter
        .render(policy, adapter.readRenderFacts(root))
        .files.filter(({ relPath, content }) => readIfPresent(root, relPath) !== content);
      if (stale.length > 0) return { state: "stale", relPaths: stale.map(({ relPath }) => relPath) };
      if (config.boundariesOffIn.length > 0) {
        return { state: "overridden", relPaths: [...config.boundariesOffIn].sort() };
      }
      return { state: "inSync" };
    },
  };
  return adapter;
}

function readIfPresent(root: string, relPath: string): string | undefined {
  const path = join(root, relPath);
  return existsSync(path) ? readFileSync(path, "utf8") : undefined;
}

export const separateFileLinter = createImaginaryLinter({
  id: "imaginary-separate",
  readConfigFiles: () => [],
  renderFiles: (policy) => [{ relPath: GENERATED_FILE, content: `${JSON.stringify(policy, null, 2)}\n` }],
});

export const sharedFileLinter = createImaginaryLinter({
  id: "imaginary-shared",
  readConfigFiles: (root) =>
    globSync(`**/${SHARED_FILE}`, { cwd: root })
      .sort()
      .map((relPath) => ({ relPath, content: readFileSync(join(root, relPath), "utf8") })),
  renderFiles: (policy, configFiles) => {
    const contents = new Map(
      configFiles
        .filter(({ content }) => GENERATED_SECTION.test(content))
        .map(({ relPath, content }) => [relPath, content.replace(GENERATED_SECTION, "")]),
    );
    for (const { paths, mayDependOn } of policy.ruleSets.flatMap(({ layers }) => layers)) {
      const dependencies = mayDependOn.map(({ layer }) => `depends-on ${layer}\n`).join("");
      for (const glob of paths) {
        const relPath = glob.replace(/\*\*$/, SHARED_FILE);
        const handWritten =
          contents.get(relPath) ?? configFiles.find((file) => file.relPath === relPath)?.content ?? "";
        const content = `${handWritten}# boundaries:begin\n${dependencies}# boundaries:end\n`;
        renderedSharedRules.set(content, policy);
        contents.set(relPath, content);
      }
    }
    return [...contents].sort(([a], [b]) => (a < b ? -1 : 1)).map(([relPath, content]) => ({ relPath, content }));
  },
});

function createImaginaryProject(config: Partial<ImaginaryLinterConfig>): TemporaryBoundaryProject {
  const content = JSON.stringify({ loadsBoundaries: true, boundariesOffIn: [], ...config });
  return createTemporaryBoundaryProject([{ relPath: LINTER_CONFIG, content }]);
}

/** An imaginary linter enforces the policy its rendered files carry, and nothing without them. */
function imaginaryLinterHarness(
  adapter: BoundaryLinterAdapter,
  readEnforcedPolicy: (root: string) => BoundaryPolicy | undefined,
): BoundaryLinterContractHarness {
  return {
    adapter,
    reportsImport: async ({ root }, edge) => {
      const policy = readEnforcedPolicy(root);
      return Promise.resolve(policy !== undefined && compileBoundaryPolicy(policy).judge(edge).kind === "forbidden");
    },
    createProject: () => createImaginaryProject({}),
    createUnwiredProject: () => ({
      project: createImaginaryProject({ loadsBoundaries: false }),
      relPaths: [LINTER_CONFIG],
    }),
    createProjectWithoutLinter: () => createTemporaryBoundaryProject([]),
    createOverriddenProject: () => ({
      project: createImaginaryProject({ boundariesOffIn: ["src/billing"] }),
      relPaths: ["src/billing"],
    }),
    createInexpressibleCase: () => ({
      project: createImaginaryProject({}),
      policy: boundaryPolicyOf({ name: "domains", paths: ["src/domains/**"], isolated: true, mayDependOn: [] }),
      ruleName: "domains",
    }),
  };
}

export const separateFileHarness = imaginaryLinterHarness(separateFileLinter, (root) => {
  const content = readIfPresent(root, GENERATED_FILE);
  return content === undefined ? undefined : (JSON.parse(content) as BoundaryPolicy);
});

export const sharedFileHarness: BoundaryLinterContractHarness = {
  ...imaginaryLinterHarness(sharedFileLinter, (root) =>
    globSync(`**/${SHARED_FILE}`, { cwd: root })
      .map((relPath) => renderedSharedRules.get(readFileSync(join(root, relPath), "utf8")))
      .find((policy) => policy !== undefined),
  ),
  sharedFile: {
    relPath: `src/billing/${SHARED_FILE}`,
    handWritten: "owner: payments team\n",
    policyWithoutRules: boundaryPolicyOf(
      ...CONTRACT_POLICY.ruleSets[0].layers
        .filter(({ name }) => name === "orders")
        .map((layer) => ({ ...layer, mayDependOn: [] })),
    ),
    editGeneratedPart: (content) => content.replace("# boundaries:end\n", "depends-on orders\n# boundaries:end\n"),
  },
};
