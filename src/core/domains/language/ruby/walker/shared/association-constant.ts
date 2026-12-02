import type { AstNode } from "../../../../../contracts/types/ast.js";
import { readScopeResolution } from "./ast-utils.js";

export interface AssociationModelReference {
  readonly name: string;
  readonly rootAnchored?: true;
}

/** Root syntax remains provenance, never part of a published type name. */
export function readAssociationClassName(
  value: AstNode | null,
  constantPattern: RegExp,
): AssociationModelReference | null {
  if (!value) return null;
  if (value.type === "string" || value.type === "string_literal") {
    const inner = value.namedChildren.find((child) => child.type === "string_content");
    const literal = inner ? inner.text : value.text.replace(/^["']|["']$/g, "");
    const rooted = literal.startsWith("::");
    // Preserve the unrooted channel's existing reading; a NEW rooted fact must
    // come from the whole literal, never an interpolation's constant prefix.
    if (rooted && value.namedChildren.some((child) => child.type !== "string_content")) return null;
    const name = rooted ? literal.slice(2) : literal;
    return constantPattern.test(name) ? { name, ...(rooted ? { rootAnchored: true as const } : {}) } : null;
  }
  if (value.type === "constant") return { name: value.text };
  if (value.type === "scope_resolution") return { name: readScopeResolution(value) };
  return null;
}
