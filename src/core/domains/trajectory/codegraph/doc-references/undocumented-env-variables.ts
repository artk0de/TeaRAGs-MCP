/**
 * The env variables the code reads and no live doc mentions (bd
 * tea-rags-mcp-rgogz). Reads the graph only.
 *
 * A name is documented when a non-archive doc has an edge of kind `env` for it
 * — or a symbol edge spelled exactly like it: `` `POOL_LIMIT[0]` `` cites the
 * constant without being an env mention — or an env sample file declares it.
 */
import type {
  CodegraphDocReferenceStore,
  CodegraphEnvVariableStore,
  EnvVariableReadCoverage,
  StoredEnvVariableRead,
  UndocumentedEnvVariableCounts,
} from "../../../../contracts/types/codegraph-storage.js";
import { isArchiveDoc } from "./archive.js";
import { envVariableFamilyOf } from "./env-variable-inventory.js";
import { isPlatformEnvName } from "./platform-env-names.js";
import { ENV_REFERENCE_REVISION } from "./section-references.js";

export interface UndocumentedEnvVariableRead {
  relPath: string;
  line: number;
  symbolId?: string;
}

export interface UndocumentedEnvVariable {
  name: string;
  /** Another name of its family is documented: this one was likely forgotten. */
  familyDocumented: boolean;
  reads: UndocumentedEnvVariableRead[];
}

/** The undocumented names of a set of reads, and whether any family has a documented member at all. */
export interface UndocumentedEnvVariableList {
  rows: UndocumentedEnvVariable[];
  /** Holds even when every name of the documented families is documented, so no row carries `familyDocumented`. */
  anyFamilyDocumented: boolean;
}

export interface UndocumentedEnvVariableReport extends UndocumentedEnvVariableList {
  /** False → the reads, or the docs' env edges, were never collected: `rows` is empty and says nothing. */
  built: boolean;
  /** `coveredFiles < trackedFiles` → rows are true but may be missing some. */
  coverage: EnvVariableReadCoverage;
}

/** Whether the graph holds env reads AND docs indexed for them; without either an absent row says nothing. */
export async function readEnvVariableInventoryStatus(
  graphDb: Pick<
    CodegraphEnvVariableStore & CodegraphDocReferenceStore,
    "getEnvVariableReadCoverage" | "readDocReferenceMeta"
  >,
): Promise<Pick<UndocumentedEnvVariableReport, "built" | "coverage">> {
  const [coverage, meta] = await Promise.all([graphDb.getEnvVariableReadCoverage(), graphDb.readDocReferenceMeta()]);
  // Env edges an older revision never stored would make every name read undocumented.
  return {
    built: coverage.coveredFiles > 0 && meta !== undefined && meta.revision >= ENV_REFERENCE_REVISION,
    coverage,
  };
}

export async function readUndocumentedEnvVariables(
  graphDb: Pick<
    CodegraphEnvVariableStore & CodegraphDocReferenceStore,
    | "getEnvVariableReadCoverage"
    | "listEnvVariableReads"
    | "listEnvSampleNames"
    | "readDocReferenceMeta"
    | "docReferencesMentioning"
  >,
): Promise<UndocumentedEnvVariableReport> {
  const { built, coverage } = await readEnvVariableInventoryStatus(graphDb);
  if (!built) return { built, coverage, rows: [], anyFamilyDocumented: false };
  const [reads, samples] = await Promise.all([graphDb.listEnvVariableReads(), graphDb.listEnvSampleNames()]);
  const names = [...new Set(reads.map((read) => read.name))];
  const citing = await graphDb.docReferencesMentioning(names);
  const documented = new Set([
    ...samples.map((row) => row.name),
    ...citing.filter((edge) => edge.kind !== "link" && !isArchiveDoc(edge.docRelPath)).map((edge) => edge.mention),
  ]);
  return { built, coverage, ...undocumentedEnvVariablesIn(reads, documented) };
}

/** The names of `reads` outside `documented`: documented families first, then the most widely read. Pure. */
export function undocumentedEnvVariablesIn(
  reads: readonly StoredEnvVariableRead[],
  documented: ReadonlySet<string>,
): UndocumentedEnvVariableList {
  const documentedFamilies = new Set(
    reads.flatMap(({ name }) => (documented.has(name) ? (envVariableFamilyOf(name) ?? []) : [])),
  );
  const rows = new Map<string, UndocumentedEnvVariable>();
  for (const { name, isAlias, relPath, line, symbolId } of reads) {
    if (isAlias || documented.has(name) || isPlatformEnvName(name)) continue;
    const family = envVariableFamilyOf(name);
    const row = rows.get(name) ?? {
      name,
      familyDocumented: family !== undefined && documentedFamilies.has(family),
      reads: [],
    };
    row.reads.push({ relPath, line, ...(symbolId === undefined ? {} : { symbolId }) });
    rows.set(name, row);
  }
  const readingFiles = (row: UndocumentedEnvVariable): number => new Set(row.reads.map((read) => read.relPath)).size;
  return {
    anyFamilyDocumented: documentedFamilies.size > 0,
    rows: [...rows.values()].sort(
      (a, b) =>
        Number(b.familyDocumented) - Number(a.familyDocumented) ||
        readingFiles(b) - readingFiles(a) ||
        (a.name < b.name ? -1 : 1),
    ),
  };
}

/**
 * The report's counts for a one-line digest; undefined when it is not built.
 * A project that documents some family forgot that family's missing names, while
 * its scripts' private knobs would drown the digest — so only the former are
 * `reported`. One documenting no family at all reports every name.
 */
export function countUndocumentedEnvVariables({
  built,
  rows,
  anyFamilyDocumented,
}: UndocumentedEnvVariableReport): UndocumentedEnvVariableCounts | undefined {
  if (!built) return undefined;
  const reported = anyFamilyDocumented ? rows.filter((row) => row.familyDocumented) : rows;
  return { reported: reported.length, total: rows.length };
}
