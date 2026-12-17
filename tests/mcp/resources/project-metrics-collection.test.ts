/** `tea-rags://project/{alias}/metrics?collection=<name>` (bd tea-rags-mcp-0unfu). */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { afterEach, describe, expect, it, vi } from "vitest";

import { connectInProcessClient, type InProcessToolSession } from "../../../src/bootstrap/transport/in-memory.js";
import { UnknownSubCollectionError, type App } from "../../../src/core/api/public/index.js";
import { registerAllResources } from "../../../src/mcp/resources/index.js";
import { fixtureApp, fixtureMetrics } from "./project/fixture.js";

describe("tea-rags://project/{alias}/metrics — collection selector (0unfu)", () => {
  let session: InProcessToolSession | undefined;

  afterEach(async () => {
    await session?.close();
    session = undefined;
  });

  async function read(app: App, uri: string): Promise<string> {
    const server = new McpServer({ name: "tea-rags-test", version: "0.0.0" });
    registerAllResources(server, app);
    session = await connectInProcessClient(server);
    const [first] = (await session.readResource(uri)).contents;
    return "text" in first ? first.text : "";
  }

  it("advertises the collection query parameter", async () => {
    const server = new McpServer({ name: "tea-rags-test", version: "0.0.0" });
    registerAllResources(server, fixtureApp());
    session = await connectInProcessClient(server);
    const templates = (await session.listResourceTemplates()).filter((t) => t.uriTemplate.includes("/metrics"));
    expect(templates[0]?.uriTemplate).toContain("collection");
  });

  it("reads the named sub-collection's metrics and names it in the heading", async () => {
    const app = fixtureApp();
    const getIndexMetrics = vi.fn().mockResolvedValue(fixtureMetrics());
    (app as { getIndexMetrics: unknown }).getIndexMetrics = getIndexMetrics;
    const text = await read(app, "tea-rags://project/fixture/metrics?collection=docs&section=thresholds");
    expect(getIndexMetrics).toHaveBeenCalledWith("/repo/fixture", { workingTreeMarker: false, collection: "docs" });
    expect(text.split("\n")[0]).toBe("# tea-rags metrics — fixture · collection docs");
  });

  it("without the selector the metrics read carries no collection (pin)", async () => {
    const app = fixtureApp();
    const getIndexMetrics = vi.fn().mockResolvedValue(fixtureMetrics());
    (app as { getIndexMetrics: unknown }).getIndexMetrics = getIndexMetrics;
    await read(app, "tea-rags://project/fixture/metrics?section=thresholds");
    expect(getIndexMetrics).toHaveBeenCalledWith("/repo/fixture", { workingTreeMarker: false });
  });

  it("an unknown sub-collection answers with the typed error, not empty metrics", async () => {
    const app = fixtureApp();
    (app as { getIndexMetrics: unknown }).getIndexMetrics = vi
      .fn()
      .mockRejectedValue(new UnknownSubCollectionError("fixture", "nope", ["main", "docs"]));
    const text = await read(app, "tea-rags://project/fixture/metrics?collection=nope");
    expect(text).toContain("INPUT_UNKNOWN_SUB_COLLECTION");
    expect(text).toContain("Declared: main, docs");
  });
});
