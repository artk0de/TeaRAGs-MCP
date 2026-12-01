/**
 * Ruby's `TypeMemberLookup` (bd tea-rags-mcp-m99j1.1.4): the `instance` form
 * resolves an instance method (`Type#m`) and the `class` form a class method
 * (`Type.m`), both up the ancestor MRO.
 */
import { describe, expect, it } from "vitest";

import type { CallContext } from "../../../../../../src/core/contracts/types/codegraph.js";
import type { TypeRef } from "../../../../../../src/core/contracts/types/language.js";
import { createRubyTypeMemberLookup } from "../../../../../../src/core/domains/language/ruby/resolver/strategies/ruby-type-member-lookup.js";
import { InMemoryGlobalSymbolTable } from "../../../../../../src/core/domains/trajectory/codegraph/symbols/symbol-table.js";

interface Def {
  readonly symbolId: string;
  readonly scope?: readonly string[];
}

function tableWith(files: Record<string, readonly Def[]>): InMemoryGlobalSymbolTable {
  const table = new InMemoryGlobalSymbolTable();
  for (const [relPath, defs] of Object.entries(files)) {
    table.upsertFile(
      relPath,
      defs.map((def) => ({
        symbolId: def.symbolId,
        fqName: def.symbolId,
        shortName: def.symbolId.split(/[#.]/).pop() ?? def.symbolId,
        relPath,
        scope: [...(def.scope ?? [])],
      })),
    );
  }
  return table;
}

/** `class A; def foo; def self.make; end` and `class B < A; end`. */
const ctx = (): CallContext => ({
  callerFile: "app/caller.rb",
  callerScope: [],
  imports: [],
  symbolTable: tableWith({
    "app/a.rb": [{ symbolId: "A" }, { symbolId: "A#foo", scope: ["A"] }, { symbolId: "A.make", scope: ["A"] }],
    "app/b.rb": [{ symbolId: "B" }],
  }),
  classAncestors: { B: ["A"] },
  classExtends: { B: "A" },
});

describe("createRubyTypeMemberLookup", () => {
  const lookup = createRubyTypeMemberLookup("strict");

  it("resolves an instance member inherited from the superclass", () => {
    expect(lookup.findMember({ form: "instance", name: "B" }, "foo", ctx())).toEqual({
      targetRelPath: "app/a.rb",
      targetSymbolId: "A#foo",
    });
  });

  it("resolves a class member inherited from the superclass", () => {
    expect(lookup.findMember({ form: "class", name: "B" }, "make", ctx())).toEqual({
      targetRelPath: "app/a.rb",
      targetSymbolId: "A.make",
    });
  });

  it("does not answer an instance receiver with a class method", () => {
    // `B.new.make` reaches no `make`: only the `.`-form exists. The miss falls
    // back to the receiver type's own file, as `resolveTypeInstanceMethod` does.
    expect(lookup.findMember({ form: "instance", name: "B" }, "make", ctx())).toEqual({
      targetRelPath: "app/b.rb",
      targetSymbolId: null,
    });
  });

  it("answers null for a union receiver", () => {
    const union: TypeRef = {
      form: "union",
      members: [
        { form: "instance", name: "A" },
        { form: "instance", name: "B" },
      ],
    };
    expect(lookup.findMember(union, "foo", ctx())).toBeNull();
  });
});

/**
 * A receiver a FACT types by a BARE name — a parameter typed by its callers spells the class
 * as the association did (`Organizer` for `TaxPreparation::Organizer`). The monolith's R14
 * measurement lost right edges to it: the naming convention had resolved `organizer.answers`
 * from the caller's namespace, the caller-typed receiver could not, and the walk answered nothing
 * where the convention had pinned `TaxPreparation::Organizer#answers`.
 */
describe("createRubyTypeMemberLookup — a BARE name read from the caller's nearest namespace", () => {
  const lookup = createRubyTypeMemberLookup("strict");
  const organizerFile = "app/models/tax_preparation/organizer.rb";

  const ctxIn = (scope: readonly string[]): CallContext => {
    const table = new InMemoryGlobalSymbolTable();
    table.upsertFile(organizerFile, [
      {
        symbolId: "TaxPreparation::Organizer",
        fqName: "TaxPreparation::Organizer",
        shortName: "Organizer",
        relPath: organizerFile,
        scope: ["TaxPreparation", "Organizer"],
        symbolKind: "class",
      },
      {
        symbolId: "TaxPreparation::Organizer#answers",
        fqName: "TaxPreparation::Organizer#answers",
        shortName: "answers",
        relPath: organizerFile,
        scope: ["TaxPreparation", "Organizer"],
      },
    ]);
    return { callerFile: "app/caller.rb", callerScope: [...scope], imports: [], symbolTable: table };
  };

  it("reads `Organizer` under a COMPACT `TaxPreparation::Organizers::ToggleAnswerReview` as the namespace's class", () => {
    // One scope segment names three levels; the constant lookup's prefixes take it for one.
    const ctx = ctxIn(["TaxPreparation::Organizers::ToggleAnswerReview"]);
    expect(lookup.findMember({ form: "instance", name: "Organizer" }, "answers", ctx)).toEqual({
      targetRelPath: organizerFile,
      targetSymbolId: "TaxPreparation::Organizer#answers",
    });
  });

  it("reads it under the nested spelling of the same scope", () => {
    const ctx = ctxIn(["TaxPreparation", "Organizers", "ToggleAnswerReview"]);
    expect(lookup.findMember({ form: "instance", name: "Organizer" }, "answers", ctx)?.targetSymbolId).toBe(
      "TaxPreparation::Organizer#answers",
    );
  });

  it("does not answer a name no namespace of the caller declares", () => {
    const ctx = ctxIn(["Crm::Clients::GetAvailable"]);
    expect(lookup.findMember({ form: "instance", name: "Organizer" }, "answers", ctx)).toBeNull();
  });

  it("still pins nothing for a member the class does not declare — its file-only answer names the right file", () => {
    const ctx = ctxIn(["TaxPreparation::Organizers::ToggleAnswerReview"]);
    expect(lookup.findMember({ form: "instance", name: "Organizer" }, "missing", ctx)).toEqual({
      targetRelPath: organizerFile,
      targetSymbolId: null,
    });
  });
});
