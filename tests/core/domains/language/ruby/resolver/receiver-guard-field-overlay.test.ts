/**
 * A guarded `@ivar` receiver narrows the field of the CALLER's class for one
 * call. The maps it narrows are run-wide: they stay untouched, and the call does
 * not copy them (bd tea-rags-mcp-pb435).
 */
import { describe, expect, it } from "vitest";

import { identifierEntry } from "../../../../../../src/core/contracts/identifier-record.js";
import type { CallContext, CallRef } from "../../../../../../src/core/contracts/types/codegraph.js";
import type { RubyTypeRef } from "../../../../../../src/core/contracts/types/language.js";
import { withRubyReceiverGuard } from "../../../../../../src/core/domains/language/ruby/resolver/receiver-guard.js";
import { InMemoryGlobalSymbolTable } from "../../../../../../src/core/domains/trajectory/codegraph/symbols/symbol-table.js";

const symbolTable = new InMemoryGlobalSymbolTable();
for (const name of ["Firm", "User", "Admin"]) {
  symbolTable.upsertFile(`app/models/${name.toLowerCase()}.rb`, [
    {
      symbolId: name,
      fqName: name,
      shortName: name,
      relPath: `app/models/${name.toLowerCase()}.rb`,
      scope: [],
      symbolKind: "class",
    },
  ]);
}

const CALL: CallRef = {
  callText: "@owner.save",
  receiver: "@owner",
  member: "save",
  startLine: 4,
  receiverTypeGuard: { receiver: "@owner", name: "User" },
};

const unionOf = (...names: string[]): RubyTypeRef => ({
  form: "union",
  members: names.map((name) => ({ form: "instance" as const, name })),
});

type FieldMap = Record<string, Record<string, string>>;

function guardedContext(union: RubyTypeRef, ivarTypes: FieldMap, classFieldTypes: FieldMap): CallContext {
  return {
    callerFile: "app/services/presenter.rb",
    callerScope: ["Presenter"],
    imports: [],
    symbolTable,
    classAncestors: { Admin: ["User"] },
    ivarTypes,
    classFieldTypes,
    classFieldUnionTypes: { Presenter: { "@owner": union }, Other: { "@item": unionOf("Firm", "User") } },
  };
}

describe("a receiver guard over the run's field maps", () => {
  it("narrows the caller's field to the one matching arm and keeps every other field", () => {
    const ivarTypes = { Presenter: { "@page": "Page" }, Other: { "@x": "X" } };
    const classFieldTypes = { Presenter: { "@firm": "Firm" }, Other: { "@y": "Y" } };

    const narrowed = withRubyReceiverGuard(CALL, guardedContext(unionOf("Firm", "User"), ivarTypes, classFieldTypes));

    expect(narrowed.ivarTypes).toEqual({ Presenter: { "@page": "Page", "@owner": "User" }, Other: { "@x": "X" } });
    expect(narrowed.classFieldTypes).toEqual({
      Presenter: { "@firm": "Firm", "@owner": "User" },
      Other: { "@y": "Y" },
    });
    expect(ivarTypes).toEqual({ Presenter: { "@page": "Page" }, Other: { "@x": "X" } });
    expect(classFieldTypes).toEqual({ Presenter: { "@firm": "Firm" }, Other: { "@y": "Y" } });
  });

  it("keeps a union when the guard admits several arms", () => {
    const ctx = guardedContext(unionOf("Firm", "User", "Admin"), {}, { Presenter: { "@firm": "Firm" } });

    const narrowed = withRubyReceiverGuard(CALL, ctx);

    expect(narrowed.classFieldTypes).toEqual({ Presenter: { "@firm": "Firm" } });
    expect(narrowed.classFieldUnionTypes).toEqual({
      Presenter: { "@owner": unionOf("User", "Admin") },
      Other: { "@item": unionOf("Firm", "User") },
    });
    expect(ctx.classFieldUnionTypes?.Presenter).toEqual({ "@owner": unionOf("Firm", "User", "Admin") });
  });

  it("does not enumerate the run-wide maps", () => {
    let enumerations = 0;
    const counted = (entries: FieldMap): FieldMap =>
      new Proxy(entries, {
        ownKeys: (target) => {
          enumerations++;
          return Reflect.ownKeys(target);
        },
      });

    const narrowed = withRubyReceiverGuard(
      CALL,
      guardedContext(unionOf("Firm", "User"), counted({ Other: { "@x": "X" } }), counted({ Other: { "@y": "Y" } })),
    );

    expect(identifierEntry(narrowed.classFieldTypes, "Presenter")).toEqual({ "@owner": "User" });
    expect(identifierEntry(narrowed.classFieldTypes, "Other")).toEqual({ "@y": "Y" });
    expect(enumerations).toBe(0);
  });
});
