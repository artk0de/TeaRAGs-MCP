import { describe, expect, it, vi } from "vitest";

import type { App } from "../../../../src/core/api/index.js";
import { registerProjectTools } from "../../../../src/core/api/tools/list-projects.js";
import { registerRegisterGroupTool } from "../../../../src/core/api/tools/register-group.js";
import { registerUnregisterGroupTool } from "../../../../src/core/api/tools/unregister-group.js";

type CapturedTool = {
  name: string;
  config: {
    title?: string;
    description?: string;
    inputSchema?: Record<string, { safeParse: (v: unknown) => { success: boolean } }>;
    annotations?: Record<string, unknown>;
  };
  handler: (args: Record<string, unknown>, extra: unknown) => Promise<{ content: { text: string }[] }>;
};

function makeHarness() {
  const captured: CapturedTool[] = [];
  const register = vi.fn((_server, name, config, handler) => {
    captured.push({ name, config, handler });
  });
  const app = {
    registerGroup: vi.fn().mockResolvedValue({ name: "stack", projects: ["web", "api"] }),
    unregisterGroup: vi.fn().mockResolvedValue({ name: "stack", removed: true }),
    getProjectListing: vi.fn().mockResolvedValue({
      projects: [{ name: "web", path: "/repo/web", collectionName: "code_web" }],
      groups: { stack: ["web", "api"], docs: ["api"] },
    }),
  } as unknown as App;
  const server = {} as Parameters<typeof registerRegisterGroupTool>[0];
  registerRegisterGroupTool(server, { app, register });
  registerUnregisterGroupTool(server, { app, register });
  registerProjectTools(server, { app, register });
  const tool = (name: string): CapturedTool => {
    const found = captured.find((t) => t.name === name);
    if (!found) throw new Error(`tool ${name} not registered`);
    return found;
  };
  return { app, tool };
}

describe("register_group / unregister_group tools", () => {
  it("register_group delegates {name, projects} to app.registerGroup and returns its result", async () => {
    const { app, tool } = makeHarness();
    const result = await tool("register_group").handler({ name: "stack", projects: ["web", "api"] }, {});
    expect(app.registerGroup).toHaveBeenCalledWith({ name: "stack", projects: ["web", "api"] });
    expect(JSON.parse(result.content[0].text)).toEqual({ name: "stack", projects: ["web", "api"] });
  });

  it("register_group schema: name matches PROJECT_NAME_RE, projects is a non-empty alias list", () => {
    const schema = makeHarness().tool("register_group").config.inputSchema!;
    expect(schema.name.safeParse("Bad Name").success).toBe(false);
    expect(schema.name.safeParse("stack-1").success).toBe(true);
    expect(schema.projects.safeParse([]).success).toBe(false);
    expect(schema.projects.safeParse(["web"]).success).toBe(true);
  });

  it("unregister_group delegates {name} to app.unregisterGroup", async () => {
    const { app, tool } = makeHarness();
    const result = await tool("unregister_group").handler({ name: "stack" }, {});
    expect(app.unregisterGroup).toHaveBeenCalledWith({ name: "stack" });
    expect(JSON.parse(result.content[0].text)).toEqual({ name: "stack", removed: true });
    expect(tool("unregister_group").config.annotations).toMatchObject({ destructiveHint: true });
  });

  it("descriptions are one line each", () => {
    const { tool } = makeHarness();
    for (const name of ["register_group", "unregister_group"]) {
      const description = tool(name).config.description!;
      expect(description.length).toBeGreaterThan(20);
      expect(description).not.toContain("\n");
    }
  });

  it("list_projects renders groups as `Groups: <name> → a, b` lines", async () => {
    const result = await makeHarness().tool("list_projects").handler({}, {});
    const [{ text }] = result.content;
    expect(text).toContain("Groups: stack → web, api");
    expect(text).toContain("Groups: docs → api");
  });
});
