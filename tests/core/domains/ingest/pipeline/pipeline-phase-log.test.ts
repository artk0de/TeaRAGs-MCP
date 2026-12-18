/**
 * The pipelineLog-backed `PipelinePhaseLog` and the log-session handoff that
 * lets an enrichment worker thread append to the main thread's log file (bd
 * tea-rags-mcp-msbg7).
 *
 * A worker thread loads its own copy of the debug-log module, so its
 * `pipelineLog` singleton has no log file; the main thread's session (file path
 * + session start) rides every enrichment call envelope and the worker adopts
 * it, so a codegraph phase record lands in the SAME file with the SAME
 * `[+t] [Codegraph] PHASE: NAME | {json}` shape as the ingest domain's own.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setDebug } from "../../../../../src/core/primitives/diagnostics/debug-flag.js";

vi.mock("node:fs", () => ({
  appendFileSync: vi.fn(),
  existsSync: vi.fn(() => true),
  mkdirSync: vi.fn(),
}));

setDebug(true);

const { pipelineLog, initDebugLogger, createPipelinePhaseLog } =
  await import("../../../../../src/core/domains/ingest/pipeline/infra/debug-log/index.js");
const fs = await import("node:fs");

initDebugLogger({
  logsDir: "/tmp/test-phase-logs",
  getConfigDump: () => ({}),
  getConcurrency: () => ({ pipelineConcurrency: 1, chunkerPoolSize: 4, gitChunkConcurrency: 10 }),
});

/** Every line appended to `path`. */
function linesWrittenTo(path: string): string[] {
  return vi
    .mocked(fs.appendFileSync)
    .mock.calls.filter((call) => call[0] === path)
    .map((call) => String(call[1]));
}

describe("createPipelinePhaseLog (bd tea-rags-mcp-msbg7)", () => {
  beforeEach(() => {
    setDebug(true);
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(fs.appendFileSync).mockClear();
  });

  afterEach(() => {
    setDebug(true);
    vi.restoreAllMocks();
  });

  it("writes a phase record to the pipeline log file as `[Codegraph] PHASE: NAME | {json}`", () => {
    createPipelinePhaseLog().phase("CODEGRAPH_PHASE_TIMINGS", { elapsedMs: 7 });

    const logPath = pipelineLog.getLogPath();
    expect(logPath).toMatch(/^\/tmp\/test-phase-logs\/pipeline-.+\.log$/);
    const lines = linesWrittenTo(logPath!);
    expect(
      lines.some((l) => /^\[[^\]]+\] \[Codegraph\] PHASE: CODEGRAPH_PHASE_TIMINGS \| \{"elapsedMs":7\}\n$/.test(l)),
    ).toBe(true);
  });

  it("writes nothing when DEBUG is off", () => {
    setDebug(false);
    createPipelinePhaseLog().phase("CODEGRAPH_PHASE_TIMINGS", { elapsedMs: 7 });

    expect(vi.mocked(fs.appendFileSync)).not.toHaveBeenCalled();
  });
});

describe("pipeline log session handoff (bd tea-rags-mcp-msbg7)", () => {
  beforeEach(() => {
    setDebug(true);
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(fs.appendFileSync).mockClear();
  });

  afterEach(() => {
    setDebug(true);
    vi.restoreAllMocks();
  });

  it("exports the session's log file and start time under DEBUG", () => {
    const session = pipelineLog.exportSession();

    expect(session).toBeDefined();
    expect(session!.logPath).toBe(pipelineLog.getLogPath());
    expect(typeof session!.sessionStartMs).toBe("number");
  });

  it("exports no session when DEBUG is off", () => {
    setDebug(false);
    expect(pipelineLog.exportSession()).toBeUndefined();
  });

  // Last: it re-points the module singleton, as the worker thread does.
  it("appends to an adopted session's file, with no second session header", () => {
    const adopted = "/tmp/main-thread/pipeline-adopted.log";
    pipelineLog.adoptSession({ logPath: adopted, sessionStartMs: Date.now() - 5_000 });

    createPipelinePhaseLog().phase("CODEGRAPH_PASS2_PROGRESS", { processed: 1 });

    const lines = linesWrittenTo(adopted);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/\[Codegraph\] PHASE: CODEGRAPH_PASS2_PROGRESS \| \{"processed":1\}/);
    expect(pipelineLog.getLogPath()).toBe(adopted);
  });
});
