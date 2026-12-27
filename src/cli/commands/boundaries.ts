/**
 * `tea-rags boundaries import | sync | check` (bd tea-rags-mcp-r8hme.55.9): the
 * layers declared in `.tea-rags/boundaries.yml` against the project's linter and
 * code. The use cases are `BoundaryLinterOps` and the architecture report; this
 * module opens the index only when a subcommand needs it.
 */

import { writeSync } from "node:fs";

import type { Argv, CommandModule } from "yargs";
import { hideBin, Parser } from "yargs/helpers";

import { assertRegistryEnvValueParses } from "../../bootstrap/config/index.js";
import type { AppContext } from "../../bootstrap/factory.js";
import {
  BOUNDARY_DRAFT_FILE,
  BoundaryLinterOps,
  describeUnfinishedCodegraph,
  isInGitRepository,
  requireBoundaryDraft,
  resolveBaseIndexEntry,
  resolveBoundaryProjectRoot,
  resolveProjectEnv,
  resolveWorkingTree,
} from "../../core/api/index.js";
import { BoundaryDraftMissingError } from "../../core/api/public/index.js";
import { prepareCallProjectEnv } from "../call/project-env.js";
import { flushed, reserveStdout, routeConsoleToStderr } from "../call/stdio.js";
import { formatCliError, reportCliError } from "../cli-error-output.js";
import {
  boundaryCheckExitCode,
  boundaryFailureOf,
  checkDeclaredCode,
  notIndexed,
  recomputeGraphCommand,
  type BoundaryCheck,
  type BoundaryCheckTarget,
  type BoundaryCodeCheck,
  type BoundaryCodeReader,
  type TreeGraphWait,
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
  openGraph: (root: string, judgedBy?: { draft?: boolean }) => Promise<BoundaryGraphSession | undefined>;
  out: (text: string) => void;
  errOut: (text: string) => void;
  /** Default: `BOUNDARY_TREE_GRAPH_WAIT`. */
  treeGraphWait?: TreeGraphWait;
}

const productionDeps = (out: BoundariesCommandDeps["out"]): BoundariesCommandDeps => ({
  linters: new BoundaryLinterOps(),
  openGraph: openBoundaryGraph,
  out,
  errOut: (text) => process.stderr.write(text),
});

async function openBoundaryGraph(
  root: string,
  { draft }: { draft?: boolean } = {},
): Promise<BoundaryGraphSession | undefined> {
  const registry = createCollectionRegistry();
  const entry = resolveBaseIndexEntry(registry, root);
  // An index that reaches `root` from elsewhere names its files, and reads its declaration, from another directory.
  if (entry === null || canonicalRoot(resolveWorkingTree(registry, { path: root }).root) !== root) return undefined;
  await prepareCallProjectEnv({ path: root }, resolveBaseIndexEntry, {
    registry,
    resolveEnv: (entry, env) => resolveProjectEnv(entry, env, "rebuild").overlay,
    guard: { validateEnvValue: assertRegistryEnvValueParses, notice: (text) => process.stderr.write(`${text}\n`) },
  });
  const { parseAppConfig } = await import("../../bootstrap/config/index.js");
  const { createAppContext } = await import("../../bootstrap/factory.js");
  const { app, boundaryGraph, listFilesMissingFromGraph, findOutdatedGraphLanguages, cleanup }: AppContext =
    await createAppContext(parseAppConfig(), { judgeBoundaryDraft: draft });
  return {
    getArchitectureReport: async (request) => app.getArchitectureReport(request),
    listProductionLanguages: async () => boundaryGraph?.listProductionLanguages({ path: root }),
    readUnfinishedEnrichment: async () => describeUnfinishedCodegraph(await app.getIndexStatus(entry.path)),
    listLayerOwnedLanguages: async () => boundaryGraph?.listLayerOwnedLanguages({ path: root }),
    listChangedCodeFiles: async () => boundaryGraph?.listChangedCodeFiles({ path: root }),
    listLayerFilesMissingFromGraph: async () =>
      (await boundaryGraph?.listLayerFilesMissingFromGraph({ path: root }, async (collectionName, recordedPaths) =>
        listFilesMissingFromGraph(root, collectionName, recordedPaths),
      )) ?? [],
    findOutdatedGraph: async (languages) => {
      const outdated = findOutdatedGraphLanguages(entry.collectionName, languages);
      return outdated && { languages: outdated.languages, command: recomputeGraphCommand(entry, outdated.recompute) };
    },
    isInGitRepository: () => isInGitRepository(root),
    countPermissionUses: async (ruleSet) => boundaryGraph?.countBoundaryPermissionUses({ path: root }, ruleSet),
    close: async () => cleanup?.(),
  };
}

