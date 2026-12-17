/** `get_index_metrics` — `collection` param (bd tea-rags-mcp-0unfu). */

import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import type { App } from "../../../../../src/core/api/public/index.js";
import { registerStatusTools } from "../../../../../src/core/api/tools/code/register-status-tools.js";
import { GetIndexMetricsSchema, SINGLE_COLLECTION_ONLY_MESSAGE } from "../../../../../src/core/api/tools/schemas.js";

type ToolHandler = (args: Record<string, unknown>, extra: unknown) => Promise<{ content: { text: string }[] }>;

const ROOT = "/tmp/tea-rags-fake-metrics-0unfu";

function capture() {
  const captured = new Map<string, ToolHandler>();
  const register = vi.fn((_s: unknown, name: string, _c: unknown, handler: ToolHandler) => {
    captured.set(name, handler);
  });
  const getIndexMetrics = vi.fn().mockResolvedValue({ collection: "code_x", distributions: { language: {} } });
  const app = { getIndexMetrics } as unknown as App;
  registerStatusTools({} as Parameters<typeof registerStatusTools>[0], { app, register: register as never });
  return { handler: captured.get("get_index_metrics")!, getIndexMetrics };
}

describe("get_index_metrics — collection param (0unfu)", () => {
  it("passes a sub-collection name to app.getIndexMetrics", async () => {
    const { handler, getIndexMetrics } = capture();
    await handler({ path: ROOT, collection: "docs" }, {});
    expect(getIndexMetrics).toHaveBeenCalledWith(ROOT, { collection: "docs" });
  });

  it("calls getIndexMetrics without options when collection is omitted (pin)", async () => {
    const { handler, getIndexMetrics } = capture();
    await handler({ path: ROOT }, {});
    expect(getIndexMetrics).toHaveBeenCalledWith(ROOT);
  });

  it("the schema accepts one name", () => {
    expect(z.object(GetIndexMetricsSchema).safeParse({ project: "proj", collection: "docs" }).success).toBe(true);
  });

  it("the schema refuses a collection list with the single-collection message", () => {
    const parsed = z.object(GetIndexMetricsSchema).safeParse({ project: "proj", collection: ["docs", "main"] });
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues[0]?.message).toBe(SINGLE_COLLECTION_ONLY_MESSAGE);
  });

  it("the collection hint is ≤ 20 words", () => {
    const hint = GetIndexMetricsSchema.collection.description ?? "";
    expect(hint.length).toBeGreaterThan(0);
    expect(hint.split(/\s+/).length).toBeLessThanOrEqual(20);
  });
});
