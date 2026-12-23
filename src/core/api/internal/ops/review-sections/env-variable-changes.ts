/**
 * Env variable verdicts of the `docReferences` review section (bd
 * tea-rags-mcp-rgogz): the names the change starts reading that no live doc
 * mentions and no env sample declares in the working tree, and what an env name
 * an edited doc cites resolves to there.
 *
 * Both sides come from the walks the review already made
 * (`ReviewChangeEdges.envVariableReads`) laid over the stored inventory: a
 * changed file answers with its own reads, any other file with its indexed
 * ones. The rules — family, platform names, broken vs ignored — are the doc
 * reference trajectory's, so the review and the next index judge alike.
 */
import type {
  CodegraphDocReferenceStore,
  CodegraphEnvVariableStore,
  StoredEnvVariableRead,
} from "../../../../contracts/types/codegraph-storage.js";
import type { TrackedEnvNames } from "../../../../contracts/types/tracked-env-names.js";
import {
  envSampleNamesOf,
  EnvVariableInventory,
  extractEnvVariableMentions,
  isArchiveDoc,
  isChangelogDoc,
  isPlatformEnvName,
  judgeEnvVariableNames,
  readEnvVariableInventoryStatus,
  undocumentedEnvVariablesIn,
  type EnvVariableVerdict,
} from "../../../../domains/trajectory/codegraph/doc-references/index.js";
import { buildCodegraphExclusionFilter } from "../../../../domains/trajectory/codegraph/index.js";
import type { UndocumentedEnvVariableRow } from "../../../public/dto/doc-drift.js";
import type { ReviewSectionNotJudgedEntry } from "../../../public/dto/review.js";
import { undocumentedEnvRowOf } from "../undocumented-env-row.js";
import type { ReviewEnvVariableReads, ReviewSectionContext } from "./review-section-provider.js";

const ENV_READS_NOT_BUILT = "envVariableReadsNotBuilt";
const ENV_READS_INCOMPLETE = "envVariableReadsIncomplete";
const MARKDOWN_FILE = /\.mdx?$/iu;

export interface EnvVariableChangeVerdicts {
  undocumented: readonly UndocumentedEnvVariableRow[];
  /** What a cited env name resolves to in the working tree. Absent → env names are not judged. */
  envVerdict?: (name: string) => EnvVariableVerdict;
  notJudged: readonly ReviewSectionNotJudgedEntry[];
}

type EnvReviewStore = CodegraphEnvVariableStore & CodegraphDocReferenceStore;
type EnvReviewContext = Pick<
  ReviewSectionContext,
  "scope" | "readReviewChangeEdges" | "readTreeFileText" | "trackedEnvNames" | "reviewEdgeExtraction"
>;

const NOTHING_CHANGED: EnvVariableChangeVerdicts = { undocumented: [], notJudged: [] };

export async function judgeEnvVariableChanges(
  context: EnvReviewContext,
  graphDb: Partial<EnvReviewStore>,
  liveFiles: readonly string[],
  deleted: ReadonlySet<string>,
): Promise<EnvVariableChangeVerdicts> {
  const reads = (await context.readReviewChangeEdges?.())?.envVariableReads;
  // The graph holds no test or generated file, so neither is a read the inventory could answer for.
  const excluded = buildCodegraphExclusionFilter({ customPatterns: [] }, context.reviewEdgeExtraction?.languageFactory);
  const tree = new Map(
    [...(reads?.tree ?? [])].filter(([relPath]) => !excluded.ignores(relPath, context.scope.workTree)),
  );
  const addingFiles = filesAddingReads(tree, reads?.base);
  const citedByDoc = envNamesOfDocs(
    liveFiles.filter((relPath) => MARKDOWN_FILE.test(relPath)),
    context.readTreeFileText,
  );
  if (addingFiles.length === 0 && citedByDoc.size === 0) return NOTHING_CHANGED;

  const status = hasEnvReads(graphDb) ? await readEnvVariableInventoryStatus(graphDb) : undefined;
  if (!hasEnvReads(graphDb) || status?.built !== true) {
    const relPaths = [...addingFiles, ...citedByDoc.keys()];
    return { undocumented: [], notJudged: relPaths.map((relPath) => ({ relPath, reason: ENV_READS_NOT_BUILT })) };
  }
  const { coveredFiles, trackedFiles } = status.coverage;
  const isComplete = coveredFiles >= trackedFiles;
  const stored = await graphDb.listEnvVariableReads();
  const treeReads = [
    ...stored.filter(({ relPath }) => !tree.has(relPath) && !deleted.has(relPath)),
    ...factsOf(tree),
  ].sort((a, b) => compare(a.name, b.name) || compare(a.relPath, b.relPath) || a.line - b.line);

  const verdicts = await judgeEnvVariableNames(
    new EnvVariableInventory(treeReads, isComplete),
    [...citedByDoc.values()].flat(),
    trackedNamesOfTree(context),
    context.scope.workTree,
  );
  const envVerdict = (name: string): EnvVariableVerdict => verdicts.verdictOf(name);
  // An uncovered file may have read the name all along: "added" is not a claim a partial inventory supports.
  if (!isComplete) {
    return {
      undocumented: [],
      envVerdict,
      notJudged: addingFiles.map((relPath) => ({ relPath, reason: ENV_READS_INCOMPLETE })),
    };
  }
  if (addingFiles.length === 0) return { undocumented: [], envVerdict, notJudged: [] };

  const base = reads?.base ?? new Map<string, never>();
  const readAtBase = new Set([
    ...stored.filter(({ relPath }) => !base.has(relPath)).map(({ name }) => name),
    ...factsOf(base).map(({ name }) => name),
  ]);
  const documented = await documentedInTree(context, graphDb, [...new Set(treeReads.map(({ name }) => name))]);
  const { rows } = undocumentedEnvVariablesIn(treeReads, documented);
  return {
    undocumented: rows.filter(({ name }) => !readAtBase.has(name)).map(undocumentedEnvRowOf),
    envVerdict,
    notJudged: [],
  };
}

