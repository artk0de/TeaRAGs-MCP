/**
 * `index_codebase` and the worktree seed (bd tea-rags-mcp-k8gac): the opt-out
 * parameter reaches the run, and the response says whether — and from which
 * sibling — the first index was seeded.
 */
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import type { App, IndexStats, WorktreeSeedReport } from "../../../../../src/core/api/public/index.js";
import { registerIndexTools } from "../../../../../src/core/api/tools/code/register-index-tools.js";
import { IndexCodebaseSchema } from "../../../../../src/core/api/tools/schemas.js";

type ToolHandler = (
  args: Record<string, unknown>,
  extra: unknown,
) => Promise<{ content: { type: "text"; text: string }[] }>;

function harness(stats: IndexStats) {
  const captured = new Map<string, ToolHandler>();
  const register = vi.fn((_server: unknown, name: string, _config: unknown, handler: ToolHandler) => {
    captured.set(name, handler);
  });
  const app = {
    indexCodebase: vi.fn().mockResolvedValue(stats),
    getIndexStatus: vi.fn().mockResolvedValue({ isIndexed: true, status: "indexed" }),
  } as unknown as App;
  registerIndexTools({} as never, { app, register: register as never });
  return { handler: captured.get("index_codebase")!, app };
}

const SEEDED: WorktreeSeedReport = {
  status: "seeded",
  source: { collectionName: "code_main", project: "tea-rags", path: "/repo/main" },
  filesCopied: 1200,
  filesIndexed: 34,
  filesRemoved: 2,
  gitRefresh: "background",
  rejected: [],
};

const seededRun: IndexStats = {
  filesScanned: 36,
  filesIndexed: 34,
  chunksCreated: 90,
  durationMs: 4200,
  status: "completed",
  changeDetails: {
    filesAdded: 10,
    filesModified: 24,
    filesDeleted: 2,
    filesNewlyIgnored: 0,
    filesNewlyUnignored: 0,
    chunksAdded: 90,
    chunksDeleted: 70,
    filesRetried: 0,
  },
  worktreeSeed: SEEDED,
};

describe("index_codebase — worktree seed", () => {
  it("accepts seedFromWorktree, coercing the string forms MCP clients send", () => {
    expect(z.object(IndexCodebaseSchema).parse({ path: "/repo", seedFromWorktree: "false" }).seedFromWorktree).toBe(
      false,
    );
  });

  it("forwards the opt-out to the run", async () => {
    const { handler, app } = harness(seededRun);
    await handler({ path: "/repo/wt", seedFromWorktree: false }, {});
    expect(app.indexCodebase).toHaveBeenCalledWith(
      "/repo/wt",
      expect.objectContaining({ seedFromWorktree: false }),
      expect.any(Function),
    );
  });

  it("opens the response with the seed: which sibling, how many files copied vs embedded", async () => {
    const { handler } = harness(seededRun);
    const [{ text }] = (await handler({ path: "/repo/wt" }, {})).content;
    expect(text.startsWith("Worktree seed:\n  seeded from tea-rags (/repo/main): 1200 files copied, 34 embedded")).toBe(
      true,
    );
    expect(text).toContain("git signals: rebuilding against this worktree's history (background)");
  });

  it("says nothing about seeding for a run that was no first index", async () => {
    const { handler } = harness({ ...seededRun, worktreeSeed: undefined });
    const [{ text }] = (await handler({ path: "/repo/wt" }, {})).content;
    expect(text).not.toContain("Worktree seed");
  });
});

describe("index_codebase — partial incremental run (bd tea-rags-mcp-6l1w6)", () => {
  const cleanRun: IndexStats = { ...seededRun, worktreeSeed: undefined };

  it("warns how many files kept stale chunks, and that the next reindex retries them", async () => {
    const { handler } = harness({
      ...cleanRun,
      status: "partial",
      errors: [],
      changeDetails: { ...cleanRun.changeDetails!, filesSkippedDueToDeleteFailure: 3, filesFailedToDelete: 1 },
    });
    const [{ text }] = (await handler({ path: "/repo" }, {})).content;

    expect(text).toContain(
      "Warning: partial run — old chunks could not be deleted for 4 file(s) " +
        "(1 removed, 3 modified not re-indexed); the next reindex retries them.",
    );
    // No empty "Warnings:" block when the run carries no error strings.
    expect(text).not.toContain("Warnings:");
  });

  it("names only the counter that is set", async () => {
    const { handler } = harness({
      ...cleanRun,
      status: "partial",
      changeDetails: { ...cleanRun.changeDetails!, filesFailedToDelete: 2 },
    });
    const [{ text }] = (await handler({ path: "/repo" }, {})).content;

    expect(text).toContain("old chunks could not be deleted for 2 file(s) (2 removed);");
  });

  it("prints no warning for a completed run", async () => {
    const { handler } = harness(cleanRun);
    const [{ text }] = (await handler({ path: "/repo" }, {})).content;
    expect(text).not.toContain("Warning");
  });
});

