/**
 * Route of one collection over the project's admitted file set
 * (sub-collections, bd tea-rags-mcp-fl2q.2). Serializable: it travels in
 * `IndexOptions` to the pipeline, which compiles it into a path matcher.
 */

/** Picomatch globs relative to the project root; `exclude` removes what `include` matched. */
export interface CollectionScope {
  include: string[];
  exclude: string[];
  /**
   * Sibling scopes whose files this one gives up (`childScopeAmong`). A route
   * carries it; a declaration and a registry entry never do. Absent → none.
   */
  yieldsTo?: CollectionScope[];
}

export type CollectionRouteSpec =
  /** A sub-collection: files its own scope matches, minus those it yields to a sibling. */
  | { kind: "child"; scope: CollectionScope; includeIgnored?: boolean }
  /** The main collection: admitted files no sub-collection scope matches. */
  | { kind: "remainder"; childScopes: CollectionScope[] };
