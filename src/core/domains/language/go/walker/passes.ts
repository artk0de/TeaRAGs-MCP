/**
 * Go's ordered extraction passes. The monolith `extractFromGoFile` runs first
 * (bd tea-rags-mcp-zhetx, E1 seam 0); each facet below folds in after it.
 *
 *   1. struct field types (bd tea-rags-mcp-e6xx) — every top-level struct's
 *      named and embedded fields on `classFieldTypesByClassKey`, the channel
 *      the resolver follows for method promotion and field chains.
 *   2. declared visibility (bd tea-rags-mcp-jwjyr.1) — exported vs
 *      package-private on `ChunkExtraction.visibility`.
 *   3. identifier declarations (bd tea-rags-mcp-4p3sb.5) — params, `:=` / `var`
 *      locals and struct fields with their syntactic type, for the naming
 *      lexicon.
 *   4. type abstractness (bd tea-rags-mcp-r8hme.8) — abstract vs concrete types.
 *   5. package-qualified names (bd tea-rags-mcp-anc5i) — what the file uses
 *      through its imports, for the import → file edges alone.
 *
 * A new Go extraction facet is added HERE, one `ExtractionFacetPass` at a time,
 * rather than by growing the monolith. What a pass can and cannot express —
 * `mergeExtraction` is append-only, so a facet that must WIN over a channel the
 * monolith already fills stays inside it — is documented once, in
 * `kernel/extraction-passes.ts`.
 */

import { createIdentifierDeclarationFacetPass, type ExtractionFacetPass } from "../../kernel/index.js";
import { goDeclaredVisibilityFacetPass } from "./passes/declared-visibility.js";
import { GO_IDENTIFIER_DECLARATION_SYNTAX } from "./passes/identifier-declarations.js";
import { goPackageQualifiedNamesFacetPass } from "./passes/package-qualified-names.js";
import { goStructFieldTypesFacetPass } from "./passes/struct-field-types.js";
import { goTypeAbstractnessFacetPass } from "./passes/type-abstractness.js";

export const GO_EXTRACTION_PASSES: readonly ExtractionFacetPass[] = [
  goStructFieldTypesFacetPass,
  goDeclaredVisibilityFacetPass,
  goTypeAbstractnessFacetPass,
  createIdentifierDeclarationFacetPass(GO_IDENTIFIER_DECLARATION_SYNTAX),
  goPackageQualifiedNamesFacetPass,
];
