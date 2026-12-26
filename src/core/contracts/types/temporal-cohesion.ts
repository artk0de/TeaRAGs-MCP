/**
 * Report shapes of the intra-file temporal cohesion analysis. Computed by
 * `analyzeFileCohesion` in the temporal trajectory; carried by the
 * `review_changes` cohesion section.
 */

export interface TemporalCohesionPair {
  readonly a: string;
  readonly b: string;
  readonly support: number;
  /** min(confidence(A→B), confidence(B→A)) — the weaker direction. */
  readonly confidence: number;
}

export interface TemporalCohesionCluster {
  readonly symbols: readonly string[];
  /** Total admitted pair weight inside the cluster. */
  readonly support: number;
  /** Strongest pairs inside, evidence a reader can check against the commits. */
  readonly topPairs: readonly TemporalCohesionPair[];
}

export interface TemporalCohesionReport {
  readonly file: string;
  /** Symbols that survived the fence with at least one commit. */
  readonly analyzedSymbols: number;
  /** Distinct commits the fenced sets still hold. */
  readonly analyzedCommits: number;
  /** Commits the fence removed — the formatter runs, reported, not silent. */
  readonly massCommitsDropped: number;
  /** Pairs clearing both gates. */
  readonly pairCount: number;
  /** Largest internal weight first; every cluster holds at least one pair. */
  readonly clusters: readonly TemporalCohesionCluster[];
  /** Analyzed symbols in no cluster — they co-change with nothing above the gates. */
  readonly unclusteredSymbols: readonly string[];
  /** Largest cluster's share of admitted pair weight in [0,1]; 1 when no pair. */
  readonly cohesion: number;
  readonly splitCandidate: boolean;
  /** The chunk walk's window — a stated limit of every number above. */
  readonly windowMonths?: number;
}
