/**
 * Codegraph `PHASE:` records reach an injected `PipelinePhaseLog` (bd
 * tea-rags-mcp-msbg7).
 *
 * Under `DEBUG=1 index-codebase --json` the pipeline log file is the one place
 * diagnostics land, and every codegraph-trajectory phase record used to bypass
 * it through a bare `console.error`. With a phase log injected, the record goes
 * to the port and NOT to stderr directly; without one, the stderr record stays
 * (the sibling timing tests pin that shape).
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it, vi } from "vitest";

import { DuckDbGraphClient } from "../../../../../src/core/adapters/duckdb/client.js";
import type { CodegraphCollectionCompletionContext } from "../../../../../src/core/contracts/types/codegraph-collection-completion.js";
import type { DocSection } from "../../../../../src/core/contracts/types/doc-section-splitter.js";
import type { PipelinePhaseLog } from "../../../../../src/core/contracts/types/pipeline-phase-log.js";
import { collectSymbols } from "../../../../../src/core/domains/language/kernel/collect-symbols.js";
import { DefaultSymbolIdComposer } from "../../../../../src/core/domains/language/kernel/symbol-id.js";
import { runMigrations } from "../../../../../src/core/domains/maintenance/migration/database/runner.js";
import { createDocReferenceHooks } from "../../../../../src/core/domains/trajectory/codegraph/doc-references/index.js";
import { CodegraphFileExtractor } from "../../../../../src/core/domains/trajectory/codegraph/symbols/file-extractor.js";
import { CodegraphPhaseTimings } from "../../../../../src/core/domains/trajectory/codegraph/symbols/phase-timings.js";
import { CodegraphEnrichmentProvider } from "../../../../../src/core/domains/trajectory/codegraph/symbols/provider.js";
import { InMemoryGlobalSymbolTable } from "../../../../../src/core/domains/trajectory/codegraph/symbols/symbol-table.js";
import {
  TemporalCochangeBuilder,
  type TemporalCochangeHistorySource,
} from "../../../../../src/core/domains/trajectory/codegraph/temporal/index.js";
import { setDebug } from "../../../../../src/core/primitives/diagnostics/debug-flag.js";
import { buildTestCodegraphDeps } from "./__helpers__/language-factory.js";
import { writeMixedLanguageCorpus } from "./__helpers__/mixed-language-corpus.js";

const __dirname = fileURLToPath(new URL(".", import.meta.url));
const MIG_DIR = resolve(__dirname, "../../../../../src/core/domains/maintenance/migration/database/migrations");

/** A phase log that keeps what it was handed. */
function recordingPhaseLog(): PipelinePhaseLog & { records: { name: string; data: Record<string, unknown> }[] } {
  const records: { name: string; data: Record<string, unknown> }[] = [];
  return { records, phase: (name, data) => records.push({ name, data }) };
}

/** Every stderr line naming `name`, so a test can prove the record did NOT go there. */
function stderrLinesNaming(spy: { mock: { calls: unknown[][] } }, name: string): string[] {
  return spy.mock.calls.map((call) => call.map(String).join(" ")).filter((line) => line.includes(name));
}

afterEach(() => {
  setDebug(false);
  vi.restoreAllMocks();
});

