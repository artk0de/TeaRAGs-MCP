import { homedir } from "node:os";
import { join, resolve } from "node:path";

import type { CommandModule } from "yargs";

import { resolveRegistryEnvCodeDefaults } from "../../bootstrap/config/index.js";
import type { AppContext } from "../../bootstrap/factory.js";
import {
  calibrationAccuracy,
  collectionHoldsCodegraphData,
  CollectionRegistry,
  pickRegistryEnvSeed,
  ProjectConfigDir,
  resolveBaseIndexEntry,
  resolveChildCollectionEnv,
  resolveCollection,
  resolveDomainEnvCodeDefaults,
  resolveProjectEnv,
  type RegistryLookup,
  type ResidualCalibrationReport,
} from "../../core/api/index.js";
import { formatResidualThresholds } from "../index-progress/status-format.js";
import { applyProjectDefaults } from "../registry-resolver.js";

export interface ResolveResidualArgs {
  path?: string;
  project?: string;
  model: string;
  /** Re-apply stored verdicts without asking the model. */
  "cache-only"?: boolean;
  /** Ask the model over the static site sample and score it instead of running the pass. */
  calibrate?: boolean;
  json?: boolean;
  /** Raw `--collection` selector (yargs); the handler resolves it into `collectionName`. */
  collection?: string;
  /** The resolved sub-collection to run on (bd tea-rags-mcp-bp46g.10); omitted → the path's own. */
  collectionName?: string;
}

type ResolveFn = AppContext["resolveCodegraphResidual"];
type ResidualReport = Awaited<ReturnType<ResolveFn>>;

export interface ResolveResidualDeps {
  createContext: () => Promise<
    Pick<AppContext, "resolveCodegraphResidual" | "cleanup"> & Partial<Pick<AppContext, "calibrateCodegraphResidual">>
  >;
  write: (text: string) => void;
  /** Progress line sink (stderr); omitted in JSON mode. */
  progress?: (text: string) => void;
}

export function formatResidualReport(report: ResidualReport): string {
  const head =
    report.outcome === "skipped"
      ? `Residual resolution (${report.mode}): skipped — ${report.reason ?? "no reason given"}\n`
      : `Residual resolution (${report.mode}): completed${report.reason ? ` — ${report.reason}` : ""}\n`;
  return (
    `${head}  sites:            ${report.sites}\n` +
    `  menu overflow:    ${report.menuOverflow}\n` +
    `  menu too small:   ${report.menuTooSmall}\n` +
    `  cache hits:       ${report.cacheHits} (+${report.groupCacheHits} group questions)\n` +
    `  groups:           ${report.groups}\n` +
    `  asked:            ${report.asked}\n` +
    `  answered:         ${report.answered}\n` +
    `  too long:         ${report.tooLong}\n` +
    `  failed groups:    ${report.failedGroups}\n` +
    `  aborted groups:   ${report.abortedGroups}\n` +
    `  requeued groups:  ${report.requeuedGroups}\n` +
    `  below threshold:  ${report.belowThreshold}\n` +
    `  sites edged:      ${report.sitesEdged}\n` +
    `  external (model): ${report.externalByModel}\n` +
    `  attribute (model): ${report.attributeByModel}, external by propagation: ${report.externalByPropagation}\n` +
    `  receiver groups:  ${report.receiverGroups} (${report.receiverGroupSites} sites)\n` +
    `  edged by group:   ${report.sitesEdgedByVerdict} by verdict, ${report.sitesEdgedByPropagation} by propagation (${report.propagationConflicts} conflicts)\n` +
    `  fan-out:          ${report.fanoutGroups} groups, ${report.fanoutEdges} edges\n` +
    `  tournaments:      ${report.tournamentGroups} groups, ${report.tournamentRounds} rounds, ${report.tournamentQuestions} questions, ${report.groupsSkippedByBudget} skipped by budget; ${report.namePriorGroups} opened by name, ${report.earlyAcceptedGroups} accepted on block 1\n` +
    `  confirm stage:    ${report.confirmQuestions} questions, ${report.confirmAccepted} accepted\n` +
    `  windowed groups:  ${report.windowedGroups}\n` +
    `${
      report.thresholds === undefined
        ? ""
        : formatResidualThresholds(report.thresholds)
            .map((line) => `  ${line}\n`)
            .join("")
    }` +
    `  requests:         ${report.requests} (at most ${report.maxQuestionsPerRequest} questions), latency p50 ${report.requestLatencyP50Ms} ms / p95 ${report.requestLatencyP95Ms} ms, peak in flight ${report.peakInFlight}\n` +
    `  edges applied:    ${report.edgesApplied}\n` +
    `  derived metrics:  ${report.derived}\n` +
    `  time (ms):        read ${report.durations.readMs}, ask ${report.durations.askMs}, apply ${report.durations.applyMs} (recompute ${report.durations.recomputeMs}), total ${report.durations.totalMs}\n`
  );
}

