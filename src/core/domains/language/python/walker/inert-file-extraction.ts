/**
 * Python's `LanguageWalker.inertFileExtraction` — what the walk would publish
 * beyond the empty extraction for a file the extraction gate calls inert, read
 * off the NATIVE root so the file is never materialized.
 *
 * Three channels survive an inert file, each answered by the owner of the same
 * channel on the walk path:
 *   - `typeDeclarations` — module-scope constants and `type X = …` aliases,
 *     through {@link collectPythonModuleTypeDeclarations}, which shares the
 *     walk's per-statement visitor (bd tea-rags-mcp-vi0wx);
 *   - `typeAbstractness` — the census, always present and 0/0 here
 *     ({@link pythonInertFileTypeAbstractness}), because a census that ran and
 *     found no type is a measurement, not a NULL (bd tea-rags-mcp-r8hme.8);
 *   - `envVariableReads` — `os.environ["X"]` is a subscript, no call, so a
 *     constants module can read the environment and bear no extraction node
 *     (bd tea-rags-mcp-rgogz). No symbol encloses it: an inert file has none.
 *
 * Every other channel the walk emits is rooted in an extraction-bearing node
 * type, so it stays absent. `scripts/spikes/py-inert-file-proof.ts` checks the
 * whole claim against the real walker on every inert file of five corpora.
 */

import type { AstNode } from "../../../../contracts/types/ast.js";
import type { InertFileExtractionFacets } from "../../../../contracts/types/language.js";
import { collectEnvVariableReads } from "../../kernel/index.js";
import { isWsgiEnvironmentAccess } from "./env-variable-access.js";
import { pythonInertFileTypeAbstractness } from "./passes/type-abstractness.js";
import { collectPythonModuleTypeDeclarations } from "./type-declarations.js";

export function pythonInertFileExtraction(nativeRoot: AstNode): InertFileExtractionFacets {
  const typeDeclarations = collectPythonModuleTypeDeclarations(nativeRoot);
  const envVariableReads = collectEnvVariableReads(
    () => nativeRoot,
    { code: nativeRoot.text, chunks: [] },
    isWsgiEnvironmentAccess,
  );
  return {
    ...(typeDeclarations.length > 0 ? { typeDeclarations } : {}),
    ...(envVariableReads.length > 0 ? { envVariableReads } : {}),
    typeAbstractness: pythonInertFileTypeAbstractness(),
  };
}
