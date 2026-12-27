/**
 * The `use` statements a Rust file writes inside an inline `mod x { … }` (bd
 * tea-rags-mcp-d9z2r.1), on `FileExtraction.rustInlineModuleImports`.
 *
 * `super` and `self` count from the module holding the statement, so `use
 * super::*` in `mod tests { }` names the file it sits in, not the parent module
 * file. `ImportRef` records no module, and call resolution reads it as it is,
 * so the fact rides beside the imports: only the file-edge resolver reads it.
 */

import type { AstNode } from "../../../../../contracts/types/ast.js";
import type { RustInlineModuleImport } from "../../../../../contracts/types/codegraph.js";
import type { ExtractionFacetPass } from "../../../kernel/index.js";
import { rustUseClause } from "../walker.js";

function collectInlineModuleImports(
  node: AstNode,
  modulePath: readonly string[],
  inlineImports: RustInlineModuleImport[],
): void {
  if (node.type === "use_declaration") {
    const importText = rustUseClause(node)?.text;
    if (importText !== undefined && modulePath.length > 0) {
      inlineImports.push({ importText, startLine: node.startPosition.row + 1, modulePath });
    }
    return;
  }
  const moduleName = node.type === "mod_item" ? node.childForFieldName("name")?.text : undefined;
  const childPath = moduleName === undefined ? modulePath : [...modulePath, moduleName];
  for (const child of node.namedChildren) collectInlineModuleImports(child, childPath, inlineImports);
}

export const rustInlineModuleImportsFacetPass: ExtractionFacetPass = {
  run: (root) => {
    const inlineImports: RustInlineModuleImport[] = [];
    for (const node of root.namedChildren) {
      if (node.type === "mod_item") collectInlineModuleImports(node, [], inlineImports);
    }
    return inlineImports.length > 0 ? { rustInlineModuleImports: inlineImports } : {};
  },
};
