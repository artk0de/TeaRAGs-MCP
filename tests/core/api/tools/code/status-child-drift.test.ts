/**
 * get_index_status renders a sub-collection's identity drift with its scoped
 * remedy (bd tea-rags-mcp-bp46g.2): a child line under the project's
 * `## Collections` block, and `## Drift` on a named child's own status.
 */

import { describe, expect, it, vi } from "vitest";

import type { App, ProjectCollectionsStatus } from "../../../../../src/core/api/public/index.js";
import { registerStatusTools } from "../../../../../src/core/api/tools/code/register-status-tools.js";

type ToolHandler = (
  args: Record<string, unknown>,
  extra: unknown,
) => Promise<{ content: { type: string; text: string }[] }>;

const ROOT = "/tmp/tea-rags-fake-status-bp46g2";
const PARENT = "code_sta00002";
const DRIFT_LINE =
  "docs: [config] declared EMBEDDING_MODEL=model-docs-next (collections.yml), index built with model-docs" +
  " — Run: tea-rags index-codebase --project proj --collection docs --force";
const docsDrift = {
  key: "EMBEDDING_MODEL",
  declared: "model-docs-next",
  indexed: "model-docs",
  source: "collections.yml" as const,
};

function statusTool(status: Record<string, unknown>): ToolHandler {
  const captured = new Map<string, ToolHandler>();
  const register = vi.fn((_server: unknown, name: string, _config: unknown, handler: ToolHandler) => {
    captured.set(name, handler);
  });
  const app = {
    getIndexStatus: vi.fn().mockResolvedValue(status),
    checkIndexDrift: vi.fn().mockResolvedValue(null),
    resolveProject: vi.fn().mockResolvedValue({ path: ROOT }),
    listProjects: vi.fn().mockResolvedValue({ projects: [{ name: "proj", path: ROOT, collectionName: PARENT }] }),
  } as unknown as App;
  registerStatusTools({} as Parameters<typeof registerStatusTools>[0], { app, register: register as never });
  return captured.get("get_index_status")!;
}

describe("get_index_status — sub-collection identity drift (bp46g.2)", () => {
  it("the project's status prints the child's drift line with its scoped remedy", async () => {
    const subCollections: ProjectCollectionsStatus = {
      alias: "proj",
      children: [
        {
          name: "docs",
          filesCount: 12,
          indexedAt: "2026-12-16T10:00:00.000Z",
          routingChanged: false,
          envDrift: [docsDrift],
        },
      ],
      orphans: [],
      routingChanged: false,
    };
    const indexed = { status: "indexed", isIndexed: true, collectionName: PARENT, chunksCount: 3, subCollections };
    const out = await statusTool(indexed)({ path: ROOT }, {});
    expect(out.content[0].text).toContain(DRIFT_LINE);
  });

  it("a named child's own status prints its drift under ## Drift, not in the JSON", async () => {
    const childStatus = {
      status: "indexed",
      isIndexed: true,
      collectionName: `${PARENT}__docs`,
      chunksCount: 300,
      envDrift: [docsDrift],
    };
    const out = await statusTool(childStatus)({ path: ROOT, project: "proj", collection: "docs" }, {});
    const { text } = out.content[0];
    expect(text).toContain(`## Drift\n${DRIFT_LINE}`);
    expect(text).not.toContain('"envDrift"');
  });
});