describe("index_codebase — rustc driver line (s3i8m T9)", () => {
  const cleanRun: IndexStats = { ...seededRun, worktreeSeed: undefined };

  it("appends one driver line from the run's stats", async () => {
    const { handler } = harness({
      ...cleanRun,
      rustcDriver: { outcome: "unavailable", hint: "get a toolchain" },
    });
    const [{ text }] = (await handler({ path: "/repo" }, {})).content;

    expect(text.split("\n").filter((l) => l.startsWith("rustc driver:"))).toEqual([
      "rustc driver: unavailable — Rust call edges are static-only (lower bound); get a toolchain",
    ]);
  });

  it("appends nothing for a run without a driver status", async () => {
    const { handler } = harness(cleanRun);
    const [{ text }] = (await handler({ path: "/repo" }, {})).content;

    expect(text).not.toContain("rustc driver");
  });
});

describe("index_codebase — runtime-skipped files warning (bd tea-rags-mcp-muj77)", () => {
  const cleanRun: IndexStats = { ...seededRun, worktreeSeed: undefined };

  it("warns in one line that runtime-skipped files hold no points and are retried next run", async () => {
    const { handler } = harness({ ...cleanRun, runtimeSkippedFiles: 3 });
    const [{ text }] = (await handler({ path: "/repo" }, {})).content;

    expect(text.split("\n").filter((l) => l.includes("runtime error"))).toEqual([
      "⚠ 3 files skipped on a runtime error — no points yet; retried on the next index_codebase run",
    ]);
  });

  it("says nothing for a run without runtime skips", async () => {
    const { handler } = harness(cleanRun);
    const [{ text }] = (await handler({ path: "/repo" }, {})).content;

    expect(text).not.toContain("runtime error");
  });
});

describe("index_codebase — project-config identity drift (bd tea-rags-mcp-fl2q.1.4)", () => {
  const cleanRun: IndexStats = { ...seededRun, worktreeSeed: undefined };
  const drift = { key: "EMBEDDING_MODEL", declared: "model-b", indexed: "jina-v2", source: "config.yml" as const };

  it("carries one [config] line per drift, naming the project's force command", async () => {
    const { handler } = harness({ ...cleanRun, envDrift: [drift] });
    const [{ text }] = (await handler({ project: "alpha", path: "/repo" }, {})).content;

    expect(text.split("\n").filter((l) => l.startsWith("[config]"))).toEqual([
      "[config] declared EMBEDDING_MODEL=model-b (config.yml), index built with jina-v2 — Run: tea-rags index-codebase --project alpha --force",
    ]);
  });

  it("names the path when the run was addressed by path only", async () => {
    const { handler } = harness({ ...cleanRun, envDrift: [drift] });
    const [{ text }] = (await handler({ path: "/repo" }, {})).content;

    expect(text).toContain("Run: tea-rags index-codebase --path /repo --force");
  });

  it("forwards forceReindex so a forced run resolves in rebuild mode", async () => {
    const { handler, app } = harness(cleanRun);
    await handler({ path: "/repo", forceReindex: true }, {});

    expect(app.indexCodebase).toHaveBeenCalledWith(
      "/repo",
      expect.objectContaining({ forceReindex: true }),
      expect.any(Function),
    );
  });

  it("says nothing without drift", async () => {
    const { handler } = harness(cleanRun);
    const [{ text }] = (await handler({ path: "/repo" }, {})).content;

    expect(text).not.toContain("[config]");
  });
});

describe("index_codebase — sub-collections (bd tea-rags-mcp-fl2q.2.10)", () => {
  const cleanRun: IndexStats = { ...seededRun, worktreeSeed: undefined };

  it("accepts a collection name and forwards it to the run", async () => {
    expect(z.object(IndexCodebaseSchema).parse({ collection: "docs" }).collection).toBe("docs");
    const { handler, app } = harness(cleanRun);
    await handler({ path: "/repo", collection: "docs" }, {});

    expect(app.indexCodebase).toHaveBeenCalledWith(
      "/repo",
      expect.objectContaining({ collection: "docs" }),
      expect.any(Function),
    );
  });

  it("leaves collection out of the options when none was given", async () => {
    const { handler, app } = harness(cleanRun);
    await handler({ path: "/repo" }, {});

    expect(vi.mocked(app.indexCodebase).mock.calls[0][1]).not.toHaveProperty("collection");
  });

  it("renders one line per collection outcome and one per orphan", async () => {
    const { handler } = harness({
      ...cleanRun,
      collections: [
        { collection: "main", collectionName: "code_a", status: "completed", filesRouted: 10, chunksCount: 40 },
        {
          collection: "docs",
          collectionName: "docs_a",
          status: "failed",
          filesRouted: 3,
          error: { code: "EMBED", message: "boom" },
        },
      ],
      orphanCollections: ["old"],
    });
    const [{ text }] = (await handler({ project: "alpha", path: "/repo" }, {})).content;

    expect(text.split("\n").filter((l) => /^(main|docs|orphan)/.test(l))).toEqual([
      "main: completed · 10 files · 40 chunks",
      "docs: failed · 3 files · 0 chunks — EMBED: boom",
      "orphan collection old — Run: tea-rags collections remove alpha old",
    ]);
  });

  it("prints no collection lines for a single-collection run", async () => {
    const { handler } = harness(cleanRun);
    const [{ text }] = (await handler({ path: "/repo" }, {})).content;

    expect(text).not.toContain("orphan collection");
    expect(text).not.toContain("files ·");
  });
});
