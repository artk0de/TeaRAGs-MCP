/**
 * An untyped receiver bound to a bare call reads the cast declarations of the
 * caller's nearest namespace. The facts are run-wide, so the read must not walk
 * them once per call site (bd tea-rags-mcp-pb435).
 */
import { describe, expect, it } from "vitest";

import type { CallContext } from "../../../../../../src/core/contracts/types/codegraph.js";
import type { RubyTypeRef } from "../../../../../../src/core/contracts/types/language.js";
import { boundCallReturnType } from "../../../../../../src/core/domains/language/ruby/resolver/strategies/type-propagation.js";
import { InMemoryGlobalSymbolTable } from "../../../../../../src/core/domains/trajectory/codegraph/symbols/symbol-table.js";

const SHARED_RUN = { runSeq: 7 };

const instance = (name: string): RubyTypeRef => ({ form: "instance", name });

function contextWith(attributeCastReturnTypes: Record<string, RubyTypeRef> | undefined, runSeq = 1): CallContext {
  return {
    callerFile: "app/services/work/report/build.rb",
    callerScope: ["Work::Report", "Build"],
    imports: [],
    symbolTable: new InMemoryGlobalSymbolTable(),
    localCallBindings: { value: "field", other: "status" },
    attributeCastReturnTypes,
    runScope: { runSeq },
  };
}

const typeOfValue = (ctx: CallContext): RubyTypeRef | undefined => boundCallReturnType("value", ctx);

describe("scoped cast return types", () => {
  it("reads the nearest namespace and ignores owners outside it", () => {
    expect(
      typeOfValue(
        contextWith({
          "Other::Entry#field": instance("Foreign"),
          "Work::Entry#field": instance("Outer"),
          "Work::Report::Row#field": instance("Inner"),
        }),
      ),
    ).toEqual(instance("Inner"));
  });

  it("does not take a namespace that only shares a name prefix", () => {
    expect(typeOfValue(contextWith({ "Workshop::Entry#field": instance("Foreign") }))).toBeUndefined();
  });

  it("stops at the nearest namespace when its owners disagree", () => {
    expect(
      typeOfValue(
        contextWith({
          "Work::Entry#field": instance("Outer"),
          "Work::Report::Row#field": instance("Left"),
          "Work::Report::Cell#field": instance("Right"),
        }),
      ),
    ).toBeUndefined();
  });

  it("answers with the last agreeing fact in declaration order", () => {
    const last = instance("Field");
    expect(
      typeOfValue(contextWith({ "Work::Report::Row#field": instance("Field"), "Work::Report::Cell#field": last })),
    ).toBe(last);
  });

  it("matches the whole member name, not its tail, and never a class method", () => {
    expect(
      typeOfValue(
        contextWith({
          "Work::Report::Row#subfield": instance("Tail"),
          "Work::Report::Row.field": instance("ClassMethod"),
        }),
      ),
    ).toBeUndefined();
  });

  it("answers nothing without cast facts", () => {
    expect(typeOfValue(contextWith(undefined))).toBeUndefined();
    expect(typeOfValue(contextWith({}))).toBeUndefined();
  });

  it("sees a fact absorbed after the previous run", () => {
    const facts: Record<string, RubyTypeRef> = { "Work::Entry#field": instance("Outer") };
    expect(typeOfValue(contextWith(facts, 1))).toEqual(instance("Outer"));

    facts["Work::Report::Row#field"] = instance("Inner");

    expect(typeOfValue(contextWith(facts, 2))).toEqual(instance("Inner"));
  });

  it("enumerates the run's facts once for all call sites", () => {
    let enumerations = 0;
    const facts = new Proxy<Record<string, RubyTypeRef>>(
      { "Work::Entry#field": instance("Field"), "Work::Entry#status": instance("Status") },
      {
        ownKeys: (target) => {
          enumerations++;
          return Reflect.ownKeys(target);
        },
      },
    );

    for (let site = 0; site < 20; site++) {
      const ctx = contextWith(facts);
      expect(typeOfValue({ ...ctx, runScope: SHARED_RUN })).toEqual(instance("Field"));
      expect(boundCallReturnType("other", { ...ctx, runScope: SHARED_RUN })).toEqual(instance("Status"));
    }

    expect(enumerations).toBe(1);
  });
});
