/**
 * The `use` statements a Rust file writes below its top level (bd
 * tea-rags-mcp-d9z2r.1), on `FileExtraction.rustNestedImports`.
 *
 * `super` and `self` count from the module holding the statement, so `use
 * super::*` in `mod tests { }` names the file it sits in, not the parent module
 * file, and a name a function body imports is bound in that body alone.
 * `ImportRef` records neither, and call resolution reads it as it is, so the
 * facts ride beside the imports: only the file-edge resolver reads them.
 */

import type { AstNode } from "../../../../../contracts/types/ast.js";
import type { RustNestedImport } from "../../../../../contracts/types/codegraph.js";
import type { ExtractionFacetPass } from "../../../kernel/index.js";
import { rustInlineModulePathOf, rustUseClause } from "../walker.js";

/** The lines of the nearest `{ }` body around `node` within its module, if any. */
function blockLinesAround(node: AstNode): RustNestedImport["blockLines"] {
  for (let around = node.parent; around !== null && around.type !== "mod_item"; around = around.parent) {
    if (around.type === "block") {
      return { startLine: around.startPosition.row + 1, endLine: around.endPosition.row + 1 };
    }
  }
  return undefined;
}

function collectNestedImports(node: AstNode, nestedImports: RustNestedImport[]): void {
  if (node.type !== "use_declaration") {
    for (const child of node.namedChildren) collectNestedImports(child, nestedImports);
    return;
  }
  const importText = rustUseClause(node)?.text;
  const modulePath = rustInlineModulePathOf(node);
  const blockLines = blockLinesAround(node);
  if (importText === undefined || (modulePath.length === 0 && blockLines === undefined)) return;
  nestedImports.push({
    importText,
    startLine: node.startPosition.row + 1,
    modulePath,
    ...(blockLines === undefined ? {} : { blockLines }),
  });
}

export const rustNestedImportsFacetPass: ExtractionFacetPass = {
  run: (root) => {
    const nestedImports: RustNestedImport[] = [];
    collectNestedImports(root, nestedImports);
    return nestedImports.length > 0 ? { rustNestedImports: nestedImports } : {};
  },
};
