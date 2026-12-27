/**
 * `tea-rags init [path] [--project <alias>] [--force] [--json]` (bd
 * tea-rags-mcp-fl2q.1.6, spec §5): writes `<root>/.tea-rags/` from the
 * project's registry stamp (or the effective env when it is not registered).
 * The use case is `ProjectConfigOps#init`; this module composes its node:fs and
 * git effects and renders the result.
 */

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

import type { Argv, CommandModule } from "yargs";

import { resolveRegistryEnvCodeDefaults } from "../../bootstrap/config/index.js";
import { buildEffectiveIndexEnvSnapshot } from "../../bootstrap/effective-index-env-snapshot.js";
import {
  buildGitChildProcessEnv,
  collectionHoldsCodegraphData,
  CollectionRegistry,
  ProjectConfigOps,
  resolveDomainEnvCodeDefaults,
  resolveGitExecutable,
  type ProjectConfigInitDeps,
  type ProjectConfigInitResult,
} from "../../core/api/index.js";
import { createColorizer } from "../infra/color.js";

export interface InitArgs {
  path?: string;
  project?: string;
  force?: boolean;
  json?: boolean;
}

/** Real effects: the user's registry, node:fs, and git in the project root. */
function nodeInitDeps(): ProjectConfigInitDeps {
  const registry = new CollectionRegistry(process.env.TEA_RAGS_DATA_DIR ?? join(homedir(), ".tea-rags"), {
    envCodeDefaults: () => resolveRegistryEnvCodeDefaults(resolveDomainEnvCodeDefaults()),
    codegraphDataProbe: collectionHoldsCodegraphData,
  });
  return {
    registry,
    snapshotEnv: () => ({ ...buildEffectiveIndexEnvSnapshot({}, "tea-rags-init") }),
    fs: {
      exists: (p) => existsSync(p),
      read: (p) => (existsSync(p) ? readFileSync(p, "utf-8") : null),
      write: (p, text) => {
        writeFileSync(p, text, "utf-8");
      },
      mkdir: (p) => {
        mkdirSync(p, { recursive: true });
      },
      move: (from, to) => {
        renameSync(from, to);
      },
    },
    git: {
      isTracked: (root, rel) => {
        try {
          execFileSync(resolveGitExecutable(), ["ls-files", "--error-unmatch", "--", rel], {
            cwd: root,
            env: buildGitChildProcessEnv(),
            stdio: "ignore",
          });
          return true;
        } catch {
          return false;
        }
      },
      mv: (root, from, to) => {
        execFileSync(resolveGitExecutable(), ["mv", "--", from, to], {
          cwd: root,
          env: buildGitChildProcessEnv(),
          stdio: "ignore",
        });
      },
    },
  };
}

/** The registry stores canonical paths; a path that does not exist yet keeps its resolved spelling. */
export function canonicalRoot(path: string): string {
  const absolute = resolve(path);
  try {
    return realpathSync(absolute);
  } catch {
    return absolute;
  }
}

function formatInitResult(root: string, result: ProjectConfigInitResult): string {
  const c = createColorizer();
  const lines = [`${c.ok("tea-rags init")} ${root}`];
  for (const path of result.written) lines.push(`  written ${path}`);
  for (const { from, to } of result.moved) lines.push(`  moved ${from} -> ${to}`);
  for (const { path, reason } of result.skipped) lines.push(`  ${c.dim(`skipped ${path} (${reason})`)}`);
  if (result.declaredCollections.length > 0) lines.push(`  collections: ${result.declaredCollections.join(", ")}`);
  for (const line of result.gitignoreLines) lines.push(`  .gitignore += ${line}`);
  return `${lines.join("\n")}\n`;
}

/** Runs the init and returns the exit code: 0 done, 1 unknown alias. */
export function runInit(args: InitArgs, deps: ProjectConfigInitDeps = nodeInitDeps()): number {
  let root: string;
  if (args.project !== undefined) {
    const entry = deps.registry.findByName(args.project);
    if (!entry) {
      process.stderr.write(`tea-rags init failed: '${args.project}' was not registered\n`);
      return 1;
    }
    root = entry.path;
  } else {
    root = canonicalRoot(args.path ?? process.cwd());
  }

  const result = new ProjectConfigOps(deps).init(root, { force: args.force });
  process.stdout.write(
    args.json ? `${JSON.stringify({ root, ...result }, null, 2)}\n` : formatInitResult(root, result),
  );
  return 0;
}

export const initCommand: CommandModule = {
  command: "init [path]",
  describe: `Write the project config dir .tea-rags/ (config.yml, config.local.yml, collections.yml) from the registry stamp`,
  builder: (yargs: Argv) =>
    yargs
      .positional("path", { type: "string", describe: "Project root (default: current directory)" })
      .option("project", { type: "string", describe: "Registered project alias instead of a path" })
      .option("force", { type: "boolean", default: false, describe: "Overwrite existing config files" })
      .option("json", { type: "boolean", default: false, describe: "Print the result as JSON" })
      .conflicts("project", "path"),
  handler: (argv) => {
    const args = argv as unknown as InitArgs;
    const code = runInit({ path: args.path, project: args.project, force: args.force, json: args.json });
    if (code !== 0) process.exit(code);
  },
};