const ENV_STORE_READS = [
  "listEnvVariableReads",
  "getEnvVariableReadCoverage",
  "listEnvSampleNames",
  "readDocReferenceMeta",
  "docReferencesMentioning",
  "storedDocResolutionKeys",
] as const satisfies readonly (keyof EnvReviewStore)[];

function hasEnvReads(graphDb: Partial<EnvReviewStore>): graphDb is EnvReviewStore {
  return ENV_STORE_READS.every((read) => typeof graphDb[read] === "function");
}

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function factsOf(side: ReviewEnvVariableReads["tree"]): StoredEnvVariableRead[] {
  return [...side].flatMap(([relPath, facts]) => facts.map((fact) => ({ ...fact, relPath })));
}

/** The files reading a name none of the change's files read at the base: what the inventory is worth asking about. */
function filesAddingReads(tree: ReviewEnvVariableReads["tree"], base: ReviewEnvVariableReads["base"]): string[] {
  const atBase = new Set(factsOf(base ?? new Map()).map(({ name }) => name));
  const isAdded = (name: string): boolean => !atBase.has(name) && !isPlatformEnvName(name);
  return [...tree].flatMap(([relPath, facts]) =>
    facts.some((fact) => !fact.isAlias && isAdded(fact.name)) ? [relPath] : [],
  );
}

/** The env names each doc cites in the tree; a doc citing none, an archive or a changelog is left out. */
function envNamesOfDocs(
  docRelPaths: readonly string[],
  readTreeFileText: ReviewSectionContext["readTreeFileText"],
): Map<string, string[]> {
  return new Map(
    docRelPaths.flatMap((relPath) => {
      if (isArchiveDoc(relPath) || isChangelogDoc(relPath)) return [];
      const names = extractEnvVariableMentions(readTreeFileText?.(relPath) ?? "");
      return names.length === 0 ? [] : [[relPath, names] as const];
    }),
  );
}

/**
 * The names a live doc or an env sample gives in the working tree. A doc the
 * change touches — reviewed here or not — answers with its tree text. Any other
 * answers with the names its extraction looked up: those include a name nothing
 * read when it was indexed, which has no edge.
 */
async function documentedInTree(
  context: EnvReviewContext,
  graphDb: EnvReviewStore,
  names: readonly string[],
): Promise<ReadonlySet<string>> {
  const { scope, readTreeFileText } = context;
  const [keys, citing, samples] = await Promise.all([
    graphDb.storedDocResolutionKeys("env"),
    graphDb.docReferencesMentioning(names),
    envSampleNames(context, graphDb),
  ]);
  const isUntouchedLive = (docRelPath: string): boolean =>
    !scope.touchedFiles.has(docRelPath) && !isArchiveDoc(docRelPath);
  const touchedDocs = [...scope.touchedFiles].filter((relPath) => MARKDOWN_FILE.test(relPath));
  return new Set([
    ...samples,
    ...[...envNamesOfDocs(touchedDocs, readTreeFileText).values()].flat(),
    ...keys.flatMap((row) => (isUntouchedLive(row.docRelPath) ? (row.resolutionKey.split("\u0000")[1] ?? []) : [])),
    ...citing.filter((edge) => edge.kind !== "link" && isUntouchedLive(edge.docRelPath)).map((edge) => edge.mention),
  ]);
}

/** The tree's env samples; the indexed ones when the tree cannot list them. */
async function envSampleNames(
  { scope, readTreeFileText, trackedEnvNames }: EnvReviewContext,
  graphDb: EnvReviewStore,
): Promise<string[]> {
  const files = await trackedEnvNames?.sampleFiles(scope.workTree).catch(() => undefined);
  const rows =
    files === undefined || readTreeFileText === undefined
      ? await graphDb.listEnvSampleNames()
      : files.flatMap((relPath) => envSampleNamesOf(relPath, readTreeFileText(relPath) ?? ""));
  return rows.map((row) => row.name);
}

/** The tracked-text lookup, plus the change's own files: git answers for no untracked one. */
function trackedNamesOfTree({
  scope,
  readTreeFileText,
  trackedEnvNames,
}: EnvReviewContext): TrackedEnvNames | undefined {
  if (trackedEnvNames === undefined) return undefined;
  return {
    sampleFiles: trackedEnvNames.sampleFiles,
    accountedFor: async (workTree, names) => {
      const words = new Set(
        [...scope.touchedFiles]
          .filter((relPath) => !MARKDOWN_FILE.test(relPath))
          .flatMap((relPath) => readTreeFileText?.(relPath)?.match(/\w+/gu) ?? []),
      );
      return new Set([
        ...(await trackedEnvNames.accountedFor(workTree, names)),
        ...names.filter((name) => words.has(name)),
      ]);
    },
  };
}
