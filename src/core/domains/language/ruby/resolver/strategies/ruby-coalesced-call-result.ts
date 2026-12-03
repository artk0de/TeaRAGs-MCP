/** Positioned ||= joins for caller argument typing (bd tea-rags-mcp-1r591). */
import { identifierEntry } from "../../../../../contracts/identifier-record.js";
import {
  resolveLocalBinding,
  type CallContext,
  type CallResultBinding,
} from "../../../../../contracts/types/codegraph.js";
import type { RubyTypeRef } from "../../../../../contracts/types/language.js";
import { splitReceiverHops, stripCallArgs } from "../../../kernel/index.js";
import { isProjectDeclaredConstant, receiverCallReturnType } from "./ruby-bound-call-return-types.js";

type TypeAt = (receiver: string, line: number, ctx: CallContext) => RubyTypeRef | undefined;

/** undefined = ordinary local; {type: undefined} = a join with insufficient evidence. */
export function coalescedCallResultType(
  receiver: string,
  atLine: number,
  ctx: CallContext,
  typeAt: TypeAt,
): { type: RubyTypeRef | undefined } | undefined {
  const bindings = identifierEntry(ctx.callResultBindings, receiver);
  if (!bindings?.some((binding) => binding.coalesces && (binding.endLine ?? binding.line) < atLine)) return undefined;
  const visible = bindings
    .filter((binding) => (binding.endLine ?? binding.line) < atLine)
    .sort((a, b) => a.line - b.line);
  const last = visible.at(-1);
  if (!last?.coalesces) return undefined;
  const unknown = { type: undefined };
  const writes = (identifierEntry(ctx.localAssignmentLines, receiver) ?? []).filter((line) => line < atLine);
  const lastWrite = writes.at(-1);
  if (lastWrite !== last.line) {
    // A later native constructor binding supersedes the join. An unrecorded
    // write does not let the earlier joined value leak through it.
    return resolveLocalBinding(ctx.localBindings, receiver, atLine)?.line === lastWrite ? undefined : unknown;
  }
  let first = visible.length - 1;
  while (first > 0 && visible[first].coalesces) first--;
  const joined = visible.slice(first);
  if (joined[0].coalesces || joined.length < 2) return unknown;
  const joinedWrites = writes.filter((line) => line >= joined[0].line);
  if (joinedWrites.length !== joined.length || joinedWrites.some((line, index) => line !== joined[index].line)) {
    return unknown;
  }
  let agreed: RubyTypeRef | undefined;
  for (const binding of joined) {
    if (binding.unconditionalUntilLine === undefined || atLine > binding.unconditionalUntilLine) return unknown;
    const value = rhsType(binding, receiver, ctx, typeAt);
    if (value === undefined || (value.form !== "instance" && value.form !== "class")) return unknown;
    if (agreed !== undefined && (agreed.form !== value.form || !("name" in agreed) || agreed.name !== value.name)) {
      return unknown;
    }
    agreed = value;
  }
  return { type: agreed };
}

function rhsType(binding: CallResultBinding, local: string, ctx: CallContext, typeAt: TypeAt): RubyTypeRef | undefined {
  const hops = splitReceiverHops(binding.callee);
  const root = stripCallArgs(hops[0] ?? "");
  // Never recursively read the join being built or infer it from an untyped root.
  if (root === local) return undefined;
  const rootType = typeAt(root, binding.line, ctx);
  if (rootType === undefined && !isProjectDeclaredConstant(root, ctx)) return undefined;
  const direct = typeAt(binding.callee, binding.line, ctx);
  if (direct !== undefined) return direct;
  const member = hops.at(-1);
  if (member === undefined || hops.length < 2) return undefined;
  const owner = typeAt(hops.slice(0, -1).join("."), binding.line, ctx);
  if (owner?.form !== "instance" && owner?.form !== "class") return undefined;
  // Reuse the existing owner-bound reader: module includers may agree even
  // though the module itself declares no association. No flat namesake vote.
  return receiverCallReturnType(owner, stripCallArgs(member), ctx);
}
