/**
 * bd tea-rags-mcp-xjw2c — a `project` or `path` LIST is explicit addressing (an
 * ad-hoc group): the cwd must not be injected, or it would become every
 * target's tree. A collection list beside one project still gets the cwd.
 */
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import type { CollectionEntry } from "../../../../../src/core/api/public/index.js";
import type { AmbientWorkingTree } from "../../../../../src/core/api/tools/middleware/ambient-working-tree.js";
import { createRegisterTool } from "../../../../../src/core/api/tools/middleware/error-handler.js";

const CWD = "/work/registered-project/sub";
const OK = { content: [{ type: "text" as const, text: "ok" }] };
const ENTRY = { collectionName: "code_x", path: "/work/registered-project" } as CollectionEntry;
const readTool = {
  description: "read",
  inputSchema: { path: z.unknown(), project: z.unknown(), collection: z.unknown() },
  annotations: { readOnlyHint: true },
};

function registerAndGetHandler(ambient: AmbientWorkingTree): {
  handler: ReturnType<typeof vi.fn>;
  call: (args: Record<string, unknown>) => Promise<unknown>;
} {
  const registerTool = vi.fn();
  const handler = vi.fn().mockResolvedValue(OK);
  createRegisterTool(undefined, ambient)({ registerTool } as any, "a_tool", readTool as any, handler as any);
  const wrapped = registerTool.mock.calls[0][2] as (args: unknown, extra: unknown) => Promise<unknown>;
  return { handler, call: async (args) => wrapped(args, {}) };
}

describe("ambient working tree — project / path lists (xjw2c)", () => {
  it.each([{ project: ["a", "b"] }, { path: ["/x", "/y"] }, { project: ["a"] }, { path: ["/x"] }])(
    "treats %o as explicit addressing — no cwd path",
    async (listed) => {
      const ambient: AmbientWorkingTree = { cwd: CWD, resolveIndexEntry: vi.fn().mockReturnValue(ENTRY) };
      const { handler, call } = registerAndGetHandler(ambient);

      await call({ query: "q", ...listed });

      expect(ambient.resolveIndexEntry).not.toHaveBeenCalled();
      expect(handler.mock.calls[0][0]).toEqual({ query: "q", ...listed });
    },
  );

  it("an empty list addresses nothing — the cwd still applies", async () => {
    const ambient: AmbientWorkingTree = { cwd: CWD, resolveIndexEntry: vi.fn().mockReturnValue(ENTRY) };
    const { handler, call } = registerAndGetHandler(ambient);

    await call({ query: "q", project: [] });

    expect(handler.mock.calls[0][0]).toEqual({ query: "q", project: [], path: CWD });
  });

  it("a collection list with no project still gets the cwd as its project", async () => {
    const ambient: AmbientWorkingTree = { cwd: CWD, resolveIndexEntry: vi.fn().mockReturnValue(ENTRY) };
    const { handler, call } = registerAndGetHandler(ambient);

    await call({ query: "q", collection: ["main", "docs"] });

    expect(handler.mock.calls[0][0]).toEqual({ query: "q", collection: ["main", "docs"], path: CWD });
  });
});
