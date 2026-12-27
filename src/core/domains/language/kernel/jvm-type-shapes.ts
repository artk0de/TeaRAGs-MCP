/**
 * What a JVM file says about its types beyond their names (bd
 * tea-rags-mcp-d9z2r.2): the member names, which win over an imported name, and
 * the supertypes with the nested types they hand down. The grammar of each
 * language finds the declarations; this side gathers them into the persisted fact.
 */

import type { AstNode } from "../../../contracts/types/ast.js";
import type { PackageDeclarationFact } from "../../../contracts/types/codegraph.js";

/** A type being read; an anonymous one has an empty name. */
export interface JvmTypeShape {
  readonly name: string;
  readonly supertypeNames: string[];
  readonly nestedTypeNames: string[];
}

export class JvmTypeShapes {
  private readonly memberNames = new Set<string>();
  private readonly shapes: JvmTypeShape[] = [];

  /** `supertypes` may be qualified; `enclosing` is the type the declaration stands in. */
  addType(name: string, supertypes: readonly string[], enclosing?: JvmTypeShape): JvmTypeShape {
    const supertypeNames = supertypes.map((text) => text.slice(text.lastIndexOf(".") + 1).trim());
    const shape: JvmTypeShape = { name, supertypeNames, nestedTypeNames: [] };
    this.shapes.push(shape);
    if (name !== "") enclosing?.nestedTypeNames.push(name);
    return shape;
  }

  addMember(name: string | undefined): void {
    if (name !== undefined && name !== "") this.memberNames.add(name);
  }

  /** Only what is there: most files name no supertype, and every file is persisted. */
  facts(): Pick<PackageDeclarationFact, "memberNames" | "typeShapes"> {
    const typeShapes = this.shapes.filter(
      ({ supertypeNames, nestedTypeNames }) => supertypeNames.length + nestedTypeNames.length > 0,
    );
    return {
      ...(this.memberNames.size > 0 ? { memberNames: [...this.memberNames].sort() } : {}),
      ...(typeShapes.length > 0 ? { typeShapes } : {}),
    };
  }
}

const SYNTAX_ERROR = "ERROR";

/** Whether the parser gave up on a part of the file at package level. */
export function hasPackageLevelError(root: AstNode): boolean {
  return root.type === SYNTAX_ERROR || root.namedChildren.some((child) => child.type === SYNTAX_ERROR);
}

/**
 * The nodes standing at package level. After a syntax error the members of the
 * broken type stand there too, or inside the ERROR node; their indentation is
 * what still tells them apart.
 */
export function packageLevelNodesOf(root: AstNode): readonly AstNode[] {
  if (!hasPackageLevelError(root)) return root.namedChildren;
  return root.namedChildren
    .flatMap((child) => (child.type === SYNTAX_ERROR ? [...child.namedChildren] : [child]))
    .filter((child) => child.startPosition.column === 0);
}