/** A result already in hand outlives a failure to close the index. */
async function closeGraph(graph: BoundaryGraphSession | undefined, deps: BoundariesCommandDeps): Promise<void> {
  try {
    await graph?.close();
  } catch (error) {
    deps.errOut(`The index did not close cleanly. ${boundaryFailureOf(error).reason}\n`);
  }
}

const formatProjectRoot = (root: string): string => `Project root: ${root}\n`;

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
      await closeGraph(graph, deps);
    }
  };
  deps.out(formatProjectRoot(root));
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
  deps.out(formatProjectRoot(root));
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
  { root, draft, lintersOnly, json }: { root: string; draft?: boolean; lintersOnly?: boolean; json?: boolean },
  deps: BoundariesCommandDeps,
): Promise<number> {
  const check: BoundaryCheck = {
    root,
    ...(draft ? { draft, lintersChecked: false } : {}),
    declared: true,
    linters: [],
    code: { state: "skipped" },
  };
  try {
    if (draft) {
      requireBoundaryDraft(root);
    } else {
      const linters = await deps.linters.checkLinters(root);
      if (linters === undefined) check.declared = false;
      else check.linters = linters;
    }
  } catch (error) {
    if (error instanceof BoundaryDraftMissingError) check.declared = false;
    check.failure = boundaryFailureOf(error);
    if (!json) deps.errOut(formatCliError(error));
  }
  if (check.declared && !check.failure && !lintersOnly) check.code = await checkCode(check, deps);

  const exitCode = boundaryCheckExitCode(check);
  if (json) deps.out(`${JSON.stringify({ ...check, exitCode }, null, 2)}\n`);
  else if (check.failure) deps.out(formatProjectRoot(root));
  else if (!check.declared) deps.out(formatNothingDeclared(root));
  else deps.out(formatBoundaryCheck(check));
  return exitCode;
}

async function checkCode(target: BoundaryCheckTarget, deps: BoundariesCommandDeps): Promise<BoundaryCodeCheck> {
  let graph: BoundaryGraphSession | undefined;
  try {
    graph = await deps.openGraph(target.root, { draft: target.draft });
    if (!graph) return notIndexed(target);
    return await checkDeclaredCode(target, graph, deps.treeGraphWait, deps.errOut);
  } catch (error) {
    return { state: "failed", ...boundaryFailureOf(error) };
  } finally {
    await closeGraph(graph, deps);
  }
}

interface BoundariesTargetArgs {
  path?: string;
  project?: string;
  /** Only `check` takes it: a draft marks a project root too. */
  draft?: boolean;
}

const withTarget = (yargs: Argv): Argv =>
  yargs
    .positional("path", { type: "string", describe: "Project root (default: current directory)" })
    .option("project", { type: "string", describe: "Registered project alias instead of a path" })
    .conflicts("project", "path");

interface BoundariesExit {
  /** The exit code when the subcommand could not run at all. */
  failureCode: number;
  /** Stdout is one JSON object, a failure to address the project included. */
  json?: boolean;
}

/** The project the arguments address, or why they address none. */
function addressedRoot({ path, project, draft }: BoundariesTargetArgs): { root: string } | { reason: string } {
  const given = project === undefined ? (path ?? process.cwd()) : createCollectionRegistry().findByName(project)?.path;
  if (given === undefined) return { reason: `'${project}' is not registered` };
  const root = resolveBoundaryProjectRoot(given, { draft });
  return root === undefined ? { reason: `'${given}' does not exist` } : { root };
}

const ENDED_EARLY =
  "The process ended before the command finished: the linter's config calls process.exit, or awaits something that " +
  "never settles. Nothing helps until the config stops doing that";

/**
 * The linter's config is the project's own code: it can call `process.exit(0)`,
 * or await what never settles and let the process run out of work, and either
 * would read as success. Until the returned function is called, the process
 * ends with `failureCode` and says why. Writes are synchronous and go to the
 * file descriptors: nothing asynchronous runs any more, and stdout is reserved.
 */
