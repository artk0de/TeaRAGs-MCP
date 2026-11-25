/**
 * SchemaBuilder — dynamic MCP schema generation via Reranker API (DIP).
 *
 * MCP layer imports SchemaBuilder from api/, never touches domain/foundation directly.
 * All signal descriptors and preset names come from Reranker.getDescriptorInfo()
 * and Reranker.getPresetNames(), which aggregate data from registered trajectories.
 *
 * Descriptions are intentionally omitted from the generated schemas — detailed
 * documentation lives in MCP resources (tea-rags://guide/*).
 */

import { z } from "zod";

import { PROJECT_NAME_RE } from "../../../contracts/types/registry.js";
import type { RerankerPort } from "../../../domains/explore/index.js";
import { ConfigValueInvalidError } from "../../../primitives/errors/index.js";
import type { RerankSchema, SchemaBuilderPort, ScoringWeightsSchema } from "../../public/schema-builder-port.js";

/**
 * Zod schema for an optional project name. Sourced from PROJECT_NAME_RE
 * (`src/core/contracts/types/registry.ts`) — the single source of truth.
 */
const projectNameSchema = z
  .string()
  .regex(PROJECT_NAME_RE, `Project name must match ${PROJECT_NAME_RE.source}`)
  .optional();

/**
 * Shared collection identifier schema: a DTO addressing a single collection
 * by either `collection` name, `project` alias, or `path`.
 * Resolution priority (in the resolver layer, not enforced here): collection > project > path.
 */
const collectionIdentifierSchema = z.object({
  collection: z.string().optional(),
  project: projectNameSchema,
  path: z.string().optional(),
});

/**
 * The object arm of a union as a text-typed client delivers it — a JSON-encoded object; anything else passes through.
 */
function decodeJsonObject(value: unknown): unknown {
  if (typeof value !== "string" || !JSON_OBJECT_TEXT.test(value)) return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

/** A string that opens like a JSON object — what a text-typed client delivers an object value as. */
const JSON_OBJECT_TEXT = /^\s*\{/;

/**
 * The same string as a schema arm. A client that validates a call's arguments against the
 * emitted schema before sending it (ZCode does) refuses a value no arm admits, so the
 * JSON-encoded object has to be an arm of its own. At runtime a well-formed one never gets
 * here — {@link decodeJsonObject} already turned it into the object — so the refinement only
 * rejects a malformed `{…`; refinements are not part of the emitted schema.
 */
const jsonObjectText = z
  .string()
  .regex(JSON_OBJECT_TEXT)
  .refine((value) => {
    try {
      JSON.parse(value);
      return true;
    } catch {
      return false;
    }
  });

export class SchemaBuilder implements SchemaBuilderPort {
  constructor(private readonly reranker: RerankerPort) {}

  /**
   * Static — does not depend on instance state.
   * Returns the shared Zod object schema for the CollectionIdentifier DTO mixin
   * (`src/core/api/public/dto/common.ts`).
   */
  static collectionIdentifier(): typeof collectionIdentifierSchema {
    return collectionIdentifierSchema;
  }

  /**
   * Derived-signal names a `rerank: {custom}` weight may key — the one source
   * the custom-key check (`sanitizeRerank`) validates against.
   */
  customWeightSignals(): string[] {
    return this.reranker.getDescriptorInfo().map((d) => d.name);
  }

  /**
   * Build Zod schema for custom scoring weights: an open `{<signal>: number}`
   * map (bd tea-rags-mcp-0y5oj). Enumerating every derived signal cost ~1.5 KB
   * per rerank-bearing tool in `tools/list`; the catalog lives in
   * tea-rags://guide/signals and unknown keys are rejected server-side against
   * {@link customWeightSignals}.
   */
  buildScoringWeightsSchema(): ScoringWeightsSchema {
    return z.record(z.string(), z.number());
  }

  /**
   * Build Zod schema for preset names by tool.
   * Uses z.enum for compact JSON Schema output (no per-value descriptions).
   */
  buildPresetSchema(tool: string): z.ZodTypeAny {
    const names = this.reranker.getPresetNames(tool);
    if (names.length === 0) {
      throw new ConfigValueInvalidError("presets", "none", `at least one preset for tool "${tool}"`);
    }
    if (names.length === 1) {
      return z.literal(names[0]);
    }
    const [first, second, ...rest] = names;
    return z.enum([first, second, ...rest]);
  }

  /**
   * Build the full rerank union schema: preset name | `{ custom: weights }` | that object
   * JSON-encoded.
   *
   * ZCode (zcode.cjs 0.18.0, live 2026-11-26) delivers a `string | object` parameter as a
   * string whatever the model wrote, and validates the call against the emitted schema
   * before it leaves: with the two arms alone a `{ custom }` weight set was refused on the
   * client and a server-side decode never ran. The third arm lets the JSON-encoded object
   * through validation; {@link decodeJsonObject} turns it into the object before the arms
   * run. The preset arm stays first, so every client keeps sending presets as plain strings.
   */
  buildRerankSchema(tool: string): RerankSchema {
    const presetSchema = this.buildPresetSchema(tool);
    const weightsSchema = this.buildScoringWeightsSchema();
    return z.preprocess(decodeJsonObject, z.union([presetSchema, z.object({ custom: weightsSchema }), jsonObjectText]));
  }

  /**
   * Typed filter param names the registered trajectories apply. The MCP layer
   * exposes a typed filter field only when its name is here — a field without a
   * FilterDescriptor would be accepted and silently ignored (bd tea-rags-mcp-86wsz).
   */
  filterParamNames(): string[] {
    return this.reranker.filterParamNames();
  }

  /**
   * Build the `filter` param union schema: a raw Qdrant filter object OR a
   * `{ presets }` named-filter-preset reference.
   *
   * The raw arm (`z.record(z.string(), z.any())`) is intentionally permissive —
   * it matches the legacy `filter` param shape, so existing callers passing raw
   * Qdrant filters still validate (backward compatible). The `{ presets }` arm
   * requires `presets` to be a string; resolution priority and the CSV split
   * happen at search-stage filter compilation, not here.
   *
   * Available filter-preset names are appended to the description for discovery,
   * pulled from `Reranker.filterPresetNames()` (a passthrough wired from the
   * TrajectoryRegistry at composition time). Mirrors how rerank preset names are
   * surfaced via the schema enum rather than a dynamic MCP resource.
   */
  buildFilterSchema(): z.ZodTypeAny {
    const rawFilterSchema = z.record(z.string(), z.any());
    const presetsSchema = z.object({ presets: z.string() });

    // Inline hint only; the default-resolution rules (auto-skip, notice) live
    // in tea-rags://guide/overview (bd tea-rags-mcp-ewg2s).
    const names = this.reranker.filterPresetNames();
    let description = 'Qdrant filter (must/should/must_not) or {presets:"a,b"}; {} clears the default filter.';
    if (names.length > 0) {
      description += ` Presets: ${names.join(", ")}.`;
    }

    return z.union([rawFilterSchema, presetsSchema]).describe(description);
  }
}
