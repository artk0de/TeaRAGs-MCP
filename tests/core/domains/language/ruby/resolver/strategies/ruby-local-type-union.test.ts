/**
 * bd tea-rags-mcp-m99j1.2.1 — a receiver bound to a UNION (a YARD `[A, B]`
 * parameter, or one its callers type as a union) is the union dispatch
 * component's to answer, arm by arm.
 *
 * `localType` read the binding's bare `type` string — the FIRST arm — and so
 * resolved on that class alone: a member no arm defines came out as a file-only
 * edge into that arm's file (`model.arel_table` → `favourite.rb`, where `model`
 * is `Favourite | Bookmark | StatusPin` and `arel_table` is ActiveRecord's).
 * The strategy now declines a UNION binding, and the call ends with no edge.
 */
import { describe, expect, it } from "vitest";

import { CONTINUE } from "../../../../../../../src/core/contracts/resolution.js";
import {
  DEFAULT_AMBIGUOUS_RESOLVE_MODE,
  type CallContext,
  type CallRef,
  type DispatchEdge,
  type DispatchFanoutOutcome,
  type SymbolDefinition,
} from "../../../../../../../src/core/contracts/types/codegraph.js";
import type { RubyTypeRef, SymbolResolutionOutcome } from "../../../../../../../src/core/contracts/types/language.js";
import { RubyCallResolver } from "../../../../../../../src/core/domains/language/ruby/resolver/ruby-resolver.js";
import {
  RubyLocalTypeSymbolResolutionStrategy,
  type ResolverConfig,
} from "../../../../../../../src/core/domains/language/ruby/resolver/strategies/index.js";
import { InMemoryGlobalSymbolTable } from "../../../../../../../src/core/domains/trajectory/codegraph/symbols/symbol-table.js";

const cfg: ResolverConfig = { mode: DEFAULT_AMBIGUOUS_RESOLVE_MODE };

const sym = (symbolId: string, shortName: string, relPath: string, scope: string[]): SymbolDefinition => ({
  symbolId,
  fqName: symbolId,
  shortName,
  relPath,
  scope,
});

const symbolTable = new InMemoryGlobalSymbolTable();
symbolTable.upsertFile("app/invoice.rb", [
  sym("Invoice", "Invoice", "app/invoice.rb", []),
  sym("Invoice#firm", "firm", "app/invoice.rb", ["Invoice"]),
]);
symbolTable.upsertFile("app/client.rb", [
  sym("Client", "Client", "app/client.rb", []),
  sym("Client#firm", "firm", "app/client.rb", ["Client"]),
]);

const call = (member: string): CallRef => ({ callText: `item.${member}`, receiver: "item", member, startLine: 3 });

const context = (typeRef: RubyTypeRef | undefined): CallContext => ({
  callerFile: "app/services/billing.rb",
  callerScope: ["Billing"],
  imports: [],
  symbolTable,
  localBindings: { item: [{ line: 2, type: "Invoice", ...(typeRef === undefined ? {} : { typeRef }) }] },
});

const invoice: RubyTypeRef = { form: "instance", name: "Invoice" };
const client: RubyTypeRef = { form: "instance", name: "Client" };
/** Spelled as the walker spells a YARD `[Invoice, Client]` parameter. */
const union = context({ form: "union", members: [invoice, client] });
const firstArmOnly = context(undefined);

describe("RubyLocalTypeSymbolResolutionStrategy — a union binding (m99j1.2.1)", () => {
  it("declines a union-bound receiver instead of reading it as its first arm", () => {
    const outcome: SymbolResolutionOutcome = new RubyLocalTypeSymbolResolutionStrategy(cfg).attempt(
      call("arel_table"),
      union,
    );
    expect(outcome).toEqual(CONTINUE);
  });

  // `recalculate`, a member no framework answers: `arel_table` is ActiveRecord's own, and a
  // file-only edge for it is refused (bd tea-rags-mcp-m99j1.2.1).
  it("still resolves a plain binding, to a file-only edge when the class declares no such member", () => {
    const outcome = new RubyLocalTypeSymbolResolutionStrategy(cfg).attempt(call("recalculate"), firstArmOnly);
    expect(outcome).toMatchObject({
      kind: "resolved",
      target: { targetRelPath: "app/invoice.rb", targetSymbolId: null },
    });
    expect(new RubyLocalTypeSymbolResolutionStrategy(cfg).attempt(call("firm"), firstArmOnly)).toMatchObject({
      kind: "resolved",
      target: { targetSymbolId: "Invoice#firm" },
    });
  });

  it("through the resolver: a member no arm defines gets no edge, one an arm defines reaches every arm", () => {
    expect(new RubyCallResolver().resolve(call("arel_table"), union)).toBeNull();
    const outcome: DispatchFanoutOutcome = new RubyCallResolver().resolveDispatch(call("firm"), union);
    if (outcome.kind !== "edges") throw new Error(`expected edges outcome, got ${outcome.kind}`);
    const targets: (string | null)[] = outcome.edges.map((edge: DispatchEdge) => edge.targetSymbolId).sort();
    expect(targets).toEqual(["Client#firm", "Invoice#firm"]);
  });
});