const CALIBRATION_CUTS = [0.5, 0.7];

export function formatCalibrationReport(report: ResidualCalibrationReport): string {
  const head = `Residual calibration: ${report.outcome}${report.reason ? ` — ${report.reason}` : ""}\n`;
  const accuracy = calibrationAccuracy(report.records, CALIBRATION_CUTS);
  const strata = (["fullMenu", "block1", "external"] as const).map((stratum) => {
    const { answered, cuts } = accuracy[stratum];
    const at = cuts
      .map((c) => `p>=${c.p}: ${c.correct}/${c.n} = ${c.accuracy === null ? "n/a" : c.accuracy.toFixed(3)}`)
      .join("; ");
    return `  ${`${stratum}:`.padEnd(10)} ${report.strata[stratum]} questions, ${answered} answered; ${at}\n`;
  });
  const counts = `asked ${report.asked}, answered ${report.answered}, failed requests ${report.failedRequests}`;
  return `${head}  sample rows:      ${report.sampleRows}\n  cache hits:       ${report.cacheHits}, ${counts}\n${strata.join("")}`;
}

async function runCalibration(
  path: string,
  args: ResolveResidualArgs,
  ctx: Awaited<ReturnType<ResolveResidualDeps["createContext"]>>,
  deps: ResolveResidualDeps,
): Promise<number> {
  if (!ctx.calibrateCodegraphResidual) throw new Error("residual calibration is not available in this context");
  const report = await ctx.calibrateCodegraphResidual(path, args.model, {
    ...(args.collectionName !== undefined ? { collectionName: args.collectionName } : {}),
    ...(args.json || !deps.progress ? {} : { onProgress: (p) => deps.progress?.(`\r${p.message}`) }),
  });
  if (!args.json) deps.progress?.("\n");
  const accuracy = calibrationAccuracy(report.records, CALIBRATION_CUTS);
  deps.write(args.json ? `${JSON.stringify({ ...report, accuracy }, null, 2)}\n` : formatCalibrationReport(report));
  return report.outcome === "completed" ? 0 : 1;
}

/** Exit code: 0 when the pass (or calibration) completed, 1 when it was skipped. */
export async function runResolveCodegraphResidual(
  args: ResolveResidualArgs,
  deps: ResolveResidualDeps,
): Promise<number> {
  const path = resolve(args.path ?? process.cwd());
  const ctx = await deps.createContext();
  try {
    if (args.calibrate) return await runCalibration(path, args, ctx, deps);
    const report = await ctx.resolveCodegraphResidual(path, args.model, {
      mode: args["cache-only"] ? "cacheOnly" : "ask",
      ...(args.collectionName !== undefined ? { collectionName: args.collectionName } : {}),
      ...(args.json || !deps.progress ? {} : { onProgress: (p) => deps.progress?.(`\r${p.message}`) }),
    });
    if (!args.json) deps.progress?.("\n");
    deps.write(args.json ? `${JSON.stringify(report, null, 2)}\n` : formatResidualReport(report));
    return report.outcome === "completed" ? 0 : 1;
  } finally {
    await ctx.cleanup?.();
  }
}

/** The project-config surface a residual target reads: the parent's env and its declarations. */
type ResidualProjectConfig = Pick<ProjectConfigDir, "readEnv" | "readCollections">;

/** The collection a residual pass runs on and the env overlay its process starts from. */
export interface ResidualTarget {
  /** The resolved sub-collection; undefined → the collection the path resolves to. */
  collectionName?: string;
  overlay: Record<string, string>;
}

/**
 * Resolve `--collection` and the env the pass runs under (bd tea-rags-mcp-bp46g.10).
 * The selector is read against the path's base index entry (a worktree reads
 * its repository's) by `resolveCollection`, the rule every `project + collection`
 * reader shares (`ExploreOps#subCollectionOf`); a child's env is its effective
 * one — parent stamp + project config + its declaration — as its index run uses.
 */
