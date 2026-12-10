import type { AstNode } from "../../../../contracts/types/ast.js";
import type { CallRef } from "../../../../contracts/types/codegraph.js";
import { readScopeResolution } from "./shared/index.js";

type ReceiverGuard = NonNullable<CallRef["receiverTypeGuard"]>;

function sameNode(left: AstNode | null, right: AstNode): boolean {
  return left !== null && left.startIndex === right.startIndex && left.endIndex === right.endIndex;
}

function predicateGuard(condition: AstNode | null, receiver: string): ReceiverGuard | undefined {
  if (condition?.type !== "call" && condition?.type !== "method_call") return undefined;
  if (condition.childForFieldName("method")?.text !== "is_a?") return undefined;
  const guarded = condition.childForFieldName("receiver");
  if (guarded === null || (guarded.type !== "instance_variable" && guarded.type !== "identifier")) return undefined;
  if (
    receiver !== guarded.text &&
    !receiver.startsWith(`${guarded.text}.`) &&
    !receiver.startsWith(`${guarded.text}&.`)
  ) {
    return undefined;
  }
  const args = condition.childForFieldName("arguments");
  if (args?.namedChildren.length !== 1) return undefined;
  const type = args.namedChildren[0];
  if (type.type !== "constant" && type.type !== "scope_resolution") return undefined;
  return {
    receiver: guarded.text,
    name: type.type === "scope_resolution" ? readScopeResolution(type) : type.text,
    ...(type.text.startsWith("::") ? { rootAnchored: true as const } : {}),
  };
}

function writesReceiver(node: AstNode, receiver: string): boolean {
  if (node.type === "assignment" || node.type === "operator_assignment" || node.type === "for") {
    const left = node.type === "for" ? node.childForFieldName("pattern") : node.childForFieldName("left");
    const contains = (value: AstNode): boolean => value.text === receiver || value.namedChildren.some(contains);
    if (left !== null && contains(left)) return true;
  }
  return node.namedChildren.some((child) => writesReceiver(child, receiver));
}

/** Only guards dominating this read survive; assignments and scope boundaries stop the search. */
export function rubyReceiverGuard(node: AstNode, receiver: string | null): ReceiverGuard | undefined {
  if (receiver === null) return undefined;
  const base = /^(@?[a-z_]\w*)/.exec(receiver)?.[1];
  if (base === undefined) return undefined;
  let child = node;
  for (let { parent } = child; parent !== null; { parent } = parent) {
    if (
      [
        "method",
        "singleton_method",
        "class",
        "module",
        "lambda",
        "block",
        "do_block",
        "while",
        "until",
        "for",
        "while_modifier",
        "until_modifier",
      ].includes(parent.type)
    ) {
      return undefined;
    }
    // Modifier conditions execute before their textual body.
    if (parent.type === "if_modifier" || parent.type === "unless_modifier") {
      const condition = parent.childForFieldName("condition");
      if (sameNode(condition, child)) {
        // The textual body has not executed when its condition is evaluated.
        child = parent;
        continue;
      }
      if (sameNode(parent.childForFieldName("body"), child) && condition !== null && writesReceiver(condition, base)) {
        return undefined;
      }
    }
    const siblings = parent.namedChildren;
    const at = siblings.findIndex((sibling) => sameNode(sibling, child));
    for (let i = at - 1; i >= 0; i--) {
      const prior = siblings[i];
      if (writesReceiver(prior, base)) return undefined;
      if (prior.type !== "unless_modifier" || prior.childForFieldName("body")?.type !== "return") continue;
      const guard = predicateGuard(prior.childForFieldName("condition"), receiver);
      if (guard !== undefined) return guard;
    }
    if (parent.type === "if" && sameNode(parent.childForFieldName("consequence"), child)) {
      const guard = predicateGuard(parent.childForFieldName("condition"), receiver);
      if (guard !== undefined) return guard;
    }
    child = parent;
  }
  return undefined;
}

const TYPE_TEST_MEMBERS = new Set(["is_a?", "kind_of?", "instance_of?"]);

function isClassConstant(node: AstNode | null | undefined): boolean {
  return node?.type === "constant" || node?.type === "scope_resolution";
}

function testsAgainstClass(node: AstNode, base: string): boolean {
  if (node.type === "call" && TYPE_TEST_MEMBERS.has(node.childForFieldName("method")?.text ?? "")) {
    const args = node.childForFieldName("arguments")?.namedChildren ?? [];
    if (node.childForFieldName("receiver")?.text === base && args.length === 1 && isClassConstant(args[0])) {
      return true;
    }
  }
  if (node.type === "case" && node.childForFieldName("value")?.text === base) {
    const arms = node.namedChildren.filter((child) => child.type === "when");
    const patterns = arms.flatMap((arm) => arm.namedChildren.filter((child) => child.type === "pattern"));
    if (patterns.some((pattern) => isClassConstant(pattern.namedChildren[0]))) return true;
  }
  return node.namedChildren.some((child) => testsAgainstClass(child, base));
}

/**
 * The method enclosing the call tests the receiver's root against a class —
 * `root.is_a?(Const)`, `kind_of?`, `instance_of?`, or `case root when Const` —
 * anywhere in its body: the receiver is polymorphic there.
 */
export function rubyReceiverTypeTested(node: AstNode, receiver: string | null): boolean {
  if (receiver === null) return false;
  const base = /^(@?[a-z_]\w*)/.exec(receiver)?.[1];
  if (base === undefined) return false;
  for (let { parent } = node; parent !== null; { parent } = parent) {
    if (parent.type === "class" || parent.type === "module") return false;
    if (parent.type !== "method" && parent.type !== "singleton_method") continue;
    const { text } = parent;
    if (![...TYPE_TEST_MEMBERS, "case"].some((marker) => text.includes(marker))) return false;
    return testsAgainstClass(parent, base);
  }
  return false;
}
