// src/bootstrap/transport/in-process-session.ts
import { createConfiguredServer } from "../factory.js";
import { connectInProcessClient, type InProcessToolSession } from "./in-memory.js";
import { prepareMcpServerRuntime } from "./server-runtime.js";
import { releaseWithin } from "./stdio.js";

/** Upper bound on how long `close()` waits for the AppContext to release. */
const RELEASE_TIMEOUT_MS = 5_000;

/**
 * Open a client session on a freshly built tea-rags MCP server in THIS
 * process (bd tea-rags-mcp-8vy3o) — the substrate of `tea-rags call`.
 *
 * The server is the one `tea-rags server` serves: same runtime preparation
 * (`prepareMcpServerRuntime`), same `createConfiguredServer`, so the tool set,
 * the codegraph gating, the schemas, the error middleware and the formatters
 * are the production ones. The differences follow from answering once: the
 * auto-update trigger stays off (`ConfiguredServerOptions.autoUpdate`), and no
 * working tree is watched (`McpServerRuntimeOptions.watchWorkingTrees`).
 * `ConfiguredServerOptions.clientHidesStructuredContent` is `false`: the CLI
 * renders `structuredContent` itself, so a shell that carries ZCode's
 * `ZCODE_APP_VERSION` must not get the answer repeated as text.
 *
 * `close()` disconnects both transport ends and then releases the AppContext
 * (registry watcher, embedded-Qdrant ref, codegraph pools, git children),
 * bounded so a hanging release cannot keep a one-shot CLI alive.
 */
export async function openInProcessMcpSession(): Promise<InProcessToolSession> {
  const { config, ctx, promptsConfig } = await prepareMcpServerRuntime({
    watchWorkingTrees: false,
    eagerManagedPoolStart: false,
  });
  const server = createConfiguredServer(ctx, promptsConfig, {
    autoUpdate: false,
    clientHidesStructuredContent: false,
    experimentalLocate: config.experimentalLocateEnable,
    // The same cwd `prepareCallProjectEnv` replays the project env from (bd d0z7b.8).
    ambientCwd: process.cwd(),
  });
  const session = await connectInProcessClient(server);

  let released: Promise<void> | undefined;
  return {
    listTools: session.listTools,
    callTool: session.callTool,
    readResource: session.readResource,
    listResources: session.listResources,
    listResourceTemplates: session.listResourceTemplates,
    close: async () => {
      released ??= (async () => {
        await session.close();
        await releaseWithin(ctx.cleanup, RELEASE_TIMEOUT_MS);
      })();
      return released;
    },
  };
}
