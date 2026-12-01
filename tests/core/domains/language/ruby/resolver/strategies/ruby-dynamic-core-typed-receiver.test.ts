/**
 * Ruby dynamic fan — a receiver evidenced to be a CORE-typed value (bd
 * tea-rags-mcp-m99j1.2.3).
 *
 * The name-matched fallback binds an untyped receiver's call to the one
 * in-project def that spells the member, at confidence 1. When the callee is
 * really Ruby's own (`options.keys`, `list.include?`) or the receiver a
 * framework value (`record.errors`), that def is a namesake on an unrelated
 * class: on mastodon 88 of 200 sampled single-survivor edges were wrong.
 *
 * Three kinds of evidence decline it:
 *   - the member is a Ruby core member — `x.keys` → `Settings#keys` is the Hash
 *     method whatever `x` holds;
 *   - the receiver chain's last hop is a method no project file defines and no
 *     core class answers (`record.errors.add`) — the framework provides it, so
 *     the value it returns is theirs to type;
 *   - the receiver is a `%w[...]` / `%i(...)` literal — an Array, like `[]`.
 *
 * A def on a REOPENED core class answers on such a receiver (`String#blank?`
 * under fast_blank), so it is the one candidate that survives.
 */
import { describe, expect, it } from "vitest";

import {
  DEFAULT_AMBIGUOUS_RESOLVE_MODE,
  type CallContext,
  type CallRef,
  type DispatchEdge,
  type DispatchFanoutOutcome,
  type SymbolDefinition,
} from "../../../../../../../src/core/contracts/types/codegraph.js";
import { RubyCallResolver } from "../../../../../../../src/core/domains/language/ruby/resolver/ruby-resolver.js";
import {
  classifyRubyLiteralReceiver,
  receiverIsIndexAccess,
  RubyDynamicDispatchResolver,
} from "../../../../../../../src/core/domains/language/ruby/resolver/strategies/index.js";
import { rubyLiteralClass } from "../../../../../../../src/core/domains/language/ruby/resolver/unreachable-namesakes.js";
import { residualKindOf } from "../../../../../../../src/core/domains/trajectory/codegraph/residual/residual-site-builder.js";
import { classifyResolveMiss } from "../../../../../../../src/core/domains/trajectory/codegraph/symbols/resolution-runner.js";
import { InMemoryGlobalSymbolTable } from "../../../../../../../src/core/domains/trajectory/codegraph/symbols/symbol-table.js";

function sym(symbolId: string, relPath: string): SymbolDefinition {
  const cut = Math.max(symbolId.lastIndexOf("#"), symbolId.lastIndexOf("."));
  return {
    symbolId,
    fqName: symbolId,
    shortName: cut === -1 ? symbolId : symbolId.slice(cut + 1),
    relPath,
    scope: cut === -1 ? [] : symbolId.slice(0, cut).split("::"),
  };
}

function table(defs: SymbolDefinition[]): InMemoryGlobalSymbolTable {
  const t = new InMemoryGlobalSymbolTable();
  const byFile = new Map<string, SymbolDefinition[]>();
  for (const def of defs) byFile.set(def.relPath, [...(byFile.get(def.relPath) ?? []), def]);
  for (const [relPath, fileDefs] of byFile) t.upsertFile(relPath, fileDefs);
  return t;
}

function ctx(symbolTable: InMemoryGlobalSymbolTable): CallContext {
  return { callerFile: "app/caller.rb", callerScope: [], imports: [], symbolTable };
}

const call = (receiver: string, member: string): CallRef => ({
  callText: `${receiver}.${member}`,
  receiver,
  member,
  startLine: 3,
});

/** The targets the dynamic fan-out emits for `site` — the name-matched edge under test. */
function fanTargets(site: CallRef, context: CallContext): (string | null)[] {
  const outcome: DispatchFanoutOutcome = new RubyDynamicDispatchResolver({
    mode: DEFAULT_AMBIGUOUS_RESOLVE_MODE,
  }).resolveDispatch(site, context);
  if (outcome.kind !== "edges") throw new Error(`expected edges outcome, got ${outcome.kind}`);
  return outcome.edges.map((edge: DispatchEdge) => edge.targetSymbolId);
}

