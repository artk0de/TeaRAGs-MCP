/**
 * Renders an `index-codebase` run's final report — status block, enrichment
 * ETA, enrichment outcome, fatal error, worker-crash line and the total
 * duration — in either human or `--json` mode.
 *
 * The supervisor decides WHEN each piece is printed (its exit-code and detach
 * state machine); this class owns HOW it looks, including which pieces a mode
 * suppresses (JSON mode emits one status object or one error object and
 * nothing else).
 */

import type { EmbeddingIdentityDrift, IndexStatus } from "../../core/api/public/index.js";
import {
  formatCollectionIdentityDriftLines,
  formatCollectionIndexOutcomeLine,
  formatOrphanCollectionLine,
  formatRejectedRecipeFileLines,
  formatUnmatchedRecipePathLines,
} from "../../core/api/public/project-format.js";
import type { Colorizer } from "../infra/color.js";
import type { EnrichmentOutcome, WorkerMessage } from "./ipc-protocol.js";
import { fmtDuration } from "./phase-tracker.js";
import type { JsonProgressRenderer } from "./renderer.js";
import { formatIndexStatus, formatIndexStatusJson } from "./status-format.js";

export interface IndexRunReportPrinterOptions {
  out: (line: string) => void;
  colors: Colorizer;
  /** Non-null selects `--json` mode; it supplies the phase timings and outcome the status object embeds. */
  jsonRenderer: JsonProgressRenderer | null;
  /** Registered project alias, threaded into the human and JSON status blocks. */
  projectName?: string;
  /** Resolved absolute path being indexed, threaded into the JSON status block. */
  path?: string;
  /**
   * The run's embedding-identity drift. Given → the JSON status object carries
   * it as `envDrift`, `[]` included; the index command always gives it
   * (bd tea-rags-mcp-fl2q.1.4).
   */
  envDrift?: EmbeddingIdentityDrift[];
}

export class IndexRunReportPrinter {
  constructor(private readonly opts: IndexRunReportPrinterOptions) {}

  printStatus(status: IndexStatus, overallMs: number): void {
    const { out, colors, jsonRenderer } = this.opts;
    if (jsonRenderer) {
      const o = formatIndexStatusJson(status, {
        projectName: this.opts.projectName,
        path: this.opts.path ?? "",
        phases: jsonRenderer.phases,
        overallMs,
        outcome: jsonRenderer.outcome,
      });
      const { envDrift } = this.opts;
      const projectRun = {
        ...(status.collections ? { collections: status.collections } : {}),
        ...(status.orphanCollections ? { orphanCollections: status.orphanCollections } : {}),
      };
      out(JSON.stringify({ ...o, ...projectRun, ...(envDrift ? { envDrift } : {}) }, null, 2));
    } else {
      out(formatIndexStatus(status, colors, { projectName: this.opts.projectName, path: this.opts.path }));
      this.printCollectionLines(status);
    }
  }

  /** A sub-collection project run (bd tea-rags-mcp-fl2q.2.7): one line per collection, then one per orphan. */
  private printCollectionLines(status: IndexStatus): void {
    const { out, colors } = this.opts;
    const target = { project: this.opts.projectName, path: this.opts.path ?? "<path>" };
    for (const c of status.collections ?? []) {
      const line = formatCollectionIndexOutcomeLine(c);
      out(c.error ? colors.alert(line) : line);
      // The model collections.yml declares that the run kept the stamp against (bd tea-rags-mcp-bp46g.2).
      for (const driftLine of formatCollectionIdentityDriftLines(c.collection, c.envDrift, target)) {
        out(colors.warn(driftLine));
      }
      for (const recipeLine of [
        ...formatRejectedRecipeFileLines(c.collection, c.rejectedRecipeFiles),
        ...formatUnmatchedRecipePathLines(c.collection, c.unmatchedRecipePaths),
      ]) {
        out(colors.warn(recipeLine));
      }
    }
    const alias = this.opts.projectName ?? this.opts.path ?? "<alias>";
    for (const name of status.orphanCollections ?? []) {
      out(colors.warn(formatOrphanCollectionLine(name, alias)));
    }
  }

  /** `seconds` is the aggregate enrichment ETA, or null when it cannot be estimated yet. */
  printEta(seconds: number | null): void {
    const { out, colors, jsonRenderer } = this.opts;
    if (jsonRenderer) return;
    if (seconds === null) {
      out(colors.dim("enrichments: running in background…"));
    } else {
      out(colors.dim(`enrichments: ~${Math.ceil(seconds)}s remaining (background)`));
    }
  }

  printOutcome(outcome: EnrichmentOutcome): void {
    const { out, colors, jsonRenderer } = this.opts;
    if (jsonRenderer) return;
    for (const p of outcome.failed) out(colors.alert(`✗ ${p}: enrichment failed`));
    for (const p of outcome.degraded) out(colors.warn(`⚠ ${p}: enrichment degraded`));
  }

  printError(raw: Extract<WorkerMessage, { type: "error" }>): void {
    const { out, colors, jsonRenderer } = this.opts;
    // Run-phase fatal. JSON mode must emit a parseable error object —
    // a silent exit 1 with zero bytes is exactly the 2nfdm bug.
    // The hint is the actionable half of a typed fatal ("Start Ollama:
    // …"), so it is printed wherever the message is (bd tea-rags-mcp-umatc).
    if (jsonRenderer) {
      out(
        JSON.stringify({
          error: {
            code: raw.code ?? "UNKNOWN",
            message: raw.message,
            ...(raw.hint !== undefined ? { hint: raw.hint } : {}),
          },
        }),
      );
    } else {
      out(colors.alert(`error: ${raw.message}`));
      if (raw.hint !== undefined) out(`hint: ${raw.hint}`);
    }
  }

  /** Worker exited before a terminal message (crash). Surfaced in BOTH modes — a bare non-zero exit code with no output is undebuggable. */
  printWorkerExit(code: number | null): void {
    const { out, colors, jsonRenderer } = this.opts;
    const message = `worker exited with code ${code ?? "null"} before reporting a result`;
    if (jsonRenderer) out(JSON.stringify({ error: { code: "WORKER_EXIT", message } }));
    else out(colors.alert(message));
  }

  printTotal(elapsedMs: number): void {
    const { out, colors, jsonRenderer } = this.opts;
    if (!jsonRenderer) {
      out(colors.bold(`total ${fmtDuration(elapsedMs)}`));
    }
  }
}