export function resolveResidualTarget(
  registry: RegistryLookup,
  target: { project?: string; path: string; collection?: string },
  ambient: Record<string, string | undefined>,
  projectConfigOf: (root: string) => ResidualProjectConfig,
): ResidualTarget {
  const { project, path, collection } = target;
  const projectOverlay = (): Record<string, string> =>
    resolveProjectEnv(pickRegistryEnvSeed(registry, { project, path }), ambient, "rebuild").overlay;
  if (collection === undefined) return { overlay: projectOverlay() };

  const parent = project !== undefined ? registry.findByName(project) : resolveBaseIndexEntry(registry, path);
  const { collectionName } = resolveCollection(registry, { collection, path: parent?.path ?? path });
  if (!parent) return { collectionName, overlay: projectOverlay() };
  const child = registry.get?.(collectionName);
  if (child?.parent !== parent.collectionName) return { collectionName, overlay: projectOverlay() };

  const projectConfig = projectConfigOf(parent.path);
  const declaration = projectConfig.readCollections().collections.find((d) => d.name === child.childName);
  const { overlay } = resolveChildCollectionEnv({
    child,
    ...(declaration ? { collectionType: declaration.type } : {}),
    declarationEnv: declaration?.env ?? {},
    parentProjectConfig: projectConfig.readEnv(),
    parentStamp: parent,
    ambient,
    mode: "rebuild",
  });
  return { collectionName, overlay };
}

/**
 * Seed this process's env from the target's registry entry (the child's
 * effective env under `--collection`); the ambient env wins. Returns the
 * resolved sub-collection, if any.
 */
function applyRegistryEnv(
  project: string | undefined,
  path: string,
  collection: string | undefined,
): string | undefined {
  const dataDir = process.env.TEA_RAGS_DATA_DIR ?? join(homedir(), ".tea-rags");
  const registry = new CollectionRegistry(dataDir, {
    envCodeDefaults: () => resolveRegistryEnvCodeDefaults(resolveDomainEnvCodeDefaults()),
    codegraphDataProbe: collectionHoldsCodegraphData,
  });
  const target = resolveResidualTarget(
    registry,
    { project, path, collection },
    process.env,
    (root) => new ProjectConfigDir(root),
  );
  for (const [key, value] of Object.entries(target.overlay)) {
    if (process.env[key] === undefined) process.env[key] = value;
  }
  return target.collectionName;
}

export const resolveCodegraphResidualCommand: CommandModule<object, ResolveResidualArgs> = {
  command: "resolve-codegraph-residual",
  describe:
    "Ask a model about the call sites codegraph left ambiguous or dynamic in the current index, " +
    "and add its confident answers as model edges. Cached verdicts are reused.",
  builder: (y) =>
    y
      .option("model", {
        type: "string",
        demandOption: true,
        choices: ["kev"] as const,
        describe: "Residual model (needs CODEGRAPH_RESIDUAL_KEV_URL or CODEGRAPH_RESIDUAL_KEV_SESSION_URL).",
      })
      .option("cache-only", {
        type: "boolean",
        default: false,
        describe: "Re-apply stored verdicts without contacting the model.",
      })
      .option("calibrate", {
        type: "boolean",
        default: false,
        describe:
          "Ask the model over a sample of statically resolved sites and print its accuracy per stratum " +
          "(no edges are written).",
      })
      .option("project", { alias: "p", type: "string", describe: "Registered project alias." })
      .option("path", { type: "string", describe: "Project directory (default: current directory)." })
      .option("collection", {
        type: "string",
        describe: "Declared sub-collection to run on (`main` = the project's own); runs with its effective env.",
      })
      .option("json", { type: "boolean", default: false, describe: "Print the report as JSON." }),
  handler: async (argv) => {
    const resolved = applyProjectDefaults(argv);
    const path = resolve(resolved.path ?? process.cwd());
    const collectionName = applyRegistryEnv(argv.project, path, argv.collection);
    const code = await runResolveCodegraphResidual(
      {
        path,
        model: argv.model,
        ...(collectionName !== undefined ? { collectionName } : {}),
        "cache-only": Boolean(argv["cache-only"]),
        calibrate: Boolean(argv.calibrate),
        json: Boolean(argv.json),
      },
      {
        createContext: async () => {
          const { parseAppConfig } = await import("../../bootstrap/config/index.js");
          const { createAppContext } = await import("../../bootstrap/factory.js");
          return createAppContext(parseAppConfig());
        },
        write: (text) => process.stdout.write(text),
        progress: (text) => process.stderr.write(text),
      },
    );
    process.exit(code);
  },
};
