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
import {
  relationAnswersMember,
  RubyDynamicDispatchResolver,
} from "../../../../../../../src/core/domains/language/ruby/resolver/strategies/index.js";
import { typedChainLeavesProject } from "../../../../../../../src/core/domains/language/ruby/resolver/strategies/type-propagation.js";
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

  // The fact is DECLARED — a YARD `@return [nil]`, or (since 141b3ce0e) a body whose every
  // exit answers `nil`, which the walker now records; a `nil` reached through an early return of
  // something else records nothing and keeps the hop's name match.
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

  // The monolith re-measure of ac9b28f6d (2026-12-01) found four shapes the first cut got
  // wrong; each is pinned here the way the production runner meets it.
  describe("what the re-measure corrected", () => {
    // bd tea-rags-mcp-94b5a — `user = signer.user`, then `user.present?`. The bound-call pass types
    // `user` to User and, for a member the framework answers, now refuses its file-only answer. It
    // used to be that answer that kept the fan off the call; the refusal must keep it off too: a
    // receiver a fact types is the exact chain's, whatever the chain then decides about the member.
    it("a receiver typed through a bound call is the exact chain's: user.present? fans to no namesake", () => {
      const symbolTable = table([
        sym("Signer", "app/models/signer.rb"),
        sym("User", "app/models/user.rb"),
        sym("DuplicatesMap#present?", "app/lib/duplicates_map.rb"),
        sym("OptionalValue#present?", "app/lib/optional_value.rb"),
      ]);
      const context: CallContext = {
        callerFile: "app/helpers/signers_helper.rb",
        callerScope: [],
        imports: [],
        symbolTable,
        localBindings: { signer: [{ line: 1, type: "Signer" }] },
        localCallBindings: { user: "user" },
        callResultBindings: { user: [{ line: 1, callee: "signer.user" }] },
        structuredReturnTypes: { "Signer#user": instance("User") },
      };
      expect(fanTargets(call("user", "present?"), context)).toEqual([]);
      expect(classifyResolveMiss(call("user", "present?"), context, new RubyCallResolver(), symbolTable)).toBe(
        "externalSkipped",
      );
    });

    // bd tea-rags-mcp-51t5g — `payment.bills.by_recurring_invoices`: a has_many relation is a
    // container, and its members are the model's CLASS members. The chain stays in the project.
    it("a hop declared as an ActiveRecord relation keeps the chain in the project: the scope is the name match it was", () => {
      const symbolTable = table([
        sym("ApplicationRecord", "app/models/application_record.rb"),
        sym("Payment", "app/models/payment.rb"),
        sym("Bill", "app/models/bill.rb"),
        sym("Payment#bills", "app/models/payment.rb"),
        sym("Bill.by_recurring_invoices", "app/models/bill.rb"),
      ]);
      const context: CallContext = {
        callerFile: "app/services/stripe_payment_create.rb",
        callerScope: [],
        imports: [],
        symbolTable,
        localBindings: { payment: [{ line: 1, type: "Payment" }] },
        structuredReturnTypes: { "Payment#bills": { form: "container", element: instance("Bill") } },
        classAncestors: { Bill: ["ApplicationRecord"], ApplicationRecord: ["ActiveRecord::Base"] },
      };
      // An ActiveRecord relation: the return-type binding pass sends the member to the model's class.
      expect(new RubyCallResolver().resolve(call("payment.bills", "by_recurring_invoices"), context)).toEqual({
        targetRelPath: "app/models/bill.rb",
        targetSymbolId: "Bill.by_recurring_invoices",
      });
      // A container of a project class with no model ancestry recorded: the name match it was.
      const plain: CallContext = { ...context, classAncestors: undefined };
      expect(fanTargets(call("payment.bills", "by_recurring_invoices"), plain)).toEqual(["Bill.by_recurring_invoices"]);
    });

    // bd tea-rags-mcp-j9thb — the root is typed as the BASE class, the attachment is declared on a
    // subtype. Wherever the call works, the hop is that declaration, and its value leaves.
    it("a hop undeclared on the root's chain but declared, leaving, on a subtype: no namesake", () => {
      const symbolTable = table([
        sym("Document", "app/models/document.rb"),
        sym("TaxPreparation::Document", "app/models/tax_preparation/document.rb"),
        sym("TaxPreparation::Document#original_file", "app/models/tax_preparation/document.rb"),
        sym("Args#blob_id", "app/lib/args.rb"),
        sym("BlobStatus#blob_id", "app/lib/tech/blob_status.rb"),
      ]);
      const context: CallContext = {
        callerFile: "app/services/tax_preparation/documents/duplicate.rb",
        callerScope: [],
        imports: [],
        symbolTable,
        localBindings: { document: [{ line: 1, type: "Document" }] },
        classAncestors: { "TaxPreparation::Document": ["Document"] },
        structuredReturnTypes: { "TaxPreparation::Document#original_file": ATTACHMENT },
      };
      expect(fanTargets(call("document.original_file", "blob_id"), context)).toEqual([]);
      expect(
        classifyResolveMiss(call("document.original_file", "blob_id"), context, new RubyCallResolver(), symbolTable),
      ).toBe("externalSkipped");
    });
  });

  // The second monolith re-measure (R5, 2026-12-01) found what the corrections above overshot.
  describe("what the second re-measure corrected", () => {
    // bd tea-rags-mcp-8s85u — `current_user.clients.without_deleted.exists?(id: …)`: a relation's
    // member its model's class does not declare is the query interface's, not a seed class's namesake.
    it("a relation's undeclared member leaves the project; a scope the model declares keeps the chain", () => {
      const symbolTable = table([
        sym("User", "app/models/user.rb"),
        sym("Client", "app/models/client.rb"),
        sym("User#clients", "app/models/user.rb"),
        sym("Client.without_deleted", "app/models/client.rb"),
        sym("Seed::Admin#exists?", "db/seeds/admin.rb"),
      ]);
      const context: CallContext = {
        callerFile: "app/controllers/tax_preparation/web/spa/documents_controller.rb",
        callerScope: [],
        imports: [],
        symbolTable,
        localBindings: { current_user: [{ line: 1, type: "User" }] },
        structuredReturnTypes: {
          "User#clients": { form: "container", element: instance("Client") },
          "Client.without_deleted": { form: "container", element: instance("Client") },
        },
      };
      expect(fanTargets(call("current_user.clients.without_deleted", "exists?"), context)).toEqual([]);
      expect(fanTargets(call("current_user.clients", "without_deleted"), context)).toEqual(["Client.without_deleted"]);
    });

    // bd tea-rags-mcp-qgmm6 — `signature_request = document.signature_request; signature_request
    // .declined_for?(signer)`: no framework member, so the fan stays (j9xpf), and it is the right edge.
    it("a local assigned from an association keeps its name match for a member no framework answers", () => {
      const symbolTable = table([
        sym("Document", "app/models/document.rb"),
        sym("Document#signature_request", "app/models/document.rb"),
        sym(
          "TaxPreparation::Document::SignatureRequest#declined_for?",
          "app/models/tax_preparation/document/signature_request.rb",
        ),
      ]);
      const context: CallContext = {
        callerFile: "app/helpers/tax_preparation/signers_helper.rb",
        callerScope: [],
        imports: [],
        symbolTable,
        localBindings: { document: [{ line: 1, type: "Document" }] },
        localCallBindings: { signature_request: "signature_request" },
        callResultBindings: { signature_request: [{ line: 1, callee: "document.signature_request" }] },
        structuredReturnTypes: { "Document#signature_request": instance("TaxPreparation::Document::SignatureRequest") },
      };
      expect(fanTargets(call("signature_request", "declined_for?"), context)).toEqual([
        "TaxPreparation::Document::SignatureRequest#declined_for?",
      ]);
    });

    // bd tea-rags-mcp-94b5a, the remaining shape — `bills = payment.bills; bills.present?`: the
    // relation's own member is the framework's, whatever namesakes spell `present?`.
    // bd tea-rags-mcp-s4oiz — "a relation's member the model does not declare" was read as leaving,
    // and that lost every scope declared on a concern or a parent: `recurring_invoices.overdue
    // .with_unprocessed_bills`, `contacts.without_deleted`. Only the query interface's own
    // members are evidence now.
    it("a scope the model gains from a concern keeps its name match on a relation", () => {
      const symbolTable = table([
        sym("Client", "app/models/client.rb"),
        sym("RecurringInvoice", "app/models/getting_paid/recurring_invoice.rb"),
        sym("SoftDeletable", "app/models/concerns/soft_deletable.rb"),
        sym("SoftDeletable.without_deleted", "app/models/concerns/soft_deletable.rb"),
        sym("Client#recurring_invoices", "app/models/client.rb"),
        sym("Seed::Admin#exists?", "db/seeds/admin.rb"),
      ]);
      const context: CallContext = {
        callerFile: "app/models/client.rb",
        callerScope: ["Client"],
        imports: [],
        symbolTable,
        structuredReturnTypes: {
          "Client#recurring_invoices": { form: "container", element: instance("RecurringInvoice") },
        },
        // The model includes the concern that declares the scope.
        classAncestors: { RecurringInvoice: ["SoftDeletable"] },
      };
      expect(fanTargets(call("recurring_invoices.without_deleted", "exists?"), context)).toEqual([]);
      expect(fanTargets(call("recurring_invoices", "without_deleted"), context)).toEqual([
        "SoftDeletable.without_deleted",
      ]);
    });

    // bd tea-rags-mcp-qbc8x — an enum reader, a scope, an attribute: none is the query
    // interface's, so none of them is evidence that a relation-typed receiver left.
    it("only the relation's own members are evidence: exists? is, an enum reader or a scope is not", () => {
      expect(relationAnswersMember("exists?", {} as CallContext)).toBe(true);
      expect(relationAnswersMember("pluck", {} as CallContext)).toBe(true);
      expect(relationAnswersMember("client_access_right", {} as CallContext)).toBe(false);
      expect(relationAnswersMember("with_unprocessed_bills", {} as CallContext)).toBe(false);
    });

    // bd tea-rags-mcp-e399r — `tasks.pending` on a has_many relation fanned to fifteen `pending`s,
    // fourteen on unrelated classes. Rails delegates a relation's members to the model's CLASS:
    // only the model's own class methods and its ancestors' are candidates.
    it("through a relation only the model's class methods — and its ancestors' — are candidates", () => {
      const symbolTable = table([
        sym("StageClient", "app/models/workflow/pipeline/stage_client.rb"),
        sym("StageClient#tasks", "app/models/workflow/pipeline/stage_client.rb"),
        sym("Workflow::Task", "app/models/workflow/task.rb"),
        sym("Workflow::Task.pending", "app/models/workflow/task.rb"),
        sym("Client.pending", "app/models/client.rb"),
        sym("Counters#pending", "app/contracts/tasks/get_stats.rb"),
        sym("Legacy#replace", "app/models/crm/firm/contact_duplicates_storage/legacy.rb"),
        sym("SoftDeletable", "lib/concerns/soft_deletable.rb"),
        sym("SoftDeletable.without_deleted", "lib/concerns/soft_deletable.rb"),
        sym("Contact", "app/models/contact.rb"),
      ]);
      const context: CallContext = {
        callerFile: "app/models/workflow/pipeline/stage_client.rb",
        callerScope: ["StageClient"],
        imports: [],
        symbolTable,
        structuredReturnTypes: {
          "StageClient#tasks": { form: "container", element: instance("Workflow::Task") },
          "StageClient#contacts": { form: "container", element: instance("Contact") },
        },
        // Both are Active Record models: a relation delegates to them.
        classAncestors: { "Workflow::Task": ["ApplicationRecord"], Contact: ["SoftDeletable", "ApplicationRecord"] },
      };
      // The exact chain's relation pass answers first; the fan is its fallback, scoped alike.
      const targets = (receiver: string, member: string): (string | null)[] => {
        const exact = new RubyCallResolver().resolve(call(receiver, member), context);
        return exact === null ? fanTargets(call(receiver, member), context) : [exact.targetSymbolId];
      };
      expect(targets("tasks", "pending")).toEqual(["Workflow::Task.pending"]);
      // A scope the model includes from a concern is the model's; one on an unrelated class is not.
      expect(targets("contacts", "without_deleted")).toEqual(["SoftDeletable.without_deleted"]);
      // A member no class method of the model answers reaches nothing — CollectionProxy#replace is the framework's.
      expect(targets("tasks", "replace")).toEqual([]);
      // A collection check on a relation is the framework's, not a namesake's.
      expect(targets("contacts", "present?")).toEqual([]);
      // The association's constructors are the collection proxy's own.
      expect(targets("tasks", "build")).toEqual([]);
    });

    // A `has_many … through:` is typed by the association's NAME (`followers` → a `Follower`
    // that does not exist), not by the class it ranges over: scoping by that model leaves
    // nothing, and every class method of the name stands — `Account.local` among them, the
    // formatters' instance `local`s not.
    it("when the model scoping leaves nothing, the class methods of the name all stand", () => {
      const symbolTable = table([
        sym("Account", "app/models/account.rb"),
        sym("Account#followers", "app/models/account.rb"),
        sym("Account.local", "app/models/account.rb"),
        sym("Status.local", "app/models/status.rb"),
        sym("HtmlAwareFormatter#local", "app/lib/html_aware_formatter.rb"),
      ]);
      const context: CallContext = {
        callerFile: "app/models/concerns/account/interactions.rb",
        callerScope: [],
        imports: [],
        symbolTable,
        localBindings: { account: [{ line: 1, type: "Account" }] },
        // The walker's fact for the association, keyed by the name it gave it.
        structuredReturnTypes: {
          "Account#followers": { form: "container", element: instance("Follower") },
        },
      };
      expect(fanTargets(call("account.followers", "local"), context)).toEqual(["Account.local", "Status.local"]);
    });

    // bd tea-rags-mcp-j9thb on the monolith — the root is typed by the BARE name that the
    // namespace resolves to the subclass, while a top-level class of the same name exists.
    it("a bare root name resolves lexically first: the namespaced attachment is found", () => {
      const symbolTable = table([
        sym("Document", "app/models/document.rb"),
        sym("TaxPreparation::Document", "app/models/tax_preparation/document.rb"),
        sym("TaxPreparation::Document#original_file", "app/models/tax_preparation/document.rb"),
        sym("Args#blob_id", "app/lib/args.rb"),
      ]);
      const context: CallContext = {
        callerFile: "app/services/tax_preparation/documents/duplicate.rb",
        callerScope: ["TaxPreparation", "Documents", "Duplicate"],
        imports: [],
        symbolTable,
        localBindings: { document: [{ line: 1, type: "Document" }] },
        structuredReturnTypes: { "TaxPreparation::Document#original_file": ATTACHMENT },
      };
      expect(fanTargets(call("document.original_file", "blob_id"), context)).toEqual([]);
    });

    it("a relation-typed local's framework member fans to no namesake and is external", () => {
      const symbolTable = table([
        sym("Payment", "app/models/payment.rb"),
        sym("Bill", "app/models/bill.rb"),
        sym("Payment#bills", "app/models/payment.rb"),
        sym("DuplicatesMap#present?", "app/lib/duplicates_map.rb"),
      ]);
      const context: CallContext = {
        callerFile: "app/services/getting_paid/payments/unlink.rb",
        callerScope: [],
        imports: [],
        symbolTable,
        localBindings: { payment: [{ line: 1, type: "Payment" }] },
        localCallBindings: { bills: "bills" },
        callResultBindings: { bills: [{ line: 1, callee: "payment.bills" }] },
        structuredReturnTypes: { "Payment#bills": { form: "container", element: instance("Bill") } },
      };
      expect(fanTargets(call("bills", "present?"), context)).toEqual([]);
      expect(classifyResolveMiss(call("bills", "present?"), context, new RubyCallResolver(), symbolTable)).toBe(
        "externalSkipped",
      );
    });
  });

  // The fourth re-measure (R8, 2026-12-01, 7c4190767) — the class-methods-only reading of a
  // relation-typed receiver removed 1 230 sites of one shape: the walker types `X.from(arg)` as
  // a relation by the query vocabulary, while the project declares its own `from` returning an
  // instance, and every reader of the model was dropped with the unrelated namesakes.
  describe("what the fourth re-measure corrected", () => {
    /** The exact chain's relation pass answers first; the fan is its fallback, scoped alike. */
    const targets = (receiver: string, member: string, context: CallContext): (string | null)[] => {
      const exact = new RubyCallResolver().resolve(call(receiver, member), context);
      return exact === null ? fanTargets(call(receiver, member), context) : [exact.targetSymbolId];
    };

    // bd tea-rags-mcp-oahaw — `GettingPaid::Firm.from(current_firm).payment_setting` lost its only
    // reachable edge; `.bills` got a scope of `QuickbooksEntity` instead of the reader.
    it("a reader the model declares is the callee through a relation-typed receiver", () => {
      const symbolTable = table([
        sym("GettingPaid::Firm", "app/models/getting_paid/firm.rb"),
        sym("GettingPaid::Firm#payment_setting", "app/models/getting_paid/firm.rb"),
        sym("GettingPaid::Firm#bills", "app/models/getting_paid/firm.rb"),
        sym("Crm::Firm#payment_setting", "app/models/crm/firm.rb"),
        sym("GettingPaid::QuickbooksEntity.bills", "app/models/getting_paid/quickbooks_entity.rb"),
        sym("GettingPaid::QuickbooksEntity#bills", "app/models/getting_paid/quickbooks_entity.rb"),
      ]);
      const context: CallContext = {
        callerFile: "app/controllers/getting_paid/api/v1/current_firms/payment_settings_controller.rb",
        callerScope: ["GettingPaid", "Api", "V1", "CurrentFirms", "PaymentSettingsController"],
        imports: [],
        symbolTable,
        // The walker's typing of `X.from(arg)`: the query vocabulary's relation.
        structuredReturnTypes: {
          "GettingPaid::Firm.from": { form: "container", element: instance("GettingPaid::Firm") },
        },
        classAncestors: { "GettingPaid::Firm": ["Firm"], Firm: ["ApplicationRecord"] },
      };
      expect(targets("GettingPaid::Firm.from(current_firm)", "payment_setting", context)).toEqual([
        "GettingPaid::Firm#payment_setting",
      ]);
      expect(targets("GettingPaid::Firm.from(current_firm)", "bills", context)).toEqual(["GettingPaid::Firm#bills"]);
    });

    // bd tea-rags-mcp-oahaw, the second half — the association spells the model bare (`Task`),
    // the ancestry record and its definitions say `Workflow::Task`: the bare name is read
    // lexically first, and the eight other `pending`s of other models are not the model's.
    it("a model the association spells bare is read by the project's spelling of it", () => {
      const symbolTable = table([
        sym("Workflow::Pipeline::StageClient", "app/models/workflow/pipeline/stage_client.rb"),
        sym("Workflow::Task", "app/models/workflow/task.rb"),
        sym("Workflow::Task.pending", "app/models/workflow/task.rb"),
        sym("Invoice.pending", "app/models/getting_paid/invoice.rb"),
        sym("Document.pending", "app/models/tax_preparation/document.rb"),
      ]);
      const context: CallContext = {
        callerFile: "app/models/workflow/pipeline/stage_client.rb",
        callerScope: ["Workflow", "Pipeline", "StageClient"],
        imports: [],
        symbolTable,
        structuredReturnTypes: {
          "Workflow::Pipeline::StageClient#tasks": { form: "container", element: instance("Task") },
        },
        classAncestors: { "Workflow::Task": ["ApplicationRecord"] },
      };
      expect(targets("tasks", "pending", context)).toEqual(["Workflow::Task.pending"]);
    });

    // A container that is no relation — a column of strings — delegates nothing of the
    // element's: `blank?` on it is not the `String` reopen's.
    it("a container of strings is no relation: blank? reaches no reopen of String", () => {
      const symbolTable = table([
        sym("CustomFilter", "app/models/custom_filter.rb"),
        sym("String", "config/initializers/fast_blank.rb"),
        sym("String#blank?", "config/initializers/fast_blank.rb"),
      ]);
      const context: CallContext = {
        callerFile: "app/models/custom_filter.rb",
        callerScope: ["CustomFilter"],
        imports: [],
        symbolTable,
        localBindings: {
          context: [{ line: 1, type: "Array", typeRef: { form: "container", element: instance("String") } }],
        },
      };
      expect(fanTargets(call("context", "blank?"), context)).toEqual([]);
    });

    // The fifth re-measure (R9) — `tasks.pending` still had nine class methods: the ancestry
    // record does not say the model is Active Record's, and the caller's nesting names no
    // `Task`. The bare spelling still cannot be another model's scope: it matches by last
    // segment, and a container of a project class delegates for a member no framework answers.
    it("a bare model the nesting does not name matches its definitions by last segment", () => {
      const symbolTable = table([
        sym("StageClient", "app/models/workflow/pipeline/stage_client.rb"),
        sym("Workflow::Task", "app/models/workflow/task.rb"),
        sym("Workflow::Task.pending", "app/models/workflow/task.rb"),
        sym("Invoice.pending", "app/models/getting_paid/invoice.rb"),
        sym("Document.pending", "app/models/tax_preparation/document.rb"),
      ]);
      const context: CallContext = {
        callerFile: "app/models/workflow/pipeline/stage_client.rb",
        callerScope: ["StageClient"],
        imports: [],
        symbolTable,
        structuredReturnTypes: { "StageClient#tasks": { form: "container", element: instance("Task") } },
      };
      expect(fanTargets(call("tasks", "pending"), context)).toEqual(["Workflow::Task.pending"]);
    });

    // bd tea-rags-mcp-bafe8 — `event.payload.event_name`: `event_name` is declared on
    // `Payload` and answers a String. The last link's own declaration is the callee; what it
    // answers says nothing about whether IT is reachable — only a hop BEFORE it can take the
    // chain out of the project (`document.original_file.blob` above still leaves).
    it("the called member, declared on a project type, is reachable whatever it answers", () => {
      const payload = "Tech::EventDispatcher::OutboxEvent::Payload";
      const symbolTable = table([
        sym("Tech::EventDispatcher::OutboxEvent", "app/models/tech/event_dispatcher/outbox_event.rb"),
        sym("Tech::EventDispatcher::OutboxEvent#payload", "app/models/tech/event_dispatcher/outbox_event.rb"),
        sym(`${payload}`, "app/models/tech/event_dispatcher/outbox_event/payload.rb"),
        sym(`${payload}#event_name`, "app/models/tech/event_dispatcher/outbox_event/payload.rb"),
        sym(
          "TaxPreparation::Activity::EventSender#event_name",
          "app/services/tax_preparation/activity/event_sender.rb",
        ),
      ]);
      const context: CallContext = {
        callerFile: "app/lib/tech/event_dispatcher/stream.rb",
        callerScope: ["Tech", "EventDispatcher", "Stream"],
        imports: [],
        symbolTable,
        // The parameter is typed by its callers, by the bare name.
        localBindings: { event: [{ line: 1, type: "OutboxEvent", typeRef: instance("OutboxEvent") }] },
        structuredReturnTypes: {
          // The fact spells the nested class bare, as the annotation does.
          "Tech::EventDispatcher::OutboxEvent#payload": instance("Payload"),
          [`${payload}#event_name`]: instance("String"),
        },
      };
      // Here the exact chain types the whole way and answers the reader itself.
      const targets = (receiver: string, member: string): (string | null)[] => {
        const exact = new RubyCallResolver().resolve(call(receiver, member), context);
        return exact === null ? fanTargets(call(receiver, member), context) : [exact.targetSymbolId];
      };
      // The exact chain cannot read the bare root; the name match stands, the reader among its namesakes.
      expect(targets("event.payload", "event_name")).toEqual([
        `${payload}#event_name`,
        "TaxPreparation::Activity::EventSender#event_name",
      ]);
      // The rule itself, as the fan's gate reads it: the chain does not leave the project.
      expect(typedChainLeavesProject("event.payload.event_name", context, 3)).toBe(false);
      // A hop BEFORE the last one still takes the chain out.
      expect(typedChainLeavesProject("event.payload.event_name.to_s", context, 3)).toBe(true);
    });

    // bd tea-rags-mcp-ag8ww — `payment.bills.by_recurring_invoices.exists?` reached four seed
    // classes: the association's class is spelled bare, the arm was dropped as "not in the
    // project" before the nesting could name it, and the chain read as untyped.
    it("a bare association class resolves lexically before the arm is dropped: exists? fans to no seed", () => {
      const symbolTable = table([
        sym("GettingPaid::Payment", "app/models/getting_paid/payment.rb"),
        sym("GettingPaid::Payment#bills", "app/models/getting_paid/payment.rb"),
        sym("GettingPaid::Bill", "app/models/getting_paid/bill.rb"),
        sym("GettingPaid::Bill.by_recurring_invoices", "app/models/getting_paid/bill.rb"),
        sym("Seed::Admin.exists?", "db/seeds/admin.rb"),
        sym("Seed::DemoFirm.exists?", "db/seeds/demo_firm.rb"),
      ]);
      const context: CallContext = {
        callerFile: "app/services/getting_paid/payments/stripe_payment_create.rb",
        callerScope: ["GettingPaid", "Payments", "StripePaymentCreate"],
        imports: [],
        symbolTable,
        localBindings: { payment: [{ line: 1, type: "Payment", typeRef: instance("Payment") }] },
        // The walker spells the association's class bare.
        structuredReturnTypes: {
          "GettingPaid::Payment#bills": { form: "container", element: instance("Bill") },
          "GettingPaid::Bill.by_recurring_invoices": { form: "container", element: instance("Bill") },
        },
      };
      expect(fanTargets(call("payment.bills.by_recurring_invoices", "exists?"), context)).toEqual([]);
      // The scope itself keeps its name match.
      expect(fanTargets(call("payment.bills", "by_recurring_invoices"), context)).toEqual([
        "GettingPaid::Bill.by_recurring_invoices",
      ]);
      // Outside the namespace the bare name names nothing the project declares: the limitation stands.
      const elsewhere: CallContext = { ...context, callerScope: [] };
      expect(fanTargets(call("payment.bills.by_recurring_invoices", "exists?"), elsewhere)).toEqual([
        "Seed::Admin.exists?",
        "Seed::DemoFirm.exists?",
      ]);
    });
  });

  // The trace of the monolith sites (scripts/codegraph-site-trace.ts, 2026-12-01) showed what the
  // rows could not: the walker records a COMPACT declaration (`class TaxPreparation::Documents
  // ::Duplicate`) as ONE scope segment, so a nesting walk that takes a segment for a level tried
  // `TaxPreparation::Documents::Duplicate::Document` alone, and a bare `Document` fell back to its
  // top-level namesake.
  describe("what the trace corrected", () => {
    const attachmentTable = (): InMemoryGlobalSymbolTable =>
      table([
        sym("Document", "app/models/document.rb"),
        sym("TaxPreparation::Document", "app/models/tax_preparation/document.rb"),
        sym("TaxPreparation::Document#original_file", "app/models/tax_preparation/document.rb"),
        sym("Args#blob_id", "app/lib/args.rb"),
      ]);
    const duplicate = (symbolTable: InMemoryGlobalSymbolTable): CallContext => ({
      callerFile: "app/services/tax_preparation/documents/duplicate.rb",
      // The walker's spelling of `class TaxPreparation::Documents::Duplicate`.
      callerScope: ["TaxPreparation::Documents::Duplicate"],
      imports: [],
      symbolTable,
      localBindings: { document: [{ line: 1, type: "Document", typeRef: instance("Document") }] },
      structuredReturnTypes: { "TaxPreparation::Document#original_file": ATTACHMENT },
    });

    // bd tea-rags-mcp-j9thb — `document.original_file.blob_id` reached three namesakes in R7–R11.
    it("a compact declaration's scope is split into its names before the nesting walk", () => {
      const symbolTable = attachmentTable();
      const context = duplicate(symbolTable);
      expect(fanTargets(call("document.original_file", "blob_id"), context)).toEqual([]);
      expect(
        classifyResolveMiss(call("document.original_file", "blob_id"), context, new RubyCallResolver(), symbolTable),
      ).toBe("externalSkipped");
    });

    // Of two classes a bare spelling may denote inside one namespace, the nesting's first hit is
    // the service namesake; the one that DECLARES the member is the model.
    // bd tea-rags-mcp-furdj — `signature_request = @document.signature_request; signature_request
    // .placeholders`: the bound-call fact is the FLAT map's bare `SignatureRequest`, annotated on
    // the one definition of the member — `TaxPreparation::Document#signature_request` — and
    // names nothing at the top level, so the local stayed untyped and nineteen namesakes stood.
    it("a flat return fact's bare class is read from the class that defines the member", () => {
      const signatureRequest = "TaxPreparation::Document::SignatureRequest";
      const symbolTable = table([
        sym("TaxPreparation::Document", "app/models/tax_preparation/document.rb"),
        sym("TaxPreparation::Document#signature_request", "app/models/tax_preparation/document.rb"),
        sym(signatureRequest, "app/models/tax_preparation/document/signature_request.rb"),
        sym(`${signatureRequest}#placeholders`, "app/models/tax_preparation/document/signature_request.rb"),
        sym("Client#placeholders", "app/models/client.rb"),
        sym(
          "TaxPreparation::Document::SignatureTemplate#placeholders",
          "app/models/tax_preparation/document/signature_template.rb",
        ),
      ]);
      const context: CallContext = {
        callerFile: "app/services/tax_preparation/documents/prepare_for_signature.rb",
        callerScope: ["TaxPreparation::Documents::PrepareForSignature"],
        imports: [],
        symbolTable,
        // The walker keeps the bare spelling of the assignment's call, and the flat fact.
        localCallBindings: { signature_request: "signature_request" },
        callResultBindings: { signature_request: [{ line: 1, callee: "signature_request" }] },
        functionReturnTypes: { signature_request: "SignatureRequest" },
      };
      const exact = new RubyCallResolver().resolve(call("signature_request", "placeholders"), context);
      expect(exact?.targetSymbolId).toBe(`${signatureRequest}#placeholders`);
    });

    // bd tea-rags-mcp-furdj, the monolith's shape: `signature_request` is defined in several
    // classes, so the flat fact's owner is not unique — but its bare class name is. Of nineteen
    // `placeholders`, only the one on a class NAMED `SignatureRequest` can be the member.
    it("a receiver typed by a bare class name keeps the namesakes on classes of that name", () => {
      const signatureRequest = "TaxPreparation::Document::SignatureRequest";
      const symbolTable = table([
        sym("TaxPreparation::Document#signature_request", "app/models/tax_preparation/document.rb"),
        sym("TaxPreparation::DocumentChecklist#signature_request", "app/models/tax_preparation/document_checklist.rb"),
        sym(signatureRequest, "app/models/tax_preparation/document/signature_request.rb"),
        sym(`${signatureRequest}#placeholders`, "app/models/tax_preparation/document/signature_request.rb"),
        sym("Client#placeholders", "app/models/client.rb"),
        sym(
          "TaxPreparation::Document::SignatureTemplate#placeholders",
          "app/models/tax_preparation/document/signature_template.rb",
        ),
        sym(
          "Api::V1::SignatureRequestSerializer#placeholders",
          "app/serializers/api/v1/signature_request_serializer.rb",
        ),
      ]);
      const context: CallContext = {
        callerFile: "app/services/tax_preparation/documents/prepare_for_signature.rb",
        callerScope: ["TaxPreparation::Documents::PrepareForSignature"],
        imports: [],
        symbolTable,
        localCallBindings: { signature_request: "signature_request" },
        callResultBindings: { signature_request: [{ line: 1, callee: "signature_request" }] },
        functionReturnTypes: { signature_request: "SignatureRequest" },
      };
      expect(new RubyCallResolver().resolve(call("signature_request", "placeholders"), context)).toBeNull();
      expect(fanTargets(call("signature_request", "placeholders"), context)).toEqual([
        `${signatureRequest}#placeholders`,
      ]);
    });

    // bd tea-rags-mcp-01my6 — `result.failure?` in a notification delivery: the bound-call fact's
    // bare `Result` narrowed four targets to the one class NAMED `Result` in the project,
    // `Tech::Clammit::Api::Transport::Result`, at confidence 1, and dropped the right one —
    // `failure?` inherited from `Api::Contracts::Results::Base`. A class under a namespace the
    // caller never names is no namesake of the caller's: the narrowing stands down.
    it("a bare name narrows only to namesakes the caller's own namespace reaches", () => {
      const clammit = "Tech::Clammit::Api::Transport::Result";
      const base = "Api::Contracts::Results::Base";
      const eventable = "Crm::ActivityFeed::Eventable";
      const symbolTable = table([
        sym(clammit, "app/lib/tech/clammit/api/transport/result.rb"),
        sym(`${clammit}#failure?`, "app/lib/tech/clammit/api/transport/result.rb"),
        sym(base, "app/lib/api/contracts/results/base.rb"),
        sym(`${base}#failure?`, "app/lib/api/contracts/results/base.rb"),
        sym(`${eventable}#failure?`, "app/lib/crm/activity_feed/eventable.rb"),
      ]);
      const context: CallContext = {
        callerFile: "app/lib/communication/notifications/inbox/firm_owner_delivery.rb",
        callerScope: ["Communication::Notifications::Inbox::FirmOwnerDelivery"],
        imports: [],
        symbolTable,
        localCallBindings: { result: "send_inbox" },
        callResultBindings: { result: [{ line: 1, callee: "send_inbox" }] },
        functionReturnTypes: { send_inbox: "Result" },
      };
      expect(new RubyCallResolver().resolve(call("result", "failure?"), context)).toBeNull();
      expect(fanTargets(call("result", "failure?"), context).sort()).toEqual(
        [`${clammit}#failure?`, `${eventable}#failure?`, `${base}#failure?`].sort(),
      );
    });

    // bd tea-rags-mcp-51j76 — `invoices_of(firm).outstanding`: the self-call's YARD says
    // `ActiveRecord::Relation`, a relation without its model. Read as a typed receiver it
    // dropped every edge; its scopes are the class methods of the name.
    it("a relation named without its model keeps the scopes of the name and owns its query members", () => {
      const symbolTable = table([
        sym("Billing::Invoice", "app/models/billing/invoice.rb"),
        sym("Billing::Invoice.outstanding", "app/models/billing/invoice.rb"),
        sym("GettingPaid::Bill.outstanding", "app/models/getting_paid/bill.rb"),
        sym("Outstanding#outstanding", "app/lib/outstanding.rb"),
        sym("Seed::Admin.exists?", "db/seeds/admin.rb"),
      ]);
      const context: CallContext = {
        callerFile: "app/queries/billing/invoices/firm_payment_state_query.rb",
        callerScope: ["Billing::Invoices::FirmPaymentStateQuery"],
        imports: [],
        symbolTable,
        structuredReturnTypes: {
          "Billing::Invoices::FirmPaymentStateQuery#invoices_of": instance("ActiveRecord::Relation"),
        },
      };
      expect(fanTargets(call("invoices_of(firm)", "outstanding"), context)).toEqual([
        "Billing::Invoice.outstanding",
        "GettingPaid::Bill.outstanding",
      ]);
      expect(fanTargets(call("invoices_of(firm)", "exists?"), context)).toEqual([]);
      // A scope off that relation keeps it a relation: `exists?` on the scope is the framework's.
      expect(fanTargets(call("invoices_of(firm).outstanding", "exists?"), context)).toEqual([]);
      expect(
        classifyResolveMiss(
          call("invoices_of(firm).outstanding", "exists?"),
          context,
          new RubyCallResolver(),
          symbolTable,
        ),
      ).toBe("externalSkipped");
    });

    // bd tea-rags-mcp-qbc8x — `current(id).client_access_right`: a self-call WITH an argument
    // typed nothing, the enum reader went through the name match, and four namesakes came
    // along. The fact does not depend on the argument: the reader resolves exactly.
    it("a self-call with arguments types the receiver as the nullary call does: the reader is exact", () => {
      const symbolTable = table([
        sym("TaxPreparation::Directories::SafeUpdate", "app/services/tax_preparation/directories/safe_update.rb"),
        sym("TaxPreparation::DocDir", "app/models/tax_preparation/doc_dir.rb"),
        sym("TaxPreparation::DocDir#client_access_right", "app/models/tax_preparation/doc_dir.rb"),
        sym("TaxPreparation::Document#client_access_right", "app/models/tax_preparation/document.rb"),
        sym(
          "TaxPreparation::Base::DocumentSerializer#client_access_right",
          "app/serializers/tax_preparation/base/document_serializer.rb",
        ),
      ]);
      const context: CallContext = {
        callerFile: "app/services/tax_preparation/directories/safe_update.rb",
        callerScope: ["TaxPreparation::Directories", "SafeUpdate"],
        imports: [],
        symbolTable,
        structuredReturnTypes: {
          "TaxPreparation::Directories::SafeUpdate#current": instance("TaxPreparation::DocDir"),
        },
      };
      const exact = new RubyCallResolver().resolve(call("current(id)", "client_access_right"), context);
      expect(exact?.targetSymbolId).toBe("TaxPreparation::DocDir#client_access_right");
    });

    // bd tea-rags-mcp-uf3bo — `@actor.user.ga_client_id` reached `SessionsForm#ga_client_id`.
    // `Actor` is a concern whose includers declare `user`; `User#ga_client_id` is a column
    // the SCHEMA declares and the project never does — ActiveRecord's reader, through which
    // no project method is reachable.
    it("a module's includers declare the member it documents, and a schema column reader reaches nothing", () => {
      const symbolTable = table([
        { ...sym("Actor", "lib/concerns/actor.rb"), symbolKind: "module" as const },
        sym("Client", "app/models/client.rb"),
        sym("User", "app/models/user.rb"),
        sym("Tech::Users::SessionsForm#ga_client_id", "app/forms/tech/users/sessions_form.rb"),
      ]);
      // The schema's column accessors sit beside the run's definitions.
      symbolTable.setSchemaColumns([
        {
          symbolId: "User#ga_client_id",
          fqName: "User#ga_client_id",
          shortName: "ga_client_id",
          relPath: "app/models/user.rb",
          scope: ["User"],
          isSchemaColumn: true,
        },
      ]);
      const context: CallContext = {
        callerFile: "app/services/workflow/pipelines/automations/create_task/run.rb",
        callerScope: ["Workflow::Pipelines::Automations::CreateTask::Run"],
        imports: [],
        symbolTable,
        // The walker reads `@actor` as the concern.
        classFieldTypes: { "Workflow::Pipelines::Automations::CreateTask::Run": { "@actor": "Actor" } },
        includedBy: { Actor: ["Client"] },
        structuredReturnTypes: { "Client#user": instance("User") },
      };
      expect(fanTargets(call("@actor.user", "ga_client_id"), context)).toEqual([]);
      expect(
        classifyResolveMiss(call("@actor.user", "ga_client_id"), context, new RubyCallResolver(), symbolTable),
      ).toBe("externalSkipped");
      // The rule itself: the includers' agreement carries the chain to User, and the column
      // reader takes it out of the project.
      expect(typedChainLeavesProject("@actor.user.ga_client_id", context, 3)).toBe(true);
      // A model that overrides the column keeps the member its own: the chain stays.
      symbolTable.upsertFile("app/models/user.rb", [
        sym("User", "app/models/user.rb"),
        sym("User#ga_client_id", "app/models/user.rb"),
      ]);
      context.structuredReturnTypes = { ...context.structuredReturnTypes, "User#ga_client_id": instance("String") };
      expect(typedChainLeavesProject("@actor.user.ga_client_id", context, 3)).toBe(false);
    });

    // bd tea-rags-mcp-k6shc — the residual closure narrows only a receiver this port declines:
    // a typed receiver's member is never another class's.
    it("receiverTyped: the chain fold's answer for the whole receiver, nothing else", () => {
      const symbolTable = table([
        sym("User", "app/models/user.rb"),
        sym("User#account", "app/models/user.rb"),
        sym("Account", "app/models/account.rb"),
      ]);
      const context: CallContext = {
        callerFile: "app/services/report_service.rb",
        callerScope: ["ReportService"],
        imports: [],
        symbolTable,
        localBindings: { user: [{ line: 1, type: "User" }] },
        structuredReturnTypes: { "User#account": instance("Account") },
      };
      const resolver = new RubyCallResolver();
      expect(resolver.receiverTyped(call("user", "something"), context)).toBe(true);
      expect(resolver.receiverTyped(call("user.account", "something"), context)).toBe(true);
      expect(resolver.receiverTyped(call("user.account.unknown", "something"), context)).toBe(false);
      expect(resolver.receiverTyped(call("nobody", "something"), context)).toBe(false);
      expect(
        resolver.receiverTyped({ callText: "something", receiver: null, member: "something", startLine: 3 }, context),
      ).toBe(false);
    });

    it("every name the project gives a bare class is asked: the one that declares the member answers", () => {
      const symbolTable = attachmentTable();
      symbolTable.upsertFile("app/services/tax_preparation/documents/document.rb", [
        sym("TaxPreparation::Documents::Document", "app/services/tax_preparation/documents/document.rb"),
        sym("TaxPreparation::Documents::Document#pages", "app/services/tax_preparation/documents/document.rb"),
      ]);
      const context = duplicate(symbolTable);
      expect(fanTargets(call("document.original_file", "blob_id"), context)).toEqual([]);
    });
  });
});
