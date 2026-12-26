/**
 * `tea-rags boundaries import | sync | check` (bd tea-rags-mcp-r8hme.55.9): the
 * layers declared in `.tea-rags/boundaries.yml` against the project's linter and
 * code. The use cases are `BoundaryLinterOps` and the architecture report; this
 * module opens the index only when a subcommand needs it.
 */

import type { Argv, CommandModule } from "yargs";

import { assertRegistryEnvValueParses } from "../../bootstrap/config/index.js";
import type { AppContext } from "../../bootstrap/factory.js";
import { BoundaryLinterOps, resolveBaseIndexEntry, resolveProjectEnv } from "../../core/api/index.js";
import { prepareCallProjectEnv } from "../call/project-env.js";
import { flushed, routeConsoleToStderr } from "../call/stdio.js";
import { formatCliError } from "../cli-error-output.js";
import {
  boundaryCheckExitCode,
  boundaryFailureOf,
  checkDeclaredCode,
  NOT_INDEXED,
  type BoundaryCheck,
  type BoundaryCodeCheck,
  type BoundaryCodeReader,
} from "./boundaries-check.js";
import {
  formatBoundaryCheck,
  formatBoundaryDraft,
  formatBoundarySync,
  formatNothingDeclared,
} from "./boundaries-format.js";
import { canonicalRoot } from "./init.js";
import { createCollectionRegistry } from "./project.js";

type CountPermissionUses = NonNullable<
  NonNullable<Parameters<BoundaryLinterOps["importDraft"]>[2]>["countPermissionUses"]
>;

/** The index of one project, open until `close`. */
export interface BoundaryGraphSession extends BoundaryCodeReader {
  countPermissionUses: CountPermissionUses;
  close: () => Promise<void>;
}

export interface BoundariesCommandDeps {
  linters: Pick<BoundaryLinterOps, "importDraft" | "sync" | "checkLinters">;
  /** `undefined` when the project has no index. */
  openGraph: (root: string) => Promise<BoundaryGraphSession | undefined>;
  out: (text: string) => void;
  errOut: (text: string) => void;
}

const productionDeps = (): BoundariesCommandDeps => ({
  linters: new BoundaryLinterOps(),
  openGraph: openBoundaryGraph,
  out: (text) => process.stdout.write(text),
  errOut: (text) => process.stderr.write(text),
});

async function openBoundaryGraph(root: string): Promise<BoundaryGraphSession | undefined> {
  const registry = createCollectionRegistry();
  if (resolveBaseIndexEntry(registry, root) === null) return undefined;
  await prepareCallProjectEnv({ path: root }, resolveBaseIndexEntry, {
    registry,
    resolveEnv: (entry, env) => resolveProjectEnv(entry, env, "rebuild").overlay,
    guard: { validateEnvValue: assertRegistryEnvValueParses, notice: (text) => process.stderr.write(`${text}\n`) },
  });
  const { parseAppConfig } = await import("../../bootstrap/config/index.js");
  const { createAppContext } = await import("../../bootstrap/factory.js");
  const { app, boundaryGraph, cleanup }: AppContext = await createAppContext(parseAppConfig());
  return {
    getArchitectureReport: async (request) => app.getArchitectureReport(request),
    listProductionLanguages: async () => boundaryGraph?.listProductionLanguages({ path: root }),
    countPermissionUses: async (ruleSet) => boundaryGraph?.countBoundaryPermissionUses({ path: root }, ruleSet),
    close: async () => cleanup?.(),
  };
}

/** 0 written, 1 refused or failed. */
export async function runBoundariesImport(
  { root, linter, force }: { root: string; linter?: string; force?: boolean },
  deps: BoundariesCommandDeps,
): Promise<number> {
  /** The counts only annotate the draft, so a broken index costs the counts and not the draft. */
  const countPermissionUses: CountPermissionUses = async (ruleSet) => {
    let graph: BoundaryGraphSession | undefined;
    try {
      graph = await deps.openGraph(root);
      return await graph?.countPermissionUses(ruleSet);
    } catch (error) {
      deps.errOut(`The index could not be read, so usage is not counted. ${boundaryFailureOf(error).reason}\n`);
      return undefined;
    } finally {
      await graph?.close();
    }
  };
  try {
    deps.out(formatBoundaryDraft(await deps.linters.importDraft(root, linter, { force, countPermissionUses })));
    return 0;
  } catch (error) {
    deps.errOut(formatCliError(error));
    return 1;
  }
}

/** 0 done or nothing declared, 1 failed. */
export async function runBoundariesSync({ root }: { root: string }, deps: BoundariesCommandDeps): Promise<number> {
  try {
    const synced = await deps.linters.sync(root);
    deps.out(synced === undefined ? formatNothingDeclared(root) : formatBoundarySync(synced));
    return 0;
  } catch (error) {
    deps.errOut(formatCliError(error));
    return 1;
  }
}

