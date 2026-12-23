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

export interface UndocumentedEnvVariableReport {
  /** False → the reads, or the docs' env edges, were never collected: `rows` is empty and says nothing. */
  built: boolean;
  /** `coveredFiles < trackedFiles` → rows are true but may be missing some. */
  coverage: EnvVariableReadCoverage;
  rows: UndocumentedEnvVariable[];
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
  const [coverage, meta] = await Promise.all([graphDb.getEnvVariableReadCoverage(), graphDb.readDocReferenceMeta()]);
  // Env edges an older revision never stored would make every name read undocumented.
  if (coverage.coveredFiles === 0 || meta === undefined || meta.revision < ENV_REFERENCE_REVISION) {
    return { built: false, coverage, rows: [] };
  }
  const [reads, samples] = await Promise.all([graphDb.listEnvVariableReads(), graphDb.listEnvSampleNames()]);
  const names = [...new Set(reads.map((read) => read.name))];
  const citing = await graphDb.docReferencesMentioning(names);
  const documented = new Set([
    ...samples.map((row) => row.name),
    ...citing.filter((edge) => edge.kind !== "link" && !isArchiveDoc(edge.docRelPath)).map((edge) => edge.mention),
  ]);
  const documentedFamilies = new Set(names.filter((name) => documented.has(name)).map(envVariableFamilyOf));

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
    built: true,
    coverage,
    rows: [...rows.values()].sort(
      (a, b) =>
        Number(b.familyDocumented) - Number(a.familyDocumented) ||
        readingFiles(b) - readingFiles(a) ||
        (a.name < b.name ? -1 : 1),
    ),
  };
}
