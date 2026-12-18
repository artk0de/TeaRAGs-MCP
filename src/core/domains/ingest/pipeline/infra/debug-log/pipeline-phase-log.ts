/**
 * The pipeline debug logger behind the trajectory-facing `PipelinePhaseLog`
 * port (bd tea-rags-mcp-msbg7): a codegraph phase record becomes one
 * `[+t] [Codegraph] PHASE: NAME | {json}` line in the pipeline log file, the
 * same shape as the logger's own `reindexPhase` / `enrichmentPhase` records.
 *
 * On an enrichment worker thread the `pipelineLog` this reaches is that
 * thread's copy, which appends to the main thread's file once it has adopted
 * the session the call envelope carries (`DebugLogger#adoptSession`).
 */

import type { PipelinePhaseLog } from "../../../../../contracts/types/pipeline-phase-log.js";
import { pipelineLog } from "./debug-logger.js";

const CODEGRAPH_COMPONENT = { component: "Codegraph" };

export function createPipelinePhaseLog(): PipelinePhaseLog {
  return {
    phase: (name, data) => {
      pipelineLog.step(CODEGRAPH_COMPONENT, `PHASE: ${name}`, data);
    },
  };
}
