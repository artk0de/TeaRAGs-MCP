/**
 * Pipeline phase log — the port a trajectory records its debug `PHASE:` records
 * through, so they land in the pipeline debug log file beside the ingest
 * domain's own (bd tea-rags-mcp-msbg7).
 *
 * A trajectory may not import the ingest domain's `pipelineLog` singleton
 * (`domain-boundaries.md`), and the codegraph provider mostly runs on an
 * enrichment worker thread, whose module registry holds a different singleton
 * with no log file of its own. So the composition root (main thread) and the
 * enrichment worker entry (worker thread) each hand an implementation in;
 * writing to it is the trajectory's whole contact with the log.
 *
 * Implementations gate on DEBUG themselves. A collaborator that was handed no
 * phase log keeps writing its record to stderr, as before the port existed.
 */
export interface PipelinePhaseLog {
  /** Record one phase: `name` is the record's `PHASE:` tag, `data` its JSON body. */
  phase: (name: string, data: Record<string, unknown>) => void;
}

/**
 * What the enrichment worker entry hands a worker-loaded provider factory
 * beside its serializable config — the in-thread collaborators the plain-data
 * config cannot carry.
 */
export interface EnrichmentWorkerHost {
  phaseLog: PipelinePhaseLog;
}
