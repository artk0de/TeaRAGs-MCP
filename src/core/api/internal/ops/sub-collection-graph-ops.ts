/**
 * Graph answers in their project's sub-collection context (bd
 * tea-rags-mcp-bp46g.3). A codegraph is built per collection, so a graph read
 * of one collection does not hold a target routed to a sibling; the empty
 * answer names the sibling whose route admits it instead of answering silently.
 */
import type { RelPath, SymbolId } from "../../../contracts/types/codegraph.js";
import type { EmptyAnswerExplanation } from "../../../contracts/types/empty-answer.js";
import { MAIN_COLLECTION_NAME, type CollectionContentType } from "../../../contracts/types/project-config.js";
import type { RegistryLookup } from "../../../contracts/types/registry.js";
import type { CollectionRouteMatcher } from "../../../primitives/paths/index.js";
import { siblingCollectionTargetsOf } from "../search-target-resolver.js";

/** The sub-collection route of one collection — `createWorkingTreeCollectionRoute`, injected by the bootstrap. */
export type SubCollectionRoute = (collectionName: string, treeRoot?: string) => CollectionRouteMatcher | undefined;

/** The file a collection's graph defines a symbol in; undefined when that graph does not hold it. */
export type GraphSymbolFileReader = (collectionName: string, symbolId: SymbolId) => Promise<RelPath | undefined>;

/** A graph target the addressed collection did not hold. */
export type SubCollectionGraphTarget = { kind: "symbol"; symbolId: SymbolId } | { kind: "file"; relativePath: RelPath };

const HOLDING_SUB_COLLECTION_REASONS: ReadonlySet<EmptyAnswerExplanation["reason"]> = new Set([
  "unknownSymbol",
  "unknownFile",
]);

/** Sibling content types whose code the graph walks, so edges into them exist (bd tea-rags-mcp-bp46g.12). */
const GRAPH_SIBLING_TYPES: ReadonlySet<CollectionContentType> = new Set(["code", "tests"]);

/** Whether any registered project declares a sub-collection — the cheap gate before resolving the address. */
export function registersSubCollections(registry: RegistryLookup): boolean {
  return (registry?.list?.() ?? []).some((entry) => entry.parent !== undefined);
}

/**
 * The lower-bound line of a graph answer read from `collectionName` (bd
 * tea-rags-mcp-bp46g.12, fjfj7): each collection has its own codegraph, so
 * edges into a code / tests sibling are not in this one. Undefined when the
 * project has no such sibling. The one wording every graph answer carries.
 */
export function subCollectionLowerBoundNotice(registry: RegistryLookup, collectionName: string): string | undefined {
  if (!registersSubCollections(registry)) return undefined;
  const siblings = siblingCollectionTargetsOf(registry, collectionName)
    .filter((target) => GRAPH_SIBLING_TYPES.has(target.type))
    .map((target) => target.collection);
  if (siblings.length === 0) return undefined;
  return (
    `lower bound: edges into sibling sub-collections ${siblings.join(", ")} are not in this graph ` +
    `(one codegraph per collection; query one with collection: "<name>")`
  );
}

/** `answer` with the sibling lower-bound line appended to its `notices`; the answer itself when there is none. */
export function withSubCollectionLowerBound<T extends { notices?: string[] }>(
  registry: RegistryLookup,
  collectionName: string,
  answer: T,
): T {
  const notice = subCollectionLowerBoundNotice(registry, collectionName);
  return notice === undefined ? answer : { ...answer, notices: [...(answer.notices ?? []), notice] };
}

export class SubCollectionGraphOps {
  constructor(
    private readonly registry: RegistryLookup,
    private readonly route: SubCollectionRoute | undefined,
    private readonly readSymbolFile: GraphSymbolFileReader,
    /** Whether a collection has a codegraph database at all. Absent → every collection is taken to have one. */
    private readonly hasGraphDatabase?: (collectionName: string) => Promise<boolean>,
  ) {}

  /**
   * The empty answer of a sub-collection that has no codegraph of its own (bd
   * tea-rags-mcp-8q6st B4) — a docs child usually runs with codegraph off, and
   * its markdown's doc references live in the parent's graph (bd
   * tea-rags-mcp-u7z8h). Undefined for the parent, a child with a graph, or
   * when no database check is wired.
   */
  async explainMissingGraph(collectionName: string): Promise<EmptyAnswerExplanation | undefined> {
    const entry = this.registry.get(collectionName);
    if (entry?.parent === undefined || !this.hasGraphDatabase) return undefined;
    if (await this.hasGraphDatabase(collectionName)) return undefined;
    const label = entry.childName ?? collectionName;
    return {
      reason: "notBuilt",
      inCollection: MAIN_COLLECTION_NAME,
      message:
        `collection '${label}' has no code graph; its doc references live in '${MAIN_COLLECTION_NAME}' — ` +
        `pass collection: "${MAIN_COLLECTION_NAME}".`,
    };
  }

  /** {@link registersSubCollections} over this registry. */
  anySubCollections(): boolean {
    return registersSubCollections(this.registry);
  }

  /**
   * The empty answer of `collectionName`, naming the sibling whose route admits
   * the target: `reason` kept, `inCollection` added, the message says what to
   * pass. Unchanged when no route is wired, the reason is not a missing target,
   * or no sibling admits it. `treeRoot` = the addressed tree, whose collections
   * config decides which children are orphans (main's remainder takes theirs).
   */
  async explainEmpty(
    empty: EmptyAnswerExplanation | undefined,
    collectionName: string,
    target: SubCollectionGraphTarget,
    treeRoot?: string,
  ): Promise<EmptyAnswerExplanation | undefined> {
    if (!empty || !this.route || !HOLDING_SUB_COLLECTION_REASONS.has(empty.reason)) return empty;
    const holder = await this.holdingSibling(collectionName, target, treeRoot);
    if (!holder) return empty;
    return {
      ...empty,
      inCollection: holder,
      message: `${empty.message} It is routed to sub-collection "${holder}": pass collection: "${holder}".`,
    };
  }

  private async holdingSibling(
    collectionName: string,
    target: SubCollectionGraphTarget,
    treeRoot: string | undefined,
  ): Promise<string | undefined> {
    for (const sibling of siblingCollectionTargetsOf(this.registry, collectionName)) {
      const admits = this.route?.(sibling.collectionName, treeRoot);
      if (!admits) continue;
      const relPath =
        target.kind === "file"
          ? target.relativePath
          : await this.readSymbolFile(sibling.collectionName, target.symbolId);
      if (relPath === undefined || !admits(relPath)) continue;
      // A graphless sibling would only name main back (`explainMissingGraph`, bd tea-rags-mcp-ymf05).
      if (this.hasGraphDatabase && !(await this.hasGraphDatabase(sibling.collectionName))) continue;
      return sibling.collection;
    }
    return undefined;
  }
}