describe("PipelinePhaseLog — collection-completion hooks", () => {
  it("routes the temporal co-change hook's TEMPORAL_COCHANGE record to the injected phase log", async () => {
    setDebug(true);
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const phaseLog = recordingPhaseLog();
    const source: TemporalCochangeHistorySource = {
      open: async () => ({
        repoRoot: "/repo",
        head: "h1",
        worktreeDeletions: [],
        trackedPaths: async () => ["a.ts", "b.ts"],
        entries: async () => [],
      }),
    };
    const hook = new TemporalCochangeBuilder({ windowMonths: 6, historySource: source }, undefined, phaseLog);
    const graphDb = {
      readTemporalCochangeMeta: vi.fn(async () => null),
      replaceTemporalCochange: vi.fn(async () => {}),
    } as unknown as CodegraphCollectionCompletionContext["graphDb"];

    await hook.onCollectionComplete({ projectRoot: "/repo", graphDb });

    expect(phaseLog.records.map((r) => r.name)).toEqual(["TEMPORAL_COCHANGE"]);
    expect(phaseLog.records[0].data).toHaveProperty("status");
    expect(stderrLinesNaming(errorSpy, "TEMPORAL_COCHANGE")).toEqual([]);
  });

  it("routes the doc-reference hook's DOC_REFERENCES record to the injected phase log", async () => {
    setDebug(true);
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const phaseLog = recordingPhaseLog();
    const [hook] = createDocReferenceHooks(
      {
        splitter: {
          split: async (relPath: string, content: string): Promise<DocSection[]> => [
            { relPath, headingPath: [], startLine: 1, endLine: 1, text: content },
          ],
        },
        readProjectFile: () => "Nothing to see.",
      },
      phaseLog,
    );
    const graphDb = {
      replaceDocReferenceFiles: async () => {},
      deleteDocReferenceFiles: async () => {},
      storedDocReferenceFiles: async () => [],
      storedDocResolutionKeys: async () => [],
      readDocReferenceMeta: async () => undefined,
      writeDocReferenceMeta: async () => {},
      listAllSymbols: async () => [],
      listFileContentHashes: async () => [],
      // bd tea-rags-mcp-ltqx3: the doc drift tables.
      storedDocSectionStamps: async () => [],
      listDocTargetHashes: async () => [],
      replaceDocTargetHashes: async () => {},
      // bd tea-rags-mcp-bwilt.2: the target snapshot table.
      listDocTargetSnapshotHashes: async () => [],
    } as unknown as CodegraphCollectionCompletionContext["graphDb"];

    await hook.onCollectionComplete({
      projectRoot: "/repo",
      graphDb,
      fileContentHashes: new Map([["docs/guide.md", "g1"]]),
    });

    expect(phaseLog.records.map((r) => r.name)).toEqual(["DOC_REFERENCES"]);
    expect(phaseLog.records[0].data).toMatchObject({ status: "built" });
    expect(stderrLinesNaming(errorSpy, "DOC_REFERENCES")).toEqual([]);
  });
});

describe("PipelinePhaseLog — symbols collaborators", () => {
  it("routes the pass-1 progress record to the injected phase log", () => {
    setDebug(true);
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const phaseLog = recordingPhaseLog();
    const extractor = new CodegraphFileExtractor({
      ...({} as ConstructorParameters<typeof CodegraphFileExtractor>[0]),
      phaseTimings: new CodegraphPhaseTimings(),
      phaseLog,
    });

    extractor.recordPass1("typescript", 12, 600);

    expect(phaseLog.records.map((r) => r.name)).toEqual(["CODEGRAPH_PASS1_PROGRESS"]);
    expect(phaseLog.records[0].data).toMatchObject({ extracted: 600 });
    expect(stderrLinesNaming(errorSpy, "CODEGRAPH_PASS1_PROGRESS")).toEqual([]);
  });

  it("routes the provider's finalize-step and phase-timing records to the injected phase log", async () => {
    const dir = mkdtempSync(join(tmpdir(), "cg-phase-log-db-"));
    const root = mkdtempSync(join(tmpdir(), "cg-phase-log-repo-"));
    const client = new DuckDbGraphClient({ path: join(dir, "g.duckdb") });
    try {
      await client.init();
      await runMigrations(client, MIG_DIR);
      const corpus = writeMixedLanguageCorpus(root);
      setDebug(true);
      const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
      const phaseLog = recordingPhaseLog();
      const provider = new CodegraphEnrichmentProvider({
        graphDb: client,
        symbolTable: new InMemoryGlobalSymbolTable(),
        ...buildTestCodegraphDeps(),
        composer: new DefaultSymbolIdComposer(),
        collectSymbols,
        phaseLog,
      });

      const batch = await provider.extractFileBatch(root, corpus);
      await provider.absorbExtractedFiles(root, batch.extractions);
      await provider.finalizeSignals(root, { crossPass: true });

      const names = new Set(phaseLog.records.map((r) => r.name));
      expect(names).toContain("CODEGRAPH_FINALIZE_STEP");
      expect(names).toContain("CODEGRAPH_PHASE_TIMINGS");
      expect(stderrLinesNaming(errorSpy, "CODEGRAPH_FINALIZE_STEP")).toEqual([]);
      expect(stderrLinesNaming(errorSpy, "CODEGRAPH_PHASE_TIMINGS")).toEqual([]);
    } finally {
      await client.close();
      rmSync(dir, { recursive: true, force: true });
      rmSync(root, { recursive: true, force: true });
    }
  });
});
