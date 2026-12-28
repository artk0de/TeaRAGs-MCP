import { absoluteConstantDeclarations } from "../../../../contracts/absolute-type-ref.js";
import { identifierEntry, overlayIdentifierRecord } from "../../../../contracts/identifier-record.js";
import type { CallContext, CallRef } from "../../../../contracts/types/codegraph.js";
import { linearizeAncestors, typeOfReceiver } from "./strategies/index.js";

/** A guard refines one existing union arm, never invents a type or mutates run-global facts. */
export function withRubyReceiverGuard(call: CallRef, ctx: CallContext): CallContext {
  const guard = call.receiverTypeGuard;
  if (guard === undefined) return ctx;
  const type = typeOfReceiver(guard.receiver, call.startLine, ctx, call.startColumn);
  if (type?.form !== "union") return ctx;
  const nesting = ctx.callerScope;
  const candidates = guard.rootAnchored
    ? [guard.name]
    : [
        ...nesting.map((_, index) => `${nesting.slice(0, nesting.length - index).join("::")}::${guard.name}`),
        guard.name,
      ];
  const name = candidates.find(
    (candidate) =>
      absoluteConstantDeclarations(candidate, ctx.symbolTable, (path) => /\.(?:rb|rake|gemspec)$/.test(path)).length >
      0,
  );
  if (name === undefined || !type.members.some((member) => member.form === "instance" && member.name === name)) {
    return ctx;
  }
  const members = type.members.filter(
    (member) =>
      member.form === "instance" &&
      (member.name === name || linearizeAncestors(member.name, ctx, "instance").includes(name)),
  );
  const narrowed = members.length === 1 ? members[0] : { form: "union" as const, members };
  if (guard.receiver.startsWith("@")) {
    const owner = ctx.callerScope.join("::");
    if (narrowed.form === "union") {
      const ivars = { ...identifierEntry(ctx.ivarTypes, owner) };
      const fields = { ...identifierEntry(ctx.classFieldTypes, owner) };
      delete ivars[guard.receiver];
      delete fields[guard.receiver];
      return {
        ...ctx,
        ivarTypes: overlayIdentifierRecord(ctx.ivarTypes, { [owner]: ivars }),
        classFieldTypes: overlayIdentifierRecord(ctx.classFieldTypes, { [owner]: fields }),
        classFieldUnionTypes: overlayIdentifierRecord(ctx.classFieldUnionTypes, {
          [owner]: {
            ...identifierEntry(ctx.classFieldUnionTypes, owner),
            [guard.receiver]: narrowed,
          },
        }),
      };
    }
    if (narrowed.form !== "instance") return ctx;
    return {
      ...ctx,
      ivarTypes: overlayIdentifierRecord(ctx.ivarTypes, {
        [owner]: { ...identifierEntry(ctx.ivarTypes, owner), [guard.receiver]: narrowed.name },
      }),
      classFieldTypes: overlayIdentifierRecord(ctx.classFieldTypes, {
        [owner]: { ...identifierEntry(ctx.classFieldTypes, owner), [guard.receiver]: narrowed.name },
      }),
    };
  }
  return {
    ...ctx,
    localBindings: {
      ...ctx.localBindings,
      [guard.receiver]: [
        {
          line: call.startLine,
          type: narrowed.form === "instance" ? narrowed.name : "",
          typeRef: narrowed,
          valueKind: "instance",
        },
      ],
    },
  };
}