/** See `boundaryCheckExitCode` for the codes. */
export async function runBoundariesCheck(
  { root, lintersOnly, json }: { root: string; lintersOnly?: boolean; json?: boolean },
  deps: BoundariesCommandDeps,
): Promise<number> {
  const check: BoundaryCheck = { root, declared: true, linters: [], code: { state: "skipped" } };
  try {
    const linters = await deps.linters.checkLinters(root);
    if (linters === undefined) check.declared = false;
    else check.linters = linters;
  } catch (error) {
    check.failure = boundaryFailureOf(error);
    if (!json) deps.errOut(formatCliError(error));
  }
  if (check.declared && !check.failure && !lintersOnly) check.code = await checkCode(root, deps);

  const exitCode = boundaryCheckExitCode(check);
  if (json) deps.out(`${JSON.stringify({ ...check, exitCode }, null, 2)}\n`);
  else if (!check.declared) deps.out(formatNothingDeclared(root));
  else if (!check.failure) deps.out(formatBoundaryCheck(check));
  return exitCode;
}

async function checkCode(root: string, deps: BoundariesCommandDeps): Promise<BoundaryCodeCheck> {
  let graph: BoundaryGraphSession | undefined;
  try {
    graph = await deps.openGraph(root);
    return graph ? await checkDeclaredCode(root, graph) : NOT_INDEXED;
  } catch (error) {
    return { state: "failed", ...boundaryFailureOf(error) };
  } finally {
    await graph?.close();
  }
}

interface BoundariesTargetArgs {
  path?: string;
  project?: string;
}

const withTarget = (yargs: Argv): Argv =>
  yargs
    .positional("path", { type: "string", describe: "Project root (default: current directory)" })
    .option("project", { type: "string", describe: "Registered project alias instead of a path" })
    .conflicts("project", "path");

/** Runs one subcommand on the addressed root and exits with its code: an open index would keep the process alive. */
async function exitWith(
  { path, project }: BoundariesTargetArgs,
  run: (root: string, deps: BoundariesCommandDeps) => Promise<number>,
  unknownAliasCode: number,
): Promise<void> {
  const restoreConsole = routeConsoleToStderr();
  let exitCode: number;
  try {
    const root =
      project === undefined
        ? canonicalRoot(path ?? process.cwd())
        : createCollectionRegistry().findByName(project)?.path;
    if (root === undefined) {
      process.stderr.write(`tea-rags boundaries failed: '${project}' is not registered\n`);
      exitCode = unknownAliasCode;
    } else {
      exitCode = await run(root, productionDeps());
    }
  } finally {
    restoreConsole();
  }
  await flushed(process.stdout);
  await flushed(process.stderr);
  process.exit(exitCode);
}

const RUNS_LINTER_CONFIG = "Runs the linter's config, which is the project's own code.";

const importCommand: CommandModule<object, BoundariesTargetArgs & { linter?: string; force?: boolean }> = {
  command: "import [path]",
  describe: `Draft .tea-rags/boundaries.draft.yml from the project's linter rules. ${RUNS_LINTER_CONFIG}`,
  builder: (yargs) =>
    withTarget(yargs)
      .option("linter", { type: "string", describe: "Linter to read (default: the only one configured)" })
      .option("force", { type: "boolean", default: false, describe: "Overwrite an existing draft" })
      .epilog("boundaries.yml is never touched. Exit codes: 0 written; 1 refused or failed."),
  handler: async ({ linter, force, ...target }) =>
    exitWith(target, async (root, deps) => runBoundariesImport({ root, linter, force }, deps), 1),
};

const syncCommand: CommandModule<object, BoundariesTargetArgs> = {
  command: "sync [path]",
  describe: `Write the linter's rule file from .tea-rags/boundaries.yml. ${RUNS_LINTER_CONFIG}`,
  builder: (yargs) =>
    withTarget(yargs).epilog(
      "The linter's own config is never edited. Exit codes: 0 done or nothing declared; 1 failed.",
    ),
  handler: async (target) => exitWith(target, async (root, deps) => runBoundariesSync({ root }, deps), 1),
};

const checkCommand: CommandModule<object, BoundariesTargetArgs & { lintersOnly?: boolean; json?: boolean }> = {
  command: "check [path]",
  describe: `Check code and linter against .tea-rags/boundaries.yml. ${RUNS_LINTER_CONFIG}`,
  builder: (yargs) =>
    withTarget(yargs)
      .option("linters-only", { type: "boolean", default: false, describe: "Skip the code; needs no index" })
      .option("json", { type: "boolean", default: false, describe: "Print the result as JSON" })
      .epilog(
        "Exit codes: 0 all agrees, or nothing is declared; 1 a violation, or a linter that is not in sync; " +
          "2 a part of the check could not run.",
      ),
  handler: async ({ lintersOnly, json, ...target }) =>
    exitWith(target, async (root, deps) => runBoundariesCheck({ root, lintersOnly, json }, deps), 2),
};

export const boundariesCommand: CommandModule = {
  command: "boundaries",
  describe: "Import, sync or check the layers declared in .tea-rags/boundaries.yml",
  builder: (yargs) =>
    yargs
      .command(importCommand)
      .command(syncCommand)
      .command(checkCommand)
      .demandCommand(1, "Specify a subcommand: import, sync or check."),
  handler: () => {
    // Unreachable: demandCommand rejects a call without a subcommand.
  },
};
