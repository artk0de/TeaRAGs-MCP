/**
 * Ruby dynamic fan — a chain rooted in a typed value whose hop leaves the
 * project (bd tea-rags-mcp-6vpb3, mmre6).
 *
 * `document.original_file.blob`: `document` is typed (by its callers, as a
 * union) and `has_one_attached :original_file` declares the hop, whose value is
 * Active Storage's. No in-project `#blob` is reachable. Yet the name-matched fan
 * bound the call to every `#blob` the project spelled: with a union-typed root
 * and a namesake of the hop elsewhere the chain typed to nothing, and the tail
 * had project definitions, so the framework-hop evidence of m99j1.2.3 stayed
 * silent (it stops at a typed root on purpose, bd tea-rags-mcp-2a5oo).
 *
 * The evidence added here is the hop's DECLARATION: when every value the project
 * declares for the hop on the root's types is outside the project — an external
 * class, a container, nil — the chain leaves, the fan declines, and the miss
 * classifier reads the call as `externalSkipped`. A hop nothing declares keeps
 * its unknown provider and its name match (the 2a5oo miss stays a miss).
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
import type { RubyTypeRef } from "../../../../../../../src/core/contracts/types/language.js";
import { RubyCallResolver } from "../../../../../../../src/core/domains/language/ruby/resolver/ruby-resolver.js";
import { RubyDynamicDispatchResolver } from "../../../../../../../src/core/domains/language/ruby/resolver/strategies/index.js";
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

const instance = (name: string): RubyTypeRef => ({ form: "instance", name });
const union = (...members: RubyTypeRef[]): RubyTypeRef => ({ form: "union", members });

/** The targets the dynamic fan-out emits for `site`. */
function fanTargets(site: CallRef, context: CallContext): (string | null)[] {
  const outcome: DispatchFanoutOutcome = new RubyDynamicDispatchResolver({
    mode: DEFAULT_AMBIGUOUS_RESOLVE_MODE,
  }).resolveDispatch(site, context);
  if (outcome.kind !== "edges") throw new Error(`expected edges outcome, got ${outcome.kind}`);
  return outcome.edges.map((edge: DispatchEdge) => edge.targetSymbolId);
}

const call = (receiver: string, member: string): CallRef => ({
  callText: `${receiver}.${member}`,
  receiver,
  member,
  startLine: 3,
});

const ATTACHMENT: RubyTypeRef = instance("ActiveStorage::Attached::One");

/** The monolith shape: the accessor is declared on one arm, spelled as a namesake elsewhere, `blob` namesakes abound. */
function attachmentContext(root: RubyTypeRef): { context: CallContext; symbolTable: InMemoryGlobalSymbolTable } {
  const symbolTable = table([
    sym("TaxPreparation::Document", "app/models/tax_preparation/document.rb"),
    sym("TaxPreparation::Document#original_file", "app/models/tax_preparation/document.rb"),
    sym("Document", "app/models/document.rb"),
    sym("UnrelatedSerializer#original_file", "app/serializers/unrelated_serializer.rb"),
    sym("UnrelatedSerializer#blob", "app/serializers/unrelated_serializer.rb"),
    sym("UnrelatedSerializer#attachment", "app/serializers/unrelated_serializer.rb"),
    sym("BlobStatus#blob", "app/lib/tech/blob_status.rb"),
  ]);
  return {
    symbolTable,
    context: {
      callerFile: "app/helpers/tax_preparation/documents_helper.rb",
      callerScope: [],
      imports: [],
      symbolTable,
      localBindings: { document: [{ line: 1, type: "TaxPreparation::Document", typeRef: root }] },
      structuredReturnTypes: { "TaxPreparation::Document#original_file": ATTACHMENT },
    },
  };
}

