/**
 * The env variables the code reads, and the verdict of a documented name
 * against them (bd tea-rags-mcp-rgogz). A name some file reads — alias
 * included — is an edge; one nothing tracked spells, whose family the code
 * reads, is broken; any other name is ignored. Built once per completion.
 */
import type {
  CodegraphEnvVariableStore,
  StoredEnvVariableRead,
} from "../../../../contracts/types/codegraph-storage.js";
import type { TrackedEnvNames } from "../../../../contracts/types/tracked-env-names.js";
import { fileContentHash } from "../../../../primitives/ids/index.js";

/** Names one tracked-text lookup asks for. Past it a name reads as accounted for: never broken unasked. */
const TRACKED_LOOKUP_LIMIT = 2000;
/** Distinct names a family needs before an unknown sibling is called broken. */
const FAMILY_MIN_NAMES = 2;

/** What a documented env name resolves to. `inventoryComplete` rides along so a doc re-stamps once the reads are whole. */
export type EnvVariableVerdict =
  | { status: "read"; targetRelPath: string; inventoryComplete: boolean }
  | { status: "broken" }
  | { status: "ignored" };

/**
 * A name's first `_` segment. A one-word name belongs to none: it IS a
 * segment (`QDRANT`, `JSON`), as likely prose as a variable — which also keeps
 * an all-caps default stored as an alias (`INFO`) from founding a family.
 */
export function envVariableFamilyOf(name: string): string | undefined {
  const at = name.indexOf("_");
  return at > 0 ? name.slice(0, at) : undefined;
}

export class EnvVariableInventory {
  private readonly readsByName = new Map<string, StoredEnvVariableRead[]>();
  private readonly familySizes = new Map<string, number>();

  /** `reads` in the store's order (name, file, line); `complete` = they speak for every file of the graph. */
  constructor(
    reads: readonly StoredEnvVariableRead[],
    readonly complete: boolean,
  ) {
    for (const read of reads) {
      const ofName = this.readsByName.get(read.name);
      if (ofName) {
        ofName.push(read);
        continue;
      }
      this.readsByName.set(read.name, [read]);
      const family = envVariableFamilyOf(read.name);
      if (family !== undefined) this.familySizes.set(family, (this.familySizes.get(family) ?? 0) + 1);
    }
  }

  readsOf(name: string): readonly StoredEnvVariableRead[] {
    return this.readsByName.get(name) ?? [];
  }

  names(): string[] {
    return [...this.readsByName.keys()];
  }

  /** Whether `name` could be broken: unread, in a family the code reads. Only such a name is looked up in tracked text. */
  isUnreadFamilyMember(name: string): boolean {
    const family = envVariableFamilyOf(name);
    return (
      !this.readsByName.has(name) && family !== undefined && (this.familySizes.get(family) ?? 0) >= FAMILY_MIN_NAMES
    );
  }

  /** The drift hash of `name`: its reads' sorted unique expressions, so neither a file nor a line is part of it. */
  expressionHashOf(name: string): string | undefined {
    const reads = this.readsOf(name);
    if (reads.length === 0) return undefined;
    return fileContentHash(JSON.stringify([...new Set(reads.map((read) => read.expression))].sort()));
  }
}

/** The verdicts of one completion: the inventory plus what tracked text said of the names it was asked about. */
export class EnvVariableVerdicts {
  constructor(
    readonly inventory: EnvVariableInventory,
    /** Names proved absent from every tracked non-doc file. */
    private readonly absentNames: ReadonlySet<string>,
  ) {}

  verdictOf(name: string): EnvVariableVerdict {
    const reads = this.inventory.readsOf(name);
    const target = reads.find((read) => !read.isAlias) ?? reads[0];
    if (target) {
      return { status: "read", targetRelPath: target.relPath, inventoryComplete: this.inventory.complete };
    }
    return { status: this.absentNames.has(name) ? "broken" : "ignored" };
  }
}

/** The stored reads, or `undefined` when this graph cannot answer them — then no env name is judged. */
export async function readEnvVariableInventory(
  graphDb: Pick<CodegraphEnvVariableStore, "listEnvVariableReads" | "getEnvVariableReadCoverage">,
): Promise<EnvVariableInventory | undefined> {
  try {
    const [reads, coverage] = await Promise.all([graphDb.listEnvVariableReads(), graphDb.getEnvVariableReadCoverage()]);
    return new EnvVariableInventory(reads, coverage.coveredFiles >= coverage.trackedFiles);
  } catch {
    return undefined;
  }
}

/**
 * Judge every name of `citedNames`: at most ONE tracked-text lookup, of the
 * names that could be broken. No port, or a lookup that fails → none is.
 */
export async function judgeEnvVariableNames(
  inventory: EnvVariableInventory,
  citedNames: Iterable<string>,
  trackedEnvNames: TrackedEnvNames | undefined,
  projectRoot: string,
): Promise<EnvVariableVerdicts> {
  const candidates = [...new Set(citedNames)]
    .filter((name) => inventory.isUnreadFamilyMember(name))
    .sort()
    .slice(0, TRACKED_LOOKUP_LIMIT);
  if (trackedEnvNames === undefined || candidates.length === 0) return new EnvVariableVerdicts(inventory, new Set());
  try {
    const accounted = await trackedEnvNames.accountedFor(projectRoot, candidates);
    return new EnvVariableVerdicts(inventory, new Set(candidates.filter((name) => !accounted.has(name))));
  } catch {
    return new EnvVariableVerdicts(inventory, new Set());
  }
}
