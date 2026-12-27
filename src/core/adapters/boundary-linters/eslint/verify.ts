/**
 * Whether the project's own ESLint enforces the current boundaries. Executes the
 * project's config: only for an explicit CLI command.
 */

import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import type { BoundaryLinterVerification } from "../../../contracts/types/boundary-linter.js";
import type { BoundaryPolicy } from "../../../contracts/types/boundary-policy.js";
import { boundaryGlobPattern } from "../../../primitives/boundaries/index.js";
import { ProjectEslintConfigError } from "../errors.js";
import { detectEslintConfig } from "./detect.js";
import { listProjectFiles, loadProjectEslint, type ProjectEslint } from "./project-eslint.js";
import { readEslintRenderFacts } from "./render-facts.js";
import { ESLINT_BOUNDARIES_FILE, renderEslintBoundaries } from "./render.js";
import { isScriptFile } from "./script-files.js";

const BOUNDARIES_RULE = "tea-rags/boundaries";
/** A name no config entry singles out; the file does not exist. */
const PROBE_FILE = "tea-rags-boundaries-probe.js";

/** How the project's config treats the generated rule. */
interface EslintBoundaryEnforcement {
  /** Config files in which no asked file has the rule, not even turned off. */
  configsWithoutRule: readonly string[];
  /** Files where the rule does not fail the lint run; a directory stands for all of its asked files. */
  unenforcedRelPaths: readonly string[];
}

/** What the project's config does with the generated rule on one file. */
interface EslintFileSetting {
  relPath: string;
  hasRule: boolean;
  enforced: boolean;
}

export async function verifyEslintBoundaries(
  root: string,
  policy: BoundaryPolicy,
): Promise<BoundaryLinterVerification> {
  // Judged by bytes: Node caches the generated module, so its loaded form may be an older one.
  const staleRelPaths = renderEslintBoundaries(policy, readEslintRenderFacts(root))
    .files.filter(({ relPath, content }) => readIfPresent(join(root, relPath)) !== content)
    .map(({ relPath }) => relPath);
  const eslint = await loadProjectEslint(root);

  let enforcement: EslintBoundaryEnforcement;
  try {
    enforcement = await probeEnforcement(eslint, policy);
  } catch (error) {
    // A config that fails on the generated file does load it, so the file is at fault, not the wiring.
    if (staleRelPaths.length > 0 && (await isCausedByGeneratedFile(error, eslint.root))) {
      return { state: "stale", relPaths: staleRelPaths };
    }
    // An edit can break the config without the error naming the file that caused it.
    const edited = staleRelPaths.find((relPath) => existsSync(join(eslint.root, relPath)));
    if (edited !== undefined && error instanceof Error) throw new ProjectEslintConfigError(root, edited, error);
    throw error;
  }

  const { configsWithoutRule, unenforcedRelPaths } = enforcement;
  if (configsWithoutRule.length > 0) return { state: "notWired", relPaths: configsWithoutRule };
  if (staleRelPaths.length > 0) return { state: "stale", relPaths: staleRelPaths };
  if (unenforcedRelPaths.length > 0) return { state: "overridden", relPaths: unenforcedRelPaths };
  return { state: "inSync" };
}

/**
 * Asks ESLint about every file a layer owns: a config entry may single out one
 * file or one suffix. Not enforced on a file means that the rule
 * - is absent or `off`;
 * - is `warn`: ESLint then exits with 0, so CI would let a breach through;
 * - has options: the generated rule takes none, and ESLint refuses to lint;
 * - never runs, because no config entry matches the file.
 * A file the project's ESLint ignores is left out: ignoring it is the project's
 * decision. So is a file other than a script that no config entry matches:
 * neither tool judges it. A directory is named when all of its asked files are
 * unenforced, otherwise the files are. A comment in a file that disables the
 * rule is not seen.
 */
