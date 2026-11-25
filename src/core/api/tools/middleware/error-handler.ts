/**
 * MCP error handler middleware — catches errors from tool handlers
 * and formats them as MCP-compatible error responses.
 *
 * When HealthProbes are provided, infra errors (Ollama/Qdrant unavailable)
 * are enriched with the health status of the OTHER service so agents get
 * full infrastructure context in a single error response.
 */

import type { McpServer, ToolCallback } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { AnySchema, ZodRawShapeCompat } from "@modelcontextprotocol/sdk/server/zod-compat.js";
import type { RequestHandlerExtra } from "@modelcontextprotocol/sdk/shared/protocol.js";
import type { ServerNotification, ServerRequest, ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";

import { TeaRagsError, UnknownError } from "../../public/index.js";
import { withAnswerBanner } from "../answer-banner.js";
import type { McpToolResult } from "../format.js";
import { enforceResponseBudget, type ResponseRowsPolicy } from "../response-budget.js";
import { withAmbientWorkingTree, type AmbientWorkingTree } from "./ambient-working-tree.js";

type McpExtra = RequestHandlerExtra<ServerRequest, ServerNotification>;

/** Health probe functions injected from bootstrap. */
export interface HealthProbes {
  checkQdrant: () => Promise<boolean>;
  checkEmbedding: () => Promise<boolean>;
  qdrantUrl: string;
  embeddingProvider: string;
  embeddingUrl?: string;
}

const QDRANT_INFRA_ERROR_CODES = new Set([
  "INFRA_QDRANT_UNAVAILABLE",
  "INFRA_QDRANT_STARTING",
  "INFRA_QDRANT_RECOVERING",
]);
const EMBEDDING_INFRA_ERROR_CODES = new Set(["INFRA_OLLAMA_UNAVAILABLE", "INFRA_LLAMA_SERVER_UNAVAILABLE"]);

async function enrichWithHealthContext(error: TeaRagsError, probes: HealthProbes): Promise<string> {
  const base = error.toUserMessage();
  const isQdrantError = QDRANT_INFRA_ERROR_CODES.has(error.code);
  const isEmbeddingError = EMBEDDING_INFRA_ERROR_CODES.has(error.code);
  if (!isQdrantError && !isEmbeddingError) return base;

  try {
    // Probe the OTHER service
    const otherHealthy = isQdrantError ? await probes.checkEmbedding() : await probes.checkQdrant();

    // For "starting"/"recovering" Qdrant errors the daemon IS alive — label
    // accordingly instead of lumping them under "unavailable".
    const qdrantLabel =
      error.code === "INFRA_QDRANT_STARTING"
        ? "starting"
        : error.code === "INFRA_QDRANT_RECOVERING"
          ? "recovering"
          : error.code === "INFRA_QDRANT_UNAVAILABLE"
            ? "unavailable"
            : otherHealthy
              ? "available"
              : "unavailable";
    const embeddingLabel = isEmbeddingError ? "unavailable" : otherHealthy ? "available" : "unavailable";
    const embeddingUrl = probes.embeddingUrl ? ` (${probes.embeddingUrl})` : "";

    return (
      `${base}\n\n` +
      `Infrastructure status:\n` +
      `  Qdrant: ${qdrantLabel} (${probes.qdrantUrl})\n` +
      `  Embedding (${probes.embeddingProvider}): ${embeddingLabel}${embeddingUrl}`
    );
  } catch {
    return base;
  }
}

/**
 * Log a tool failure to stderr. A caller error — a typed error below 500
 * (missing / invalid argument, unknown project) — is one line, code and
 * message: the answer already carries the hint, and a stack trace there only
 * buries it (bd tea-rags-mcp-xj38o — `tea-rags call` routes this log to the
 * same stderr as the answer). A server-side typed error or an unknown throw
 * keeps its full detail: that stack is what diagnoses it.
 */
function logToolError(e: unknown): void {
  if (e instanceof TeaRagsError && e.httpStatus < 500) {
    console.error(`[MCP] Tool error: [${e.code}] ${e.message}`);
    return;
  }
  console.error("[MCP] Tool error:", e);
}

/**
 * Wraps an MCP tool handler with standardized error handling.
 *
 * - TeaRagsError instances are formatted via `toUserMessage()`.
 * - Unknown errors are wrapped in `UnknownError` first.
 * - All errors are logged to stderr before formatting — caller errors as one
 *   line, everything else with its full detail (`logToolError`).
 * - When healthProbes provided, infra errors include cross-service health context.
 */
export function errorHandlerMiddleware<T>(
  handler: (args: T, extra: McpExtra) => Promise<McpToolResult>,
  healthProbes?: HealthProbes,
): (args: T, extra: McpExtra) => Promise<McpToolResult> {
  return async (args: T, extra: McpExtra): Promise<McpToolResult> => {
    try {
      return await handler(args, extra);
    } catch (e) {
      logToolError(e);

      if (e instanceof TeaRagsError) {
        const text = healthProbes ? await enrichWithHealthContext(e, healthProbes) : e.toUserMessage();
        return {
          content: [{ type: "text", text }],
          isError: true,
        };
      }

      const unknown = new UnknownError(e);
      return {
        content: [{ type: "text", text: unknown.toUserMessage() }],
        isError: true,
      };
    }
  };
}

/**
 * Tool config matching McpServer.registerTool's second parameter.
 * Defined locally to avoid issues with extracting types from the generic method.
 */
interface SafeToolConfig<
  InputArgs extends undefined | ZodRawShapeCompat | AnySchema = undefined,
  OutputArgs extends ZodRawShapeCompat | AnySchema = ZodRawShapeCompat,
> {
  title?: string;
  description?: string;
  inputSchema?: InputArgs;
  outputSchema?: OutputArgs;
  annotations?: ToolAnnotations;
  _meta?: Record<string, unknown>;
  /** Row declaration the response budget guard trims by; absent = answer passes unguarded. Never reaches the SDK. */
  responseRows?: ResponseRowsPolicy;
}

type McpHandler = (args: unknown, extra: McpExtra) => Promise<McpToolResult>;

/**
 * Split the SDK config from the tool's response budget declaration and put the
 * guard (bd tea-rags-mcp-c01gm) around the handler — inside the error
 * middleware, so an error answer is never trimmed.
 */
function withResponseBudget<C extends { responseRows?: ResponseRowsPolicy }>(
  name: string,
  config: C,
  handler: McpHandler,
): { sdkConfig: Omit<C, "responseRows">; handler: McpHandler } {
  const { responseRows, ...sdkConfig } = config;
  if (!responseRows) return { sdkConfig, handler };
  return {
    sdkConfig,
    handler: async (args, extra) => enforceResponseBudget(await handler(args, extra), name, args, responseRows),
  };
}

/**
 * Registers an MCP tool with automatic error handling middleware.
 *
 * Drop-in replacement for `server.registerTool(name, config, handler)`.
 * The handler is wrapped with `errorHandlerMiddleware` before registration.
 *
 * McpToolResult is structurally compatible with CallToolResult — both have
 * `content` and optional `isError`. The cast at the SDK boundary is safe.
 */
export function registerToolSafe<
  OutputArgs extends ZodRawShapeCompat | AnySchema,
  InputArgs extends undefined | ZodRawShapeCompat | AnySchema = undefined,
>(
  server: McpServer,
  name: string,
  config: SafeToolConfig<InputArgs, OutputArgs>,
  handler: ToolCallback<InputArgs>,
): void {
  const guarded = withResponseBudget(name, config, handler as McpHandler);
  const wrapped = errorHandlerMiddleware(withAnswerBanner(name, guarded.handler));
  server.registerTool(name, guarded.sdkConfig, wrapped as unknown as ToolCallback<InputArgs>);
}

/** Signature of the register function returned by createRegisterTool. */
export type RegisterToolFn = ReturnType<typeof createRegisterTool>;

/**
 * Creates a registerToolSafe variant with health probes pre-bound.
 * All tools registered with the returned function get health-aware error handling.
 * An `ambientWorkingTree` (stdio / in-process servers only) addresses read
 * tools called without `project` / `path` / `collection` by the server cwd.
 * `clientHidesStructuredContent` states whether the client shows the model a tool
 * answer's text and hides its `structuredContent`; absent = read from the process
 * environment.
 */
export function createRegisterTool(
  healthProbes?: HealthProbes,
  ambientWorkingTree?: AmbientWorkingTree,
  clientHidesStructuredContent?: boolean,
) {
  return <
    OutputArgs extends ZodRawShapeCompat | AnySchema,
    InputArgs extends undefined | ZodRawShapeCompat | AnySchema = undefined,
  >(
    server: McpServer,
    name: string,
    config: SafeToolConfig<InputArgs, OutputArgs>,
    handler: ToolCallback<InputArgs>,
  ): void => {
    const addressed = withAmbientWorkingTree(config, handler as McpHandler, ambientWorkingTree);
    const guarded = withResponseBudget(name, config, addressed);
    const wrapped = errorHandlerMiddleware(
      withAnswerBanner(name, guarded.handler, clientHidesStructuredContent),
      healthProbes,
    );
    server.registerTool(name, guarded.sdkConfig, wrapped as unknown as ToolCallback<InputArgs>);
  };
}