describe("Ruby dynamic fan — core-typed receiver (m99j1.2.3)", () => {
  describe("the member is a Ruby core member", () => {
    it("declines the call bound to a namesake on a project class: options.keys → Settings#keys is the Hash method", () => {
      const context = ctx(
        table([
          sym("Settings::DSL::ClassMethods#keys", "app/lib/settings.rb"),
          sym("Settings#mode", "app/lib/settings.rb"),
        ]),
      );
      expect(fanTargets(call("options", "keys"), context)).toEqual([]);
      // A member outside the core vocabulary is still the name match it was.
      expect(fanTargets(call("options", "mode"), context)).toEqual(["Settings#mode"]);
    });

    it("keeps the project's patch of the core class and drops the namesake beside it", () => {
      const context = ctx(
        table([sym("Hash#keys", "config/initializers/core_ext.rb"), sym("Settings#keys", "app/lib/settings.rb")]),
      );
      expect(fanTargets(call("options", "keys"), context)).toEqual(["Hash#keys"]);
    });
  });

  describe("the receiver chain's last hop is a method no project file defines", () => {
    const recordCalls = (): [CallRef, InMemoryGlobalSymbolTable] => [
      call("record.errors", "add"),
      table([sym("Report#add", "app/forms/report.rb")]),
    ];

    it("declines the call: record.errors.add → Report#add", () => {
      const [site, symbolTable] = recordCalls();
      expect(fanTargets(site, ctx(symbolTable))).toEqual([]);
    });

    it("is externalSkipped once declined — out of the recall denominator and out of the residual rows", () => {
      const [site, symbolTable] = recordCalls();
      const callCtx = ctx(symbolTable);
      const resolver = new RubyCallResolver();
      expect(resolver.targetsExternalImport(site, callCtx)).toBe(true);
      const bucket = classifyResolveMiss(site, callCtx, resolver, symbolTable);
      expect(bucket).toBe("externalSkipped");
      expect(residualKindOf({ receiverKind: "dynamic", outcome: "unresolved", missBucket: bucket })).toBeNull();
    });

    it("leaves a CORE member on such a hop to its own bucket: row.cells.each is coreAmbiguous, the more specific verdict", () => {
      const symbolTable = table([sym("Report#each", "app/models/report.rb")]);
      const callCtx = ctx(symbolTable);
      expect(fanTargets(call("row.cells", "each"), callCtx)).toEqual([]);
      expect(classifyResolveMiss(call("row.cells", "each"), callCtx, new RubyCallResolver(), symbolTable)).toBe(
        "coreAmbiguous",
      );
    });

    it("keeps the project's patch of a core class on such a hop and drops the namesake beside it: account.note.blank? → String#blank?", () => {
      const context = ctx(
        table([sym("String#blank?", "config/initializers/fast_blank.rb"), sym("Report#blank?", "app/forms/report.rb")]),
      );
      expect(fanTargets(call("account.note", "blank?"), context)).toEqual(["String#blank?"]);
    });

    it("a hop every object answers is no evidence — `dup` is Ruby's, its value the receiver's own: widget.dup.discount still fans", () => {
      const context = ctx(table([sym("Price#discount", "app/models/price.rb")]));
      expect(fanTargets(call("widget.dup", "discount"), context)).toEqual(["Price#discount"]);
      // The same member on an undefined, non-core hop is declined.
      expect(fanTargets(call("widget.note", "discount"), context)).toEqual([]);
    });

    it("a hop the project defines is no evidence — order.customer.total still fans; the same member on an undefined hop is declined", () => {
      const context = ctx(
        table([sym("Order#customer", "app/models/order.rb"), sym("Invoice#total", "app/models/invoice.rb")]),
      );
      expect(fanTargets(call("order.customer", "total"), context)).toEqual(["Invoice#total"]);
      expect(fanTargets(call("order.memo", "total"), context)).toEqual([]);
    });

    it("a chain rooted in a type the project declares is no evidence — firm.settings.total still fans and is not claimed as external", () => {
      const symbolTable = table([sym("Firm", "app/models/firm.rb"), sym("Report#total", "app/forms/report.rb")]);
      const callCtx: CallContext = { ...ctx(symbolTable), localBindings: { firm: [{ line: 1, type: "Firm" }] } };
      expect(fanTargets(call("firm.settings", "total"), callCtx)).toEqual(["Report#total"]);
      expect(new RubyCallResolver().targetsExternalImport(call("firm.settings", "total"), callCtx)).toBe(false);
    });

    it("a chain rooted in a project constant is no evidence — IpBlock.severity_block.containing still fans", () => {
      const context = ctx(
        table([
          sym("IpBlock", "app/models/ip_block.rb"),
          sym("InetContainer.containing", "app/models/concerns/inet_container.rb"),
        ]),
      );
      expect(fanTargets(call("IpBlock.severity_block", "containing"), context)).toEqual(["InetContainer.containing"]);
    });

    it("a hop every object answers is no evidence to the classifier either — x.class.name is not claimed", () => {
      const context = ctx(table([sym("Tag#label", "app/models/tag.rb")]));
      expect(fanTargets(call("x.name", "label"), context)).toEqual(["Tag#label"]);
      expect(new RubyCallResolver().targetsExternalImport(call("x.class.name", "label"), context)).toBe(false);
    });

    it("does not claim the hop the project defines as external", () => {
      const symbolTable = table([
        sym("Order#customer", "app/models/order.rb"),
        sym("Invoice#total", "app/models/invoice.rb"),
      ]);
      const callCtx = ctx(symbolTable);
      const resolver = new RubyCallResolver();
      expect(resolver.targetsExternalImport(call("order.customer", "total"), callCtx)).toBe(false);
      expect(classifyResolveMiss(call("order.memo", "total"), callCtx, resolver, symbolTable)).toBe("externalSkipped");
    });
  });

  describe("a %w / %i literal is an Array", () => {
    it("classifyRubyLiteralReceiver reads %w and %i with any delimiter; other %-literals and an unterminated one stay untyped", () => {
      expect(classifyRubyLiteralReceiver("%w[a b]")).toBe("Array");
      expect(classifyRubyLiteralReceiver("%w(avatar header)")).toBe("Array");
      expect(classifyRubyLiteralReceiver("%i(public unlisted)")).toBe("Array");
      expect(classifyRubyLiteralReceiver("%W(a)")).toBe("Array");
      expect(classifyRubyLiteralReceiver("%r{^a}")).toBeNull();
      expect(classifyRubyLiteralReceiver("%w(a b")).toBeNull();
    });

    it("narrows like [] does: %w(a b).include? keeps Array#include?, drops the namesake beside it", () => {
      const context = ctx(
        table([
          sym("FastIpMap#include?", "app/lib/fast_ip_map.rb"),
          sym("Array#include?", "config/initializers/core_ext.rb"),
        ]),
      );
      expect(fanTargets(call("%w(a b)", "include?"), context)).toEqual(["Array#include?"]);
    });

    // Found by the codex validation of 2026-12-01: Ruby takes any printable ASCII
    // character but a letter or a digit as the delimiter and nests a paired one,
    // and the first regex read only `[]`, `()` and `{}` without nesting — so
    // `%w!a b!` fell back to the name match like an untyped receiver.
    it("reads a word literal with ANY delimiter, nested pairs included", () => {
      expect(classifyRubyLiteralReceiver("%w!a b!")).toBe("Array");
      expect(classifyRubyLiteralReceiver("%w<a b>")).toBe("Array");
      expect(classifyRubyLiteralReceiver("%w|a b|")).toBe("Array");
      expect(classifyRubyLiteralReceiver("%i^a b^")).toBe("Array");
      expect(classifyRubyLiteralReceiver("%w_a b_")).toBe("Array");
      expect(classifyRubyLiteralReceiver("%w(a(b)c)")).toBe("Array");
      expect(classifyRubyLiteralReceiver("%w[[a] [b]]")).toBe("Array");
      expect(classifyRubyLiteralReceiver("%w[a\\]b]")).toBe("Array");
      expect(classifyRubyLiteralReceiver("%w()")).toBe("Array");
      // The closer has to END the receiver: this is a literal followed by more text.
      expect(classifyRubyLiteralReceiver("%w(a b)foo")).toBeNull();
      // An unpaired closer never closes: `%w[a b)` is no literal Ruby accepts.
      expect(classifyRubyLiteralReceiver("%w[a b)")).toBeNull();
      // A letter right after `%w` spells no delimiter.
      expect(classifyRubyLiteralReceiver("%wday")).toBeNull();
    });

    it("every delimiter narrows alike: the unrelated namesake is dropped whatever the delimiter", () => {
      const context = ctx(table([sym("Unrelated#custom_token", "app/lib/unrelated.rb")]));
      expect(fanTargets(call("%w!a b!", "custom_token"), context)).toEqual([]);
      expect(fanTargets(call("%w(a(b)c)", "custom_token"), context)).toEqual([]);
      expect(fanTargets(call("%i^a b^", "custom_token"), context)).toEqual([]);
    });

    // The miss classifier reads the same literal (`rubyLiteralClass`): the declined call is
    // `externalSkipped`, out of the recall denominator, unless a patch of Array answers.
    it("the miss classifier reads the same literal: externalSkipped unless an Array patch answers", () => {
      const symbolTable = table([sym("Unrelated#custom_token", "app/lib/unrelated.rb")]);
      const callCtx = ctx(symbolTable);
      const resolver = new RubyCallResolver();
      expect(resolver.targetsExternalImport(call("%w!a b!", "custom_token"), callCtx)).toBe(true);
      expect(classifyResolveMiss(call("%w!a b!", "custom_token"), callCtx, resolver, symbolTable)).toBe(
        "externalSkipped",
      );
      // A core member on the literal is external too, not `coreAmbiguous`: the literal types the receiver.
      expect(classifyResolveMiss(call("%i^a b^", "keys"), callCtx, resolver, symbolTable)).toBe("externalSkipped");
      const patched = ctx(
        table([
          sym("Array#custom_token", "config/initializers/core_ext.rb"),
          sym("Unrelated#custom_token", "app/lib/unrelated.rb"),
        ]),
      );
      expect(new RubyCallResolver().targetsExternalImport(call("%w!a b!", "custom_token"), patched)).toBe(false);
    });

    // Same validation: `%i[a b]` ends in `]` and contains `[`, so the index-access
    // gate took it for `opts[k]` and the project's own `Array#first` was never reached.
    it("a square-bracket word literal is no element reference: %i[a b].first keeps Array#first", () => {
      const context = ctx(
        table([sym("Unrelated#first", "app/lib/unrelated.rb"), sym("Array#first", "config/initializers/core_ext.rb")]),
      );
      expect(fanTargets(call("%i[a b]", "first"), context)).toEqual(["Array#first"]);
    });

    // Same validation: both narrowers compared the LAST scope segment, so a project
    // class that merely spells a core class inside a namespace passed for a reopen.
    describe("a class that merely spells a core class inside a namespace is no reopen", () => {
      const namespaced = (): CallContext =>
        ctx(
          table([
            sym("Project::Hash#keys", "app/lib/project/hash.rb"),
            sym("Project::Hash#merge", "app/lib/project/hash.rb"),
          ]),
        );

      it("under core-member evidence: x.keys → Project::Hash#keys is declined", () => {
        expect(fanTargets(call("x", "keys"), namespaced())).toEqual([]);
      });

      it("for a literal receiver too: {}.merge → Project::Hash#merge is declined", () => {
        expect(fanTargets(call("{}", "merge"), namespaced())).toEqual([]);
      });

      it("while a top-level reopen of the core class is kept", () => {
        const context = ctx(table([sym("Hash#keys", "config/initializers/core_ext.rb")]));
        expect(fanTargets(call("x", "keys"), context)).toEqual(["Hash#keys"]);
      });
    });
  });
});

