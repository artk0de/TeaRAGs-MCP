/**
 * Doc drift MCP tools (bd tea-rags-mcp-ltqx3, spec decisions 6 and 7):
 * `review_docs` lists stored doc drift, `acknowledge_doc_sections` re-stamps
 * sections a reader confirmed still hold. Query and command are separate tools.
 * Registered under the codegraph provider gate: the drift lives in the
 * codegraph DB. How to act on the answer lives in the overview resource.
 */

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import { DOC_ARCHIVE_GLOBS } from "../../domains/trajectory/codegraph/doc-references/index.js";
import {
  CODEGRAPH_SYMBOLS_PROVIDER_KEY,
  type AcknowledgeDocSectionsRequest,
  type App,
  type ReviewDocsRequest,
} from "../public/index.js";
import { collectionPathFields } from "./codegraph.js";
import { formatMcpResponse, type McpToolResult } from "./format.js";
import type { RegisterToolFn } from "./middleware/error-handler.js";
import { offsetContinuation, offsetPageMarker, type ResponseRowsPolicy } from "./response-budget.js";

const REVIEW_DOCS_ROWS: ResponseRowsPolicy = {
  rows: ["dirty.rows", "broken.rows", "unlinked.rows", "undocumentedEnv.rows"],
  continuation: offsetContinuation(),
  pageMarker: offsetPageMarker(),
  narrowing: ["kinds", "pathPattern", "limit"],
};

const ReviewDocsInputSchema = z.object({
  ...collectionPathFields(),
  kinds: z
    .array(z.enum(["dirty", "broken", "unlinked", "undocumentedEnv"]))
    .min(1)
    .optional()
    .describe(
      "Default all: dirty = cited code changed, broken = unresolved refs, unlinked = no code edge, " +
        "undocumentedEnv = undocumented reads.",
    ),
  pathPattern: z.string().optional().describe("Glob over the doc path (undocumentedEnv: the reading file)."),
  includeArchive: z
    .boolean()
    .optional()
    .describe(`Include the archive (${DOC_ARCHIVE_GLOBS.join(", ")}); default false.`),
  limit: z.number().int().min(1).max(200).optional().describe("Rows per kind; default 20."),
  offset: z.number().int().min(0).optional(),
});

const AcknowledgeDocSectionsInputSchema = z.object({
  ...collectionPathFields(),
  sections: z
    .array(
      z.object({
        docRelPath: z.string().min(1),
        headingPath: z.array(z.string()),
        ordinal: z
          .number()
          .int()
          .min(0)
          .optional()
          .describe(
            "From review_docs or review_changes docReferences row; omit only on a unique heading — shared one refuses, listing ordinals.",
          ),
      }),
    )
    .min(1)
    .describe(
      "Sections from review_docs dirty rows or review_changes docReferences rows; unknown one refuses the call.",
    ),
});

export function registerDocDriftTools(server: McpServer, deps: { app: App; register: RegisterToolFn }): void {
  if (!deps.app.hasProvider(CODEGRAPH_SYMBOLS_PROVIDER_KEY)) return;

  deps.register(
    server,
    "review_docs",
    {
      title: "Review Docs",
      description:
        "Doc drift audit from the codegraph: dirty doc sections (cited code changed since written or " +
        "acknowledged), stored broken references, docs linking no code, undocumented env variables. headingPath starting @covers = code declared in doc frontmatter (covers / sections). Per kind {rows,total,truncated}; truncated → next page at its nextOffset.",
      inputSchema: ReviewDocsInputSchema,
      annotations: { readOnlyHint: true, idempotentHint: true },
      responseRows: REVIEW_DOCS_ROWS,
    },
    async (request: unknown): Promise<McpToolResult> =>
      formatMcpResponse(await deps.app.reviewDocs(request as ReviewDocsRequest)),
  );

  deps.register(
    server,
    "acknowledge_doc_sections",
    {
      title: "Acknowledge Doc Sections",
      description:
        "Mark doc sections current after checking them against their cited code: re-stamps each with " +
        "the targets' current hashes. Returns {sections, stamps}.",
      inputSchema: AcknowledgeDocSectionsInputSchema,
      annotations: { readOnlyHint: false, idempotentHint: true, destructiveHint: false },
    },
    async (request: unknown): Promise<McpToolResult> =>
      formatMcpResponse(await deps.app.acknowledgeDocSections(request as AcknowledgeDocSectionsRequest)),
  );
}
