/**
 * Ruby typed receiver — a member the FRAMEWORK answers (bd tea-rags-mcp-m99j1.2.1,
 * the monolith labelling of 2026-12-01).
 *
 * A typed-receiver strategy used to answer a member the type's in-project chain
 * does not declare with a FILE-ONLY edge into the type's file. For `save!`,
 * `id`, `nil?`, `class`, `message` — ActiveRecord / Object / Exception members —
 * that edge is wrong: on the monolith 39 of 43 such edges on caller-typed
 * parameters were labelled wrong, and the 4 right ones were members a
 * declaration in the file generates (an enum predicate).
 *
 * The rule: a file-only answer is kept only for a member no framework
 * vocabulary answers. A framework member the chain does not pin is a miss, and
 * the miss classifier reads it as `externalSkipped` — the same verdict an
 * UNTYPED receiver already gets (bd tea-rags-mcp-2m83f.24, m99j1.2.3).
 */
import { describe, expect, it } from "vitest";

import {
  DEFAULT_AMBIGUOUS_RESOLVE_MODE,
  type CallContext,
  type CallRef,
  type SymbolDefinition,
} from "../../../../../../../src/core/contracts/types/codegraph.js";
import { RubyCallResolver } from "../../../../../../../src/core/domains/language/ruby/resolver/ruby-resolver.js";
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

/** `firm` is a local the walker typed `Firm`; `Invoice` spells the same members elsewhere in the project. */
function ctx(symbolTable: InMemoryGlobalSymbolTable): CallContext {
  return {
    callerFile: "app/services/billing.rb",
    callerScope: [],
    imports: [],
    symbolTable,
    localBindings: { firm: [{ line: 1, type: "Firm" }] },
  };
}

const call = (receiver: string, member: string): CallRef => ({
  callText: `${receiver}.${member}`,
  receiver,
  member,
  startLine: 3,
});

const FIRM = sym("Firm", "app/models/firm.rb");
const NAMESAKES_ELSEWHERE = [
  sym("Invoice#save!", "app/models/invoice.rb"),
  sym("Invoice#id", "app/models/invoice.rb"),
  sym("Invoice#nil?", "app/models/invoice.rb"),
  sym("Invoice#upload_status_uploaded?", "app/models/invoice.rb"),
];
const FILE_ONLY_INTO_FIRM = { targetRelPath: "app/models/firm.rb", targetSymbolId: null };