/**
 * bd tea-rags-mcp-wc2ga — a whole `[...]` / `{...}` literal is a literal, not an
 * element reference. The index-access gate took `[1, 2]` for `opts[k]`, so the
 * project's own `Array#first` was never reached; and the miss classifier did not
 * read the shape, so a declined call was a new miss instead of `externalSkipped`.
 */
describe("Ruby dynamic fan — whole bracket literals (wc2ga)", () => {
  it("the shape is a whole literal and nothing else", () => {
    expect(classifyRubyLiteralReceiver("[1, 2]")).toBe("Array");
    expect(classifyRubyLiteralReceiver("{ a: 1 }")).toBe("Hash");
    expect(classifyRubyLiteralReceiver("[{ a: 1 }, [2, 3]]")).toBe("Array");
    expect(classifyRubyLiteralReceiver("[")).toBe("Array");
    // An index on a literal: the closer leaves a tail.
    expect(receiverIsIndexAccess("[1, 2][0]")).toBe(true);
    expect(receiverIsIndexAccess("{ a: 1 }[:a]")).toBe(true);
    expect(receiverIsIndexAccess("opts[k]")).toBe(true);
    // A whole literal is no element reference.
    expect(receiverIsIndexAccess("[1, 2]")).toBe(false);
    expect(receiverIsIndexAccess("{ a: 1 }")).toBe(false);
    expect(receiverIsIndexAccess("[[1], [2]]")).toBe(false);
  });

  it("a whole array literal keeps the project's Array reopen and drops the namesake beside it", () => {
    const context = ctx(
      table([sym("FastIpMap#first", "app/lib/fast_ip_map.rb"), sym("Array#first", "config/initializers/core_ext.rb")]),
    );
    expect(fanTargets(call("[1, 2]", "first"), context)).toEqual(["Array#first"]);
  });

  it("a hash literal keeps the project's Hash reopen", () => {
    const context = ctx(table([sym("Hash#deep_stringify_keys", "config/initializers/core_ext.rb")]));
    expect(fanTargets(call("{ a: 1 }", "deep_stringify_keys"), context)).toEqual(["Hash#deep_stringify_keys"]);
  });

  it("a member no reopen of the literal's class answers reaches nothing", () => {
    const context = ctx(table([sym("Unrelated#custom_token", "app/lib/unrelated.rb")]));
    expect(fanTargets(call("[1, 2]", "custom_token"), context)).toEqual([]);
    expect(fanTargets(call("{ a: 1 }", "custom_token"), context)).toEqual([]);
  });

  it("the miss classifier reads the same literal: externalSkipped, and external while a reopen answers", () => {
    const symbolTable = table([
      sym("Unrelated#custom_token", "app/lib/unrelated.rb"),
      sym("Hash#custom_token", "config/initializers/core_ext.rb"),
    ]);
    const callCtx = ctx(symbolTable);
    const resolver = new RubyCallResolver();
    expect(rubyLiteralClass("[1, 2]")).toBe("Array");
    expect(rubyLiteralClass("{ a: 1 }")).toBe("Hash");
    expect(classifyResolveMiss(call("[1, 2]", "custom_token"), callCtx, resolver, symbolTable)).toBe("externalSkipped");
    expect(classifyResolveMiss(call("[1, 2]", "keys"), callCtx, resolver, symbolTable)).toBe("externalSkipped");
    expect(resolver.targetsExternalImport(call("{ a: 1 }", "custom_token"), callCtx)).toBe(false);
  });
});
