/**
 * Graph answers in their project's sub-collection context (bd
 * tea-rags-mcp-bp46g.3). A codegraph is built per collection, so a graph read
 * of one collection does not hold a target routed to a sibling; the empty
 * answer names the sibling whose route admits it instead of answering silently.
 */
import type { RelPath, SymbolId } from "../../../contracts/types/codegraph.js";
import type { EmptyAnswerExplanation } from "../../../contracts/types/empty-answer.js";
import type { RegistryLookup } from "../../../contracts/types/registry.js";
import type { CollectionRouteMatcher } from "../../../primitives/paths/index.js";
import { siblingCollectionTargetsOf } from "../collection-resolver.js";

/** The sub-collection route of one collection — `createWorkingTreeCollectionRoute`, injected by the bootstrap. */
export type SubCollectionRoute = (collectionName: string) => CollectionRouteMatcher | undefined;

/** The file a collection's graph defines a symbol in; undefined when that graph does not hold it. */
export type GraphSymbolFileReader = (collectionName: string, symbolId: SymbolId) => Promise<RelPath | undefined>;

/** A graph target the addressed collection did not hold. */
export type SubCollectionGraphTarget = { kind: "symbol"; symbolId: SymbolId } | { kind: "file"; relativePath: RelPath };

const HOLDING_SUB_COLLECTION_REASONS: ReadonlySet<EmptyAnswerExplanation["reason"]> = new Set([
  "unknownSymbol",
  "unknownFile",
]);

export class SubCollectionGraphOps {
  constructor(
    private readonly registry: RegistryLookup,
    private readonly route: SubCollectionRoute | undefined,
    private readonly readSymbolFile: GraphSymbolFileReader,
  ) {}

  /**
   * The empty answer of `collectionName`, naming the sibling whose route admits
   * the target: `reason` kept, `inCollection` added, the message says what to
   * pass. Unchanged when no route is wired, the reason is not a missing target,
   * or no sibling admits it.
   */
  async explainEmpty(
    empty: EmptyAnswerExplanation | undefined,
    collectionName: string,
    target: SubCollectionGraphTarget,
  ): Promise<EmptyAnswerExplanation | undefined> {
    if (!empty || !this.route || !HOLDING_SUB_COLLECTION_REASONS.has(empty.reason)) return empty;
    const holder = await this.holdingSibling(collectionName, target);
    if (!holder) return empty;
    return {
      ...empty,
      inCollection: holder,
      message: `${empty.message} It is routed to sub-collection "${holder}": pass collection: "${holder}".`,
    };
  }

  private async holdingSibling(collectionName: string, target: SubCollectionGraphTarget): Promise<string | undefined> {
    for (const sibling of siblingCollectionTargetsOf(this.registry, collectionName)) {
      const admits = this.route?.(sibling.collectionName);
      if (!admits) continue;
      const relPath =
        target.kind === "file"
          ? target.relativePath
          : await this.readSymbolFile(sibling.collectionName, target.symbolId);
      if (relPath !== undefined && admits(relPath)) return sibling.collection;
    }
    return undefined;
  }
}
