/**
 * `index_codebase` response text over the run outcomes an agent must act on:
 * an incremental run that ignored / unignored / retried / repaired files and
 * shrank the chunk set, a partial run with failed deletes and warnings, a
 * failed run, and the progress lines streamed to stderr while it runs.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import type { App, IndexStats } from "../../../../../src/core/api/public/index.js";
import { registerIndexTools } from "../../../../../src/core/api/tools/code/register-index-tools.js";

type ToolHandler = (
  args: Record<string, unknown>,
  extra: unknown,
) => Promise<{ content: { type: "text"; text: string }[] }>;

type ProgressCallback = (p: { phase: string; percentage: number; message: string }) => void;

function harness(stats: IndexStats, progress: Parameters<ProgressCallback>[0][] = []) {
  const captured = new Map<string, ToolHandler>();
  const register = vi.fn((_server: unknown, name: string, _config: unknown, handler: ToolHandler) => {
    captured.set(name, handler);
  });
  const app = {
    indexCodebase: vi.fn(async (_path: string, _opts: unknown, onProgress?: ProgressCallback) => {
      for (const p of progress) onProgress?.(p);
      return stats;
    }),
    getIndexStatus: vi.fn().mockResolvedValue({ isIndexed: true, status: "indexed" }),
  } as unknown as App;
  registerIndexTools({} as never, { app, register: register as never });
  return captured.get("index_codebase")!;
}

const details = {
  filesAdded: 2,
  filesModified: 3,
  filesDeleted: 1,
  filesNewlyIgnored: 4,
  filesNewlyUnignored: 5,
  chunksAdded: 10,
  chunksDeleted: 25,
  filesRetried: 6,
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("index_codebase — response report", () => {
  it("an incremental run lists every changed-file class and a negative chunk delta", async () => {
    const handler = harness({
      filesScanned: 20,
      filesIndexed: 5,
      chunksCreated: 10,
      durationMs: 4200,
      status: "completed",
      changeDetails: { ...details, filesHolesRepaired: 7 },
    });

    const [{ text }] = (await handler({ path: "/repo" }, {})).content;

    expect(text).toContain("Incremental re-index complete:");
    expect(text).toContain("- Files: +2 ~3 -1");
    expect(text).toContain("Newly ignored: 4");
    expect(text).toContain("Newly unignored: 5");
    expect(text).toContain("Retried (quarantined): 6");
    expect(text).toContain("Index holes repaired: 7");
    expect(text).toContain("- Chunks: +10 -25 (net: -15)");
    expect(text).toContain("- Duration: 4.2s");
  });

  it("a run whose only change is a quarantine retry still reports as incremental", async () => {
    const handler = harness({
      filesScanned: 20,
      filesIndexed: 1,
      chunksCreated: 2,
      durationMs: 1000,
      status: "completed",
      changeDetails: {
        ...details,
        filesAdded: 0,
        filesModified: 0,
        filesDeleted: 0,
        filesNewlyIgnored: 0,
        filesNewlyUnignored: 0,
        filesRetried: 1,
        chunksAdded: 2,
        chunksDeleted: 0,
      },
    });

    const [{ text }] = (await handler({ path: "/repo" }, {})).content;

    expect(text).not.toContain("No changes detected");
    expect(text).toContain("Retried (quarantined): 1");
    expect(text).not.toContain("Newly ignored");
    expect(text).toContain("(net: +2)");
  });

  it("a partial run appends the failed-delete warning and the run's warnings", async () => {
    const handler = harness({
      filesScanned: 20,
      filesIndexed: 3,
      chunksCreated: 6,
      durationMs: 2000,
      status: "partial",
      errors: ["embedding timeout on a.ts", "embedding timeout on b.ts"],
      changeDetails: { ...details, filesFailedToDelete: 2, filesSkippedDueToDeleteFailure: 1 },
    });

    const [{ text }] = (await handler({ path: "/repo" }, {})).content;

    expect(text).toContain("2 removed");
    expect(text).toContain("1 modified not re-indexed");
    expect(text).toContain("Warnings:\nembedding timeout on a.ts\nembedding timeout on b.ts");
  });

  it("a failed run replaces the summary with its errors", async () => {
    const handler = harness({
      filesScanned: 0,
      filesIndexed: 0,
      chunksCreated: 0,
      durationMs: 10,
      status: "failed",
      errors: ["Qdrant unreachable"],
    });

    const [{ text }] = (await handler({ path: "/repo" }, {})).content;

    expect(text).toMatch(/^Indexing failed:\nQdrant unreachable/);
    expect(text).not.toContain("Indexed 0/0 files");
  });

  it("streams each progress event to stderr as '[phase] pct% - message'", async () => {
    const lines: string[] = [];
    vi.spyOn(console, "error").mockImplementation((line: unknown) => {
      lines.push(String(line));
    });
    const handler = harness(
      { filesScanned: 2, filesIndexed: 2, chunksCreated: 4, durationMs: 500, status: "completed" },
      [
        { phase: "scanning", percentage: 10, message: "2 files" },
        { phase: "embedding", percentage: 80, message: "4 chunks" },
      ],
    );

    const [{ text }] = (await handler({ path: "/repo" }, {})).content;

    expect(lines).toEqual(["[scanning] 10% - 2 files", "[embedding] 80% - 4 chunks"]);
    expect(text).toContain("Indexed 2/2 files (4 chunks) in 0.5s");
  });
});