describe("Ruby typed receiver — a member the framework answers (m99j1.2.1)", () => {
  describe("the typed-receiver walk", () => {
    it("answers a framework member the type's chain does not declare with NO edge, not a file-only one", () => {
      const resolver = new RubyCallResolver();
      const context = ctx(table([FIRM, ...NAMESAKES_ELSEWHERE]));
      expect(resolver.resolve(call("firm", "save!"), context)).toBeNull(); // Rails persistence
      expect(resolver.resolve(call("firm", "id"), context)).toBeNull(); // ActiveRecord builtin
      expect(resolver.resolve(call("firm", "nil?"), context)).toBeNull(); // Ruby core
      expect(resolver.resolve(call("firm", "class"), context)).toBeNull();
      expect(resolver.resolve(call("firm", "message"), context)).toBeNull();
    });

    it("keeps the file-only answer for a member no framework vocabulary answers", () => {
      const resolver = new RubyCallResolver();
      expect(
        resolver.resolve(call("firm", "upload_status_uploaded?"), ctx(table([FIRM, ...NAMESAKES_ELSEWHERE]))),
      ).toEqual(FILE_ONLY_INTO_FIRM);
    });

    it("a project override on the type's chain still pins: class Firm; def save! answers firm.save!", () => {
      const resolver = new RubyCallResolver();
      const firmOverride = sym("Firm#save!", "app/models/firm.rb");
      expect(resolver.resolve(call("firm", "save!"), ctx(table([FIRM, firmOverride, ...NAMESAKES_ELSEWHERE])))).toEqual(
        {
          targetRelPath: "app/models/firm.rb",
          targetSymbolId: "Firm#save!",
        },
      );
    });

    it("a member the type declares is exact, as before", () => {
      const resolver = new RubyCallResolver();
      const firmTotal = sym("Firm#total", "app/models/firm.rb");
      expect(resolver.resolve(call("firm", "total"), ctx(table([FIRM, firmTotal])))).toEqual({
        targetRelPath: "app/models/firm.rb",
        targetSymbolId: "Firm#total",
      });
    });

    // bd tea-rags-mcp-6dbms — `e.message` with `e` a rescued MarketplaceError whose IN-PROJECT
    // subclasses override `message`: the file-only edge into the type's file was the right answer,
    // the overrides live there. A framework member is a miss only when no subtype declares it.
    // Spelled the way the walker spells it: the rescue clause types `e` by the BARE name, the
    // symbols and the ancestry record carry the qualified one, and an ancestor is raw source text.
    it("keeps the file-only edge when an in-project subtype of the type declares the member", () => {
      const gateway = "app/lib/supporting/marketplace/gateway.rb";
      const context = ctx(
        table([
          sym("Supporting::Marketplace::MarketplaceError", gateway),
          sym("Supporting::Marketplace::RequestError", gateway),
          sym("Supporting::Marketplace::RequestError#message", gateway),
          sym("Supporting::Marketplace::UnavailableError", gateway),
          sym("Supporting::Marketplace::UnavailableError#message", gateway),
          FIRM,
        ]),
      );
      context.callerScope = ["Supporting", "Marketplace", "Product", "Index"];
      context.localBindings = { e: [{ line: 1, type: "MarketplaceError" }] };
      context.classAncestors = {
        "Supporting::Marketplace::RequestError": ["MarketplaceError"],
        "Supporting::Marketplace::UnavailableError": ["MarketplaceError"],
      };
      const resolver = new RubyCallResolver();
      expect(resolver.resolve(call("e", "message"), context)).toEqual({ targetRelPath: gateway, targetSymbolId: null });
      expect(resolver.targetsExternalImport(call("e", "message"), context)).toBe(false);
    });
  });

  // The third monolith re-measure (R6, 2026-12-01) named the file-only edges the first rule
  // left: members Rails generates for every attribute and every model, a receiver typed
  // `Object`, and a member only the subtypes declare.
  describe("what the third re-measure named", () => {
    it("a dirty-tracking accessor and a class-level schema reader are framework members", () => {
      const resolver = new RubyCallResolver();
      const context = ctx(table([FIRM, ...NAMESAKES_ELSEWHERE]));
      expect(resolver.resolve(call("firm", "body_previously_was"), context)).toBeNull();
      expect(resolver.resolve(call("firm", "irs_enabled_changed?"), context)).toBeNull();
      expect(resolver.targetsExternalImport(call("firm", "body_previously_was"), context)).toBe(true);
      const cls: CallContext = {
        ...context,
        localBindings: { cls: [{ line: 1, type: "Firm", valueKind: "class" }] },
      };
      expect(resolver.resolve(call("cls", "column_names"), cls)).toBeNull();
      expect(resolver.resolve(call("cls", "table_name"), cls)).toBeNull();
    });

    it("a receiver typed Object reaches nothing by file-only: every object's class is more specific", () => {
      const resolver = new RubyCallResolver();
      const context = ctx(table([sym("Object", "config/initializers/modularization.rb"), ...NAMESAKES_ELSEWHERE]));
      context.localBindings = { result: [{ line: 1, type: "Object" }] };
      expect(resolver.resolve(call("result", "all_types"), context)).toBeNull();
      // A def the project's own reopen of Object pins is still reached.
      const pinned = ctx(
        table([
          sym("Object", "config/initializers/modularization.rb"),
          sym("Object#to_param", "config/initializers/modularization.rb"),
        ]),
      );
      pinned.localBindings = { result: [{ line: 1, type: "Object" }] };
      expect(resolver.resolve(call("result", "to_param"), pinned)).toEqual({
        targetRelPath: "config/initializers/modularization.rb",
        targetSymbolId: "Object#to_param",
      });
    });

    // bd tea-rags-mcp-nbwox — `e.reason` on a rescued `MarketplaceError` whose subclasses declare
    // `reason` in the SAME file as the error: the type's file does hold the callee.
    it("a member only the subtypes declare keeps its file-only edge when they share the type's file", () => {
      const resolver = new RubyCallResolver();
      const context = ctx(
        table([
          sym("Supporting::Marketplace::MarketplaceError", "app/lib/supporting/marketplace/gateway.rb"),
          sym("Supporting::Marketplace::RequestError", "app/lib/supporting/marketplace/gateway.rb"),
          sym("Supporting::Marketplace::RequestError#reason", "app/lib/supporting/marketplace/gateway.rb"),
          FIRM,
        ]),
      );
      context.callerScope = ["Supporting", "Marketplace", "Product", "Show"];
      context.localBindings = { e: [{ line: 1, type: "MarketplaceError" }] };
      context.classAncestors = { "Supporting::Marketplace::RequestError": ["MarketplaceError"] };
      expect(resolver.resolve(call("e", "reason"), context)).toEqual({
        targetRelPath: "app/lib/supporting/marketplace/gateway.rb",
        targetSymbolId: null,
      });
    });

    // bd tea-rags-mcp-m99j1.2.1 — `actor.class.db_name` on a receiver typed the `Actor` concern:
    // `db_name` lives on each concrete actor class, so the concern's file is not the callee's.
    it("a member only the SUBTYPES declare is no file-only edge into the type's file", () => {
      const resolver = new RubyCallResolver();
      const context = ctx(
        table([
          sym("Actor", "lib/concerns/actor.rb"),
          sym("Employee", "app/models/employee.rb"),
          sym("Employee.db_name", "app/models/employee.rb"),
          FIRM,
        ]),
      );
      context.callerScope = ["Supporting", "ActivityFeed"];
      context.localBindings = { cls: [{ line: 1, type: "Actor", valueKind: "class" }] };
      context.classAncestors = { Employee: ["Actor"] };
      expect(resolver.resolve(call("cls", "db_name"), context)).toBeNull();
    });
  });

  describe("the miss classifier", () => {
    it("reads such a call as externalSkipped, even though a namesake lives elsewhere in the project", () => {
      const symbolTable = table([FIRM, ...NAMESAKES_ELSEWHERE]);
      const context = ctx(symbolTable);
      const resolver = new RubyCallResolver();
      for (const member of ["save!", "id", "nil?", "class", "message"]) {
        expect(resolver.targetsExternalImport(call("firm", member), context), member).toBe(true);
        expect(classifyResolveMiss(call("firm", member), context, resolver, symbolTable), member).toBe(
          "externalSkipped",
        );
      }
    });

    it("claims nothing for a member no framework answers, nor for one the type's chain pins", () => {
      const resolver = new RubyCallResolver();
      const open = ctx(table([FIRM, ...NAMESAKES_ELSEWHERE]));
      expect(resolver.targetsExternalImport(call("firm", "upload_status_uploaded?"), open)).toBe(false);
      const pinned = ctx(table([FIRM, sym("Firm#save!", "app/models/firm.rb"), ...NAMESAKES_ELSEWHERE]));
      expect(resolver.targetsExternalImport(call("firm", "save!"), pinned)).toBe(false);
    });

    it("does not reach an UNTYPED receiver: options.save! keeps the verdict the untyped arms gave it", () => {
      const resolver = new RubyCallResolver();
      const symbolTable = table([FIRM, ...NAMESAKES_ELSEWHERE]);
      const context: CallContext = { callerFile: "app/services/billing.rb", callerScope: [], imports: [], symbolTable };
      expect(resolver.targetsExternalImport(call("options", "save!"), context)).toBe(false);
    });
  });

  it("the default chain drops the call, so no later heuristic names a namesake: Invoice#save! is never the answer", () => {
    const resolver = new RubyCallResolver(DEFAULT_AMBIGUOUS_RESOLVE_MODE);
    expect(resolver.resolve(call("firm", "save!"), ctx(table([FIRM, ...NAMESAKES_ELSEWHERE])))).toBeNull();
  });
});