function failOnEarlyExit(failureCode: number, json: boolean | undefined): () => void {
  const onExit = (): void => {
    process.exitCode = failureCode;
    writeSync(2, `tea-rags boundaries failed: ${ENDED_EARLY}\n`);
    if (json) writeSync(1, formatFailureJson(ENDED_EARLY, failureCode));
  };
  const exitCodeBefore = process.exitCode;
  process.exitCode = failureCode;
  process.once("exit", onExit);
  return () => {
    process.off("exit", onExit);
    process.exitCode = exitCodeBefore;
  };
}

const formatFailureJson = (reason: string, exitCode: number): string =>
  `${JSON.stringify({ failure: { reason }, exitCode }, null, 2)}\n`;

/** Runs one subcommand on the addressed root and exits with its code: an open index would keep the process alive. */
async function exitWith(
  target: BoundariesTargetArgs,
  run: (root: string, deps: BoundariesCommandDeps) => Promise<number>,
  { failureCode, json }: BoundariesExit,
): Promise<void> {
  const restoreConsole = routeConsoleToStderr();
  const stdout = reserveStdout();
  let exitCode = failureCode;
  const disarm = failOnEarlyExit(failureCode, json);
  try {
    const addressed = addressedRoot(target);
    if ("root" in addressed) {
      exitCode = await run(addressed.root, productionDeps(stdout.write));
    } else {
      process.stderr.write(`tea-rags boundaries failed: ${addressed.reason}\n`);
      if (json) stdout.write(formatFailureJson(addressed.reason, exitCode));
    }
  } catch (error) {
    process.stderr.write(formatCliError(error));
    if (json) stdout.write(formatFailureJson(boundaryFailureOf(error).reason, exitCode));
  } finally {
    disarm();
    stdout.restore();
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
    exitWith(target, async (root, deps) => runBoundariesImport({ root, linter, force }, deps), { failureCode: 1 }),
};

const syncCommand: CommandModule<object, BoundariesTargetArgs> = {
  command: "sync [path]",
  describe: `Write the linter's rule file from .tea-rags/boundaries.yml. ${RUNS_LINTER_CONFIG}`,
  builder: (yargs) =>
    withTarget(yargs).epilog(
      "The linter's own config is never edited. Exit codes: 0 done or nothing declared; 1 failed.",
    ),
  handler: async (target) =>
    exitWith(target, async (root, deps) => runBoundariesSync({ root }, deps), { failureCode: 1 }),
};

/** Arguments that fail validation never reach the handler, so `--json` is read in every form yargs takes. */
const isJsonRequested = (argv: string[]): boolean => Parser(hideBin(argv), { boolean: ["json"] }).json === true;

const checkCommand: CommandModule<object, BoundariesTargetArgs & { lintersOnly?: boolean; json?: boolean }> = {
  command: "check [path]",
  describe: `Check code and linter against .tea-rags/boundaries.yml. ${RUNS_LINTER_CONFIG}`,
  builder: (yargs) =>
    withTarget(yargs)
      .option("linters-only", { type: "boolean", default: false, describe: "Skip the code; needs no index" })
      .option("draft", {
        type: "boolean",
        default: false,
        describe: `Judge the code by ${BOUNDARY_DRAFT_FILE} instead; checks no linter`,
      })
      .option("json", { type: "boolean", default: false, describe: "Print the result as JSON" })
      .check(
        ({ draft, lintersOnly }) =>
          !(draft && lintersOnly) ||
          "--draft and --linters-only are mutually exclusive: a draft is not synced to a linter",
      )
      .epilog(
        "Exit codes: 0 all agrees, or nothing is declared; 1 a violation, or a linter that is not in sync; " +
          "2 a part of the check could not run, or --draft found no draft.",
      )
      // Runs before the CLI's own handler, which would exit 1: that code means a violation here.
      .fail((message: string | null, error: Error | undefined) => {
        // A string here is what the `.check` above refused.
        if (error instanceof Error) {
          reportCliError(error);
          return;
        }
        const reason = message ?? "Invalid arguments";
        process.stderr.write(`${reason}\nSee tea-rags boundaries check --help\n`);
        if (isJsonRequested(process.argv)) writeSync(1, formatFailureJson(reason, 2));
        process.exit(2);
      }),
  handler: async ({ lintersOnly, json, ...target }) =>
    exitWith(target, async (root, deps) => runBoundariesCheck({ root, draft: target.draft, lintersOnly, json }, deps), {
      failureCode: 2,
      json,
    }),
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