describe("Ruby dynamic fan — a typed chain whose hop leaves the project (6vpb3, mmre6)", () => {
  describe("an attachment accessor: the hop is declared, its value is Active Storage's", () => {
    it("a union-typed root: document.original_file.blob reaches no in-project #blob and is externalSkipped", () => {
      const { context, symbolTable } = attachmentContext(
        union(instance("TaxPreparation::Document"), instance("Document")),
      );
      expect(fanTargets(call("document.original_file", "blob"), context)).toEqual([]);
      expect(fanTargets(call("document.original_file", "attachment"), context)).toEqual([]);
      const resolver = new RubyCallResolver();
      expect(classifyResolveMiss(call("document.original_file", "blob"), context, resolver, symbolTable)).toBe(
        "externalSkipped",
      );
    });

    it("a single-typed root answers the same with the hop's namesake present", () => {
      const { context } = attachmentContext(instance("TaxPreparation::Document"));
      expect(fanTargets(call("document.original_file", "blob"), context)).toEqual([]);
    });

    it("an untyped root is no evidence: the namesake of the hop is the name match it was", () => {
      const { context } = attachmentContext(instance("TaxPreparation::Document"));
      const untyped: CallContext = { ...context, localBindings: undefined };
      expect(fanTargets(call("document.original_file", "blob"), untyped)).toEqual([
        "UnrelatedSerializer#blob",
        "BlobStatus#blob",
      ]);
    });
  });

  // The fact has to be DECLARED (`# @return [nil]`): the walker records no return fact for a
  // body that merely evaluates to `nil`, so `def firm; nil; end` alone leaves the hop undeclared
  // and that shape of bd tea-rags-mcp-mmre6 keeps its name match.
  describe("a hop every arm declares nil: nothing answers the next member", () => {
    const nilHop = (): CallContext => {
      const symbolTable = table([
        sym("A", "app/models/a.rb"),
        sym("B", "app/models/b.rb"),
        sym("A#firm", "app/models/a.rb"),
        sym("B#firm", "app/models/b.rb"),
        sym("Unrelated#brand_token", "app/models/unrelated.rb"),
      ]);
      return {
        callerFile: "app/models/flow.rb",
        callerScope: [],
        imports: [],
        symbolTable,
        localBindings: { item: [{ line: 1, type: "A", typeRef: union(instance("A"), instance("B")) }] },
        structuredReturnTypes: { "A#firm": { form: "nil" }, "B#firm": { form: "nil" } },
      };
    };

    it("item.firm.brand_token reaches no in-project #brand_token and is externalSkipped", () => {
      const context = nilHop();
      expect(fanTargets(call("item.firm", "brand_token"), context)).toEqual([]);
      expect(
        classifyResolveMiss(call("item.firm", "brand_token"), context, new RubyCallResolver(), context.symbolTable),
      ).toBe("externalSkipped");
    });
  });

  describe("what is no evidence", () => {
    it("a hop nothing declares on the root's chain keeps its unknown provider — and its name match", () => {
      const symbolTable = table([sym("Svc", "app/services/svc.rb"), sym("Unrelated#data", "app/lib/unrelated.rb")]);
      const context: CallContext = {
        callerFile: "app/jobs/job.rb",
        callerScope: [],
        imports: [],
        symbolTable,
        localBindings: { svc: [{ line: 1, type: "Svc" }] },
      };
      expect(fanTargets(call("svc.result", "data"), context)).toEqual(["Unrelated#data"]);
    });

    it("a hop declared to yield an IN-PROJECT type keeps the chain in the project", () => {
      const symbolTable = table([
        sym("Order", "app/models/order.rb"),
        sym("Customer", "app/models/customer.rb"),
        sym("Order#customer", "app/models/order.rb"),
        sym("Customer#total", "app/models/customer.rb"),
        sym("Unrelated#total", "app/lib/unrelated.rb"),
      ]);
      const context: CallContext = {
        callerFile: "app/services/billing.rb",
        callerScope: [],
        imports: [],
        symbolTable,
        localBindings: { order: [{ line: 1, type: "Order" }] },
        structuredReturnTypes: { "Order#customer": instance("Customer") },
      };
      // Typed through the hop, the chain is the exact chain's: Customer#total, never a fan.
      expect(new RubyCallResolver().resolve(call("order.customer", "total"), context)).toEqual({
        targetRelPath: "app/models/customer.rb",
        targetSymbolId: "Customer#total",
      });
    });
  });
});