async function probeEnforcement(eslint: ProjectEslint, policy: BoundaryPolicy): Promise<EslintBoundaryEnforcement> {
  const detection = detectEslintConfig(eslint.root);
  const rootConfig = detection.state === "absent" ? "eslint.config.js" : detection.configPath;
  const hasRuleByConfig = new Map([[rootConfig, false]]);
  const unenforcedRelPaths: string[] = [];

  for (const [directory, relPaths] of groupLayerFiles(eslint.root, policy)) {
    const settings: EslintFileSetting[] = [];
    for (const relPath of relPaths) {
      const setting = await findFileSetting(eslint, relPath);
      if (setting !== undefined) settings.push(setting);
    }
    if (settings.length === 0) continue;
    // ESLint looks a config file up by directory, so one file answers for the rest.
    const configPath = (await eslint.findConfigPath(settings[0].relPath)) ?? rootConfig;
    hasRuleByConfig.set(
      configPath,
      hasRuleByConfig.get(configPath) === true || settings.some(({ hasRule }) => hasRule),
    );
    const unenforced = settings.filter(({ enforced }) => !enforced);
    if (unenforced.length === settings.length) unenforcedRelPaths.push(directory);
    else unenforcedRelPaths.push(...unenforced.map(({ relPath }) => relPath));
  }

  // Layers may have no linted file yet, which says nothing about the wiring.
  for (const [configPath, hasRule] of hasRuleByConfig) {
    if (hasRule) continue;
    const config = await eslint.resolveConfig(posix.join(posix.dirname(configPath), PROBE_FILE));
    hasRuleByConfig.set(configPath, config?.rules?.[BOUNDARIES_RULE] !== undefined);
  }
  return {
    configsWithoutRule: [...hasRuleByConfig].flatMap(([path, hasRule]) => (hasRule ? [] : [path])).sort(),
    unenforcedRelPaths: unenforcedRelPaths.sort(),
  };
}

/** `undefined` for a file that is left out of the judgement. */
async function findFileSetting(eslint: ProjectEslint, relPath: string): Promise<EslintFileSetting | undefined> {
  try {
    const config = await eslint.resolveConfig(relPath);
    if (config !== undefined) {
      const severity = config.rules?.[BOUNDARIES_RULE]?.[0];
      return { relPath, hasRule: severity !== undefined, enforced: severity === 2 || severity === "error" };
    }
  } catch (error) {
    if (!isRefusedRuleOptions(error)) throw error;
    return { relPath, hasRule: true, enforced: false };
  }
  if (!isScriptFile(relPath) || !(await eslint.isUnmatched(relPath))) return undefined;
  return { relPath, hasRule: false, enforced: false };
}

/** ESLint validates options while it resolves a config, and names the rule in the error. */
function isRefusedRuleOptions(error: unknown): boolean {
  return error instanceof Error && new RegExp(`Key "${BOUNDARIES_RULE}":\\s+Value `).test(error.message);
}

/** The files some layer holds, by directory. */
function groupLayerFiles(root: string, { ruleSets }: BoundaryPolicy): Map<string, string[]> {
  const layerGlobs = ruleSets.flatMap(({ root: ruleSetRoot, layers }) =>
    layers.flatMap(({ paths }) =>
      paths.map((glob) => ({
        prefix: ruleSetRoot === undefined ? "" : `${ruleSetRoot}/`,
        pattern: new RegExp(boundaryGlobPattern(glob)),
      })),
    ),
  );
  const filesByDirectory = new Map<string, string[]>();
  for (const relPath of listProjectFiles(root)) {
    if (!layerGlobs.some(({ prefix, pattern }) => relPath.startsWith(prefix) && pattern.test(relPath))) continue;
    const directory = posix.dirname(relPath);
    const relPaths = filesByDirectory.get(directory);
    if (relPaths === undefined) filesByDirectory.set(directory, [relPath]);
    else relPaths.push(relPath);
  }
  return filesByDirectory;
}

/** Whether loading the config failed because the generated file is missing, or was broken by an edit. */
async function isCausedByGeneratedFile(error: unknown, realRoot: string): Promise<boolean> {
  if (!(error instanceof Error)) return false;
  const generatedPath = join(realRoot, ESLINT_BOUNDARIES_FILE);
  const { code, url } = error as Error & { code?: unknown; url?: unknown };
  if (!existsSync(generatedPath)) {
    if (code === "ERR_MODULE_NOT_FOUND") return typeof url === "string" && fileURLToPath(url) === generatedPath;
    // `require` reports only the specifier, on the first line; the requiring files follow.
    return code === "MODULE_NOT_FOUND" && error.message.split("\n")[0].includes(ESLINT_BOUNDARIES_FILE);
  }
  if (`${error.message}\n${error.stack ?? ""}`.replaceAll("\\", "/").includes(ESLINT_BOUNDARIES_FILE)) return true;
  // Node does not say which module failed to parse.
  return error.name === "SyntaxError" && (await findSyntaxError(generatedPath)).includes(error.message);
}

/** What Node says about a file it cannot parse, "" when it can. Runs nothing in the file. */
async function findSyntaxError(path: string): Promise<string> {
  try {
    await promisify(execFile)(process.execPath, ["--check", path]);
    return "";
  } catch (error) {
    return error instanceof Error ? error.message : "";
  }
}

function readIfPresent(path: string): string | undefined {
  return existsSync(path) ? readFileSync(path, "utf8") : undefined;
}
