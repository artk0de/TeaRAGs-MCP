/**
 * Bash's ordered extraction passes. The monolith `extractFromBashFile` runs
 * first (bd tea-rags-mcp-zhetx, E1 seam 0); each facet below folds in after it.
 *
 *   1. identifier declarations (bd tea-rags-mcp-4p3sb.6) — the variables a
 *      function declares, untyped, for the naming lexicon. Until this facet the
 *      list was empty and the composer handed the monolith's result back by
 *      identity.
 *   2. env variable reads (bd tea-rags-mcp-rgogz) — `$X` of a name the script
 *      never assigns, a syntax the shared env-read rule has no shape for.
 *   3. sourced script paths (bd tea-rags-mcp-d9z2r.3) — what each `source` / `.`
 *      names, for the file edges. Beside `imports`, not in it: the call resolver
 *      reads the import text.
 *
 * A new Bash extraction facet is added HERE, one `ExtractionFacetPass` at a time,
 * rather than by growing the monolith. What a pass can and cannot express —
 * `mergeExtraction` is append-only, so a facet that must WIN over a channel the
 * monolith already fills stays inside it — is documented once, in
 * `kernel/extraction-passes.ts`.
 */

import { createIdentifierDeclarationFacetPass, type ExtractionFacetPass } from "../../kernel/index.js";
import { BASH_ENV_VARIABLE_READ_PASS } from "./passes/env-variable-reads.js";
import { BASH_IDENTIFIER_DECLARATION_SYNTAX } from "./passes/identifier-declarations.js";
import { BASH_SOURCED_SCRIPT_PATH_PASS } from "./passes/sourced-script-paths.js";

export const BASH_EXTRACTION_PASSES: readonly ExtractionFacetPass[] = [
  createIdentifierDeclarationFacetPass(BASH_IDENTIFIER_DECLARATION_SYNTAX),
  BASH_ENV_VARIABLE_READ_PASS,
  BASH_SOURCED_SCRIPT_PATH_PASS,
];
