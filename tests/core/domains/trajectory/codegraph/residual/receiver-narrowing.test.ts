import { describe, expect, it } from "vitest";

import type {
  CallRef,
  GlobalSymbolTable,
  HierarchyQuery,
  HierarchyView,
  InheritanceEdge,
  InheritanceKind,
  SymbolDefinition,
  SymbolLookupOptions,
} from "../../../../../../src/core/contracts/types/codegraph.js";
import {
  DEFAULT_RESIDUAL_MENU_LIMIT,
  residualMenuHash,
  ResidualSiteCollector,
  type ResidualVerdictView,
} from "../../../../../../src/core/domains/trajectory/codegraph/residual/residual-site-builder.js";

function def(symbolId: string, relPath: string, isSchemaColumn = false): SymbolDefinition {
  const shortName = symbolId.split(/[#.]/).pop() ?? symbolId;
  const d: SymbolDefinition = { symbolId, fqName: symbolId, shortName, relPath, scope: [] };
  if (isSchemaColumn) d.isSchemaColumn = true;
  return d;
}

function tableOf(defs: SymbolDefinition[]): Pick<GlobalSymbolTable, "lookupByShortName"> {
  return {
    lookupByShortName: (name: string, options?: SymbolLookupOptions) =>
      defs.filter((d) => d.shortName === name && (options?.includeSchemaColumns === true || d.isSchemaColumn !== true)),
  };
}

/** `[descendant, ancestor, kind]` rows; getDescendants answers transitively with depth. */
function hierarchyOf(rows: [string, string, InheritanceKind][]): HierarchyView {
  const getDescendants = (fqName: string, opts?: HierarchyQuery): InheritanceEdge[] => {
    const out: InheritanceEdge[] = [];
    const visit = (ancestor: string, depth: number): void => {
      for (const [source, anc, kind] of rows) {
        if (anc !== ancestor) continue;
        if (opts?.kinds !== undefined && !opts.kinds.includes(kind)) continue;
        out.push({ sourceFqName: source, ancestorFqName: fqName, ancestorSymbolId: null, kind, depth });
        if (opts?.transitive === true) visit(source, depth + 1);
      }
    };
    visit(fqName, 1);
    return out;
  };
  return { getAncestors: () => [], getDescendants };
}

const METHOD = { symbolId: "Billing#run", startLine: 10, endLine: 30 };
const DYNAMIC_MISS: ResidualVerdictView = {
  receiverKind: "dynamic",
  outcome: "unresolved",
  missBucket: "missWithInProjectDef",
};

function call(receiver: string, member: string, line: number): CallRef {
  return { callText: `${receiver}.${member}`, receiver, member, startLine: line, startColumn: 4 };
}

const BASE_DEFS = [
  def("Invoice#number", "app/models/invoice.rb"),
  def("Estimate#number", "app/models/estimate.rb"),
  def("Payment#firm_id", "app/models/payment.rb"),
  def("Invoice#firm_id", "db/schema.rb", true),
];

function collectorOf(defs: SymbolDefinition[], hierarchy?: HierarchyView): ResidualSiteCollector {
  return new ResidualSiteCollector("app/services/billing.rb", tableOf(defs), DEFAULT_RESIDUAL_MENU_LIMIT, "ruby", {
    hierarchy,
  });
}

describe("ResidualSiteCollector — receiver narrowing", () => {
  it("narrows `r.firm_id; r.number` to Invoice and settles the site as a static edge", () => {
    const collector = collectorOf(BASE_DEFS);

    collector.observe(METHOD, call("r", "firm_id", 12), DYNAMIC_MISS);
    collector.observe(METHOD, call("r", "number", 13), DYNAMIC_MISS);

    expect(collector.narrowed()).toEqual([
      {
        receiverKind: "dynamic",
        edge: {
          sourceSymbolId: "Billing#run",
          targetSymbolId: "Invoice#number",
          targetRelPath: "app/models/invoice.rb",
          callExpression: "r.number",
        },
      },
    ]);
    // The column read narrows to Invoice too, but its callee is the column accessor: excluded.
    expect(collector.rows()).toEqual([]);
    expect(collector.excluded().schemaColumn).toBe(1);
    expect(collector.narrowEmptyKinds()).toEqual([]);
  });

  // bd tea-rags-mcp-k6shc — a receiver the resolver types is never narrowed, and constrains
  // nothing: on commons-lang a `String` field's `length()` was narrowed to `StrBuilder`
  // because `StrBuilder` answered every member the field's group called.
  it("a typed receiver is not narrowed and joins no constraint set", () => {
    const typed = collectorOf(BASE_DEFS);
    typed.observe(METHOD, call("r", "firm_id", 12), DYNAMIC_MISS, undefined, undefined, undefined, () => true);
    typed.observe(METHOD, call("r", "number", 13), DYNAMIC_MISS, undefined, undefined, undefined, () => true);
    expect(typed.narrowed()).toEqual([]);
    expect(typed.rows().map((row) => `${row.receiverText}.${row.member}`)).toEqual(["r.firm_id", "r.number"]);

    // Only one of the two typed: the untyped one keeps its menu — the typed call said nothing.
    const half = collectorOf(BASE_DEFS);
    half.observe(METHOD, call("r", "firm_id", 12), DYNAMIC_MISS, undefined, undefined, undefined, () => true);
    half.observe(METHOD, call("r", "number", 13), DYNAMIC_MISS);
    expect(half.narrowed()).toEqual([]);
    expect(half.rows().map((row) => [`${row.receiverText}.${row.member}`, row.candidates])).toEqual([
      ["r.firm_id", ["Payment#firm_id"]],
      ["r.number", ["Estimate#number", "Invoice#number"]],
    ]);
  });

  // bd tea-rags-mcp-m99j1.3 — a receiver its method tests against a class is
  // polymorphic there: `case @resource when Account … when Status` settled
  // `@resource.account` on the one class answering a member of another arm.
  it("does not narrow a receiver its method type-tests against a class", () => {
    const collector = collectorOf(BASE_DEFS);
    collector.observe(METHOD, { ...call("r", "firm_id", 12), receiverTypeTested: true }, DYNAMIC_MISS);
    collector.observe(METHOD, { ...call("r", "number", 13), receiverTypeTested: true }, DYNAMIC_MISS);
    expect(collector.narrowed()).toEqual([]);
    expect(collector.rows().map((row) => [`${row.receiverText}.${row.member}`, row.candidates])).toEqual([
      ["r.firm_id", ["Payment#firm_id"]],
      ["r.number", ["Estimate#number", "Invoice#number"]],
    ]);
  });

  // bd tea-rags-mcp-k6shc — an instance never answers a singleton method: the closure settled
  // `domain_block.reject_media?` on the class method `DomainBlock.reject_media?`.
  it("a singleton method answers nothing on the instance side", () => {
    const collector = collectorOf([
      def("DomainBlock.reject_media?", "app/models/domain_block.rb"),
      def("DomainBlock#silence?", "app/models/domain_block.rb"),
      def("Account#silence?", "app/models/account.rb"),
    ]);
    collector.observe(METHOD, call("domain_block", "silence?", 12), DYNAMIC_MISS);
    collector.observe(METHOD, call("domain_block", "reject_media?", 14), DYNAMIC_MISS);
    // Before: the singleton `reject_media?` counted as DomainBlock's answer and narrowed
    // `silence?` to `DomainBlock#silence?`.
    expect(collector.narrowed()).toEqual([]);
    expect(collector.rows().map((row) => [row.member, row.candidates])).toEqual([
      ["silence?", ["DomainBlock#silence?", "Account#silence?"]],
      ["reject_media?", ["DomainBlock.reject_media?"]],
    ]);
  });

  // bd tea-rags-mcp-k6shc — a receiver that is not `self` narrowing to the class the call sits
  // in is that class's members answering by proximity: inside `Notification`,
  // `activity&.account_id` settled on `Notification#account_id`.
  it("does not narrow a foreign receiver onto the caller's own class", () => {
    const defs = [
      def("Notification#account_id", "app/models/notification.rb"),
      def("Notification#status", "app/models/notification.rb"),
      def("Status#status", "app/models/status.rb"),
      def("Mention#status", "app/models/mention.rb"),
    ];
    const inside = new ResidualSiteCollector(
      "app/models/notification.rb",
      tableOf(defs),
      DEFAULT_RESIDUAL_MENU_LIMIT,
      "ruby",
      { hierarchy: undefined },
    );
    inside.observe(
      { symbolId: "Notification#group", startLine: 10, endLine: 30 },
      call("activity", "status", 12),
      DYNAMIC_MISS,
    );
    inside.observe(
      { symbolId: "Notification#group", startLine: 10, endLine: 30 },
      call("activity", "account_id", 13),
      DYNAMIC_MISS,
    );
    expect(inside.narrowed()).toEqual([]);
    const rows = inside.rows();
    expect(rows.map((row) => row.member).sort()).toEqual(["account_id", "status"]);
    expect(rows.find((row) => row.member === "status")?.candidates).toContain("Notification#status");
    expect(rows.find((row) => row.member === "account_id")?.candidates).toContain("Notification#account_id");

    // The same receiver from outside Notification still narrows to it.
    const outside = collectorOf(defs);
    outside.observe(METHOD, call("activity", "status", 12), DYNAMIC_MISS);
    outside.observe(METHOD, call("activity", "account_id", 13), DYNAMIC_MISS);
    // `status` alone three classes answer; `account_id` names Notification, and narrows it.
    expect(outside.narrowed().map((n) => n.edge.targetSymbolId)).toEqual(["Notification#status"]);
  });

  it("settles an ambiguous site narrowed to one target as an edge carrying the aggregate it replaces", () => {
    const collector = collectorOf(BASE_DEFS);
    const fanout = { sourceSymbolId: "Billing#run", callExpression: "r.number", member: "number", candidateCount: 17 };

    collector.observe(METHOD, call("r", "firm_id", 12), DYNAMIC_MISS);
    collector.observe(METHOD, call("r", "number", 13), {
      receiverKind: "dynamic",
      outcome: "ambiguous",
      ambiguousFanout: fanout,
    });

    const [narrowed] = collector.narrowed();
    expect(narrowed?.edge.targetSymbolId).toBe("Invoice#number");
    expect(narrowed?.replacesFanout).toBe(fanout);
    expect(collector.rows()).toEqual([]);
  });

  it("keeps an ambiguous site with no aggregate to replace as a row", () => {
    const collector = collectorOf(BASE_DEFS);

    collector.observe(METHOD, call("r", "firm_id", 12), DYNAMIC_MISS);
    collector.observe(METHOD, call("r", "number", 13), { receiverKind: "dynamic", outcome: "ambiguous" });

    expect(collector.narrowed()).toEqual([]);
    expect(collector.rows().map((row) => [row.kind, row.candidates])).toEqual([["ambiguous", ["Invoice#number"]]]);
  });

  it("tags a group's rows with one receiver group and its class set, each class with the target it reaches", () => {
    const defs = [
      def("Invoice#save", "app/models/invoice.rb"),
      def("Invoice#title", "app/models/invoice.rb"),
      def("Document#save", "app/models/document.rb"),
      def("Bill#title", "app/models/bill.rb"),
      def("Estimate#save", "app/models/estimate.rb"),
      def("Estimate#title", "app/models/estimate.rb"),
    ];
    const collector = collectorOf(defs, hierarchyOf([["Bill", "Document", "super"]]));

    collector.observe(METHOD, call("rec", "save", 12), DYNAMIC_MISS);
    collector.observe(METHOD, call("rec", "title", 13), DYNAMIC_MISS);

    const rows = collector.rows();
    expect(rows).toHaveLength(2);
    expect(rows[0].receiverGroup).toMatch(/^[0-9a-f]{40}$/);
    expect(rows[1].receiverGroup).toBe(rows[0].receiverGroup);
    expect(rows.find((r) => r.member === "save")?.classTargets).toEqual([
      ["Bill", "Document#save"],
      ["Estimate", "Estimate#save"],
      ["Invoice", "Invoice#save"],
    ]);
    expect(rows.find((r) => r.member === "title")?.classTargets).toEqual([
      ["Bill", "Bill#title"],
      ["Estimate", "Estimate#title"],
      ["Invoice", "Invoice#title"],
    ]);
  });

  it("orders a group's class set by the receiver's naming prior and keeps it uncut past the menu limit", () => {
    const defs = Array.from({ length: 45 }, (_, i) => def(`K${String(i).padStart(2, "0")}#save`, "app/k.rb"));
    defs.push(def("Invoice#save", "app/models/invoice.rb"));
    const collector = collectorOf(defs);

    collector.observe(METHOD, call("invoice", "save", 12), DYNAMIC_MISS);

    const [row] = collector.rows();
    expect(row.menuOverflow).toBe(true);
    expect(row.classTargets).toHaveLength(46);
    expect(row.classTargets?.[0]).toEqual(["Invoice", "Invoice#save"]);
  });

  it("keeps two receivers apart when the local is reassigned between the calls", () => {
    const collector = collectorOf(BASE_DEFS);
    const method = { ...METHOD, localAssignmentLines: { r: [14] } };

    collector.observe(method, call("r", "number", 13), DYNAMIC_MISS);
    collector.observe(method, call("r", "firm_id", 15), DYNAMIC_MISS);

    expect(collector.narrowed().map((n) => n.edge.targetSymbolId)).toEqual([]);
    const numberRow = collector.rows().find((row) => row.member === "number");
    expect(numberRow?.candidates).toEqual(["Estimate#number", "Invoice#number"]);
  });

  it("counts a member inherited through a superclass", () => {
    const defs = [...BASE_DEFS, def("Document#total", "app/models/document.rb")];
    const collector = collectorOf(defs, hierarchyOf([["Invoice", "Document", "super"]]));

    collector.observe(METHOD, call("r", "total", 12), DYNAMIC_MISS);
    collector.observe(METHOD, call("r", "number", 13), DYNAMIC_MISS);

    expect(collector.narrowed().map((n) => n.edge.targetSymbolId)).toEqual(["Document#total", "Invoice#number"]);
    expect(collector.rows()).toEqual([]);
  });

  it("counts a member brought in by an included concern", () => {
    const defs = [...BASE_DEFS, def("Billable#total", "app/models/concerns/billable.rb")];
    const collector = collectorOf(defs, hierarchyOf([["Invoice", "Billable", "include"]]));

    collector.observe(METHOD, call("r", "total", 12), DYNAMIC_MISS);
    collector.observe(METHOD, call("r", "number", 13), DYNAMIC_MISS);

    expect(collector.narrowed().map((n) => n.edge.targetSymbolId)).toEqual(["Billable#total", "Invoice#number"]);
  });

  it("does not let a member classified external constrain the receiver", () => {
    const defs = [...BASE_DEFS, def("Importer#save!", "app/services/importer.rb")];
    const collector = collectorOf(defs);

    collector.observe(METHOD, call("r", "save!", 12), {
      receiverKind: "dynamic",
      outcome: "unresolved",
      missBucket: "externalSkipped",
    });
    collector.observe(METHOD, call("r", "firm_id", 13), DYNAMIC_MISS);
    collector.observe(METHOD, call("r", "number", 14), DYNAMIC_MISS);

    expect(collector.narrowed().map((n) => n.edge.targetSymbolId)).toEqual(["Invoice#number"]);
  });

  it("keeps the single-member menu when the constraints intersect to no class", () => {
    const defs = [...BASE_DEFS, def("Importer#save!", "app/services/importer.rb")];
    const collector = collectorOf(defs);

    collector.observe(METHOD, call("r", "save!", 12), DYNAMIC_MISS);
    collector.observe(METHOD, call("r", "number", 13), DYNAMIC_MISS);

    const numberRow = collector.rows().find((row) => row.member === "number");
    expect(numberRow?.candidates).toEqual(["Estimate#number", "Invoice#number"]);
    expect(collector.narrowed()).toEqual([]);
    expect(collector.narrowEmptyKinds()).toEqual(["dynamic", "dynamic"]);
  });

  it("never edges a member one class answers on its own, however the other calls agree", () => {
    const defs = [
      def("TaskHelper.filter", "app/helpers/task_helper.rb"),
      def("TaskHelper.map", "app/helpers/task_helper.rb"),
    ];
    const collector = collectorOf(defs);

    collector.observe(METHOD, call("items", "filter", 12), DYNAMIC_MISS);
    collector.observe(METHOD, call("items", "map", 13), DYNAMIC_MISS);

    expect(collector.narrowed()).toEqual([]);
    expect(collector.rows().map((row) => row.candidates)).toEqual([["TaskHelper.filter"], ["TaskHelper.map"]]);
  });

  it("does not narrow a self receiver", () => {
    const collector = collectorOf(BASE_DEFS);

    collector.observe(METHOD, call("self", "firm_id", 12), DYNAMIC_MISS);
    collector.observe(METHOD, call("self", "number", 13), DYNAMIC_MISS);

    expect(collector.narrowed()).toEqual([]);
    expect(collector.rows().find((row) => row.member === "number")?.candidates).toEqual([
      "Estimate#number",
      "Invoice#number",
    ]);
  });

  it("orders a narrowed menu by the receiver's naming prior without dropping a candidate", () => {
    const collector = collectorOf(BASE_DEFS);

    collector.observe(METHOD, call("invoice", "number", 12), DYNAMIC_MISS);

    expect(collector.rows()[0]?.candidates).toEqual(["Invoice#number", "Estimate#number"]);
  });

  it("computes overflow after narrowing", () => {
    const many = Array.from({ length: 5 }, (_, i) => def(`Model${i}#number`, `app/models/model${i}.rb`));
    const defs = [...many, def("Model0#total", "app/models/model0.rb"), def("Model1#total", "app/models/model1.rb")];
    const collector = new ResidualSiteCollector("app/services/billing.rb", tableOf(defs), 3, "ruby", {});

    collector.observe(METHOD, call("r", "total", 12), DYNAMIC_MISS);
    collector.observe(METHOD, call("r", "number", 13), DYNAMIC_MISS);

    const numberRow = collector.rows().find((row) => row.member === "number");
    expect(numberRow).toMatchObject({ candidates: ["Model0#number", "Model1#number"], menuOverflow: false });
  });
});

describe("ResidualSiteCollector — type facts for the downstream hop", () => {
  const DEFS = [
    def("Client#firm", "app/models/client.rb"),
    def("Contact#firm", "app/models/contact.rb"),
    def("Agency#name", "app/models/agency.rb"),
    def("Firm#name", "app/models/firm.rb"),
  ];
  const RETURNS: Record<string, string> = { "Client#firm": "Firm", "Contact#firm": "Agency" };
  const returnTypes = (owner: string, member: string): string | undefined => RETURNS[`${owner}#${member}`];
  const chainCall = (receiver: string, member: string, callText: string): CallRef => ({
    callText,
    receiver,
    member,
    startLine: 14,
    startColumn: 4,
  });

  it("records each class target's return type and the group of the hop whose receiver is the call", () => {
    const collector = collectorOf(DEFS);

    collector.observe(
      METHOD,
      chainCall("record", "firm", "record.firm"),
      DYNAMIC_MISS,
      undefined,
      undefined,
      returnTypes,
    );
    collector.observe(
      METHOD,
      chainCall("record.firm", "name", "record.firm.name"),
      DYNAMIC_MISS,
      undefined,
      undefined,
      returnTypes,
    );

    const firm = collector.rows().find((r) => r.member === "firm");
    const name = collector.rows().find((r) => r.member === "name");
    expect(firm?.classTargets).toEqual([
      ["Client", "Client#firm", "Firm"],
      ["Contact", "Contact#firm", "Agency"],
    ]);
    expect(firm?.downstreamGroup).toBe(name?.receiverGroup);
    expect(name?.classTargets).toEqual([
      ["Firm", "Firm#name"],
      ["Agency", "Agency#name"],
    ]);
    expect(name?.downstreamGroup).toBeUndefined();
  });

  it("keys the downstream group off the call's source text, argument list included", () => {
    const collector = collectorOf(DEFS);

    collector.observe(
      METHOD,
      chainCall("record", "firm", "record.firm(x,  y)"),
      DYNAMIC_MISS,
      undefined,
      undefined,
      returnTypes,
    );
    collector.observe(
      METHOD,
      chainCall("record.firm(x, y)", "name", "record.firm(x, y).name"),
      DYNAMIC_MISS,
      undefined,
      undefined,
      returnTypes,
    );

    const firm = collector.rows().find((r) => r.member === "firm");
    const name = collector.rows().find((r) => r.member === "name");
    expect(firm?.downstreamGroup).toBe(name?.receiverGroup);
  });

  it("leaves the return type and the downstream group out when no class target's return is known", () => {
    const collector = collectorOf(DEFS);

    collector.observe(
      METHOD,
      chainCall("record", "firm", "record.firm"),
      DYNAMIC_MISS,
      undefined,
      undefined,
      () => undefined,
    );

    const [row] = collector.rows();
    expect(row?.classTargets).toEqual([
      ["Client", "Client#firm"],
      ["Contact", "Contact#firm"],
    ]);
    expect(row?.downstreamGroup).toBeUndefined();
  });
});

describe("ResidualSiteCollector — receiver narrowing of a frameworkOverride menu", () => {
  const SAVE_DEFS = [
    def("Invoice#save!", "app/models/invoice.rb"),
    def("Estimate#save!", "app/models/estimate.rb"),
    def("Payment#save!", "app/models/payment.rb"),
    def("Invoice#total", "app/models/invoice.rb"),
  ];
  const overridesOf = (ids: string[]) => () => ids;

  it("settles an override site narrowed to one class whose definition is an override as a static edge", () => {
    const collector = collectorOf(SAVE_DEFS);

    collector.observe(METHOD, call("r", "total", 12), DYNAMIC_MISS);
    collector.observe(
      METHOD,
      call("r", "save!", 13),
      DYNAMIC_MISS,
      undefined,
      overridesOf(["Invoice#save!", "Estimate#save!"]),
    );

    expect(collector.narrowed().map((n) => n.edge.targetSymbolId)).toEqual(["Invoice#save!"]);
    expect(collector.rows().filter((r) => r.member === "save!")).toEqual([]);
  });

  it("keeps the override menu when the narrowed class has no override — narrowing never adds a candidate", () => {
    const collector = collectorOf(SAVE_DEFS);

    collector.observe(METHOD, call("r", "total", 12), DYNAMIC_MISS);
    collector.observe(METHOD, call("r", "save!", 13), DYNAMIC_MISS, undefined, overridesOf(["Estimate#save!"]));

    const [row] = collector.rows().filter((r) => r.member === "save!");
    expect(row?.candidates).toEqual(["Estimate#save!"]);
    expect(row?.reason).toBe("frameworkOverride");
    expect(collector.narrowed()).toEqual([]);
    expect(collector.narrowEmptyKinds()).toEqual(["dynamic"]);
  });

  it("intersects the override menu with the narrowed classes and hashes the final menu", () => {
    const collector = collectorOf([...SAVE_DEFS, def("Payment#total", "app/models/payment.rb")]);

    collector.observe(METHOD, call("r", "total", 12), DYNAMIC_MISS);
    collector.observe(
      METHOD,
      call("r", "save!", 13),
      DYNAMIC_MISS,
      undefined,
      overridesOf(["Invoice#save!", "Estimate#save!"]),
    );

    const [row] = collector.rows().filter((r) => r.member === "save!");
    expect(row?.candidates).toEqual(["Invoice#save!"]);
    expect(row?.reason).toBe("frameworkOverride");
    expect(row?.menuHash).toBe(residualMenuHash(["Invoice#save!"]));
  });

  it("does not let an override site constrain its receiver's other calls", () => {
    const collector = collectorOf([
      ...BASE_DEFS,
      def("Invoice#save!", "app/models/invoice.rb"),
      def("Payment#save!", "app/models/payment.rb"),
    ]);

    collector.observe(METHOD, call("r", "save!", 12), DYNAMIC_MISS, undefined, overridesOf(["Invoice#save!"]));
    collector.observe(METHOD, call("r", "number", 13), DYNAMIC_MISS);

    const [row] = collector.rows().filter((r) => r.member === "number");
    expect(row?.candidates.slice().sort()).toEqual(["Estimate#number", "Invoice#number"]);
    expect(collector.narrowed().map((n) => n.edge.targetSymbolId)).toEqual(["Invoice#save!"]);
  });

  it("offers a grouped override site only the classes that reach a reachable override, keeping its reason", () => {
    const collector = collectorOf([
      ...SAVE_DEFS,
      def("Estimate#total", "app/models/estimate.rb"),
      def("Payment#total", "app/models/payment.rb"),
    ]);

    collector.observe(METHOD, call("r", "total", 12), DYNAMIC_MISS);
    collector.observe(
      METHOD,
      call("r", "save!", 13),
      DYNAMIC_MISS,
      undefined,
      overridesOf(["Invoice#save!", "Estimate#save!"]),
    );

    const rows = collector.rows();
    const save = rows.find((r) => r.member === "save!");
    const total = rows.find((r) => r.member === "total");
    expect(save?.reason).toBe("frameworkOverride");
    expect(save?.receiverGroup).toBe(total?.receiverGroup);
    expect(save?.classTargets).toEqual([
      ["Estimate", "Estimate#save!"],
      ["Invoice", "Invoice#save!"],
    ]);
    expect(total?.classTargets?.map(([cls]) => cls)).toEqual(["Estimate", "Invoice", "Payment"]);
  });
});

describe("ResidualSiteCollector — a receiver named after a project module", () => {
  const moduleDef = (name: string, symbolKind: "module" | "class"): SymbolDefinition => ({
    ...def(name, `app/models/concerns/${name.toLowerCase()}.rb`),
    shortName: name,
    symbolKind,
  });
  const FIRM_DEFS = [
    def("User#firm", "app/models/user.rb"),
    def("Client#firm", "app/models/client.rb"),
    def("Invoice#firm", "app/models/invoice.rb"),
    def("Estimate#firm", "app/models/estimate.rb"),
  ];
  const ACTOR_HIERARCHY: [string, string, InheritanceKind][] = [
    ["Guest", "User", "super"],
    ["Owner", "User", "super"],
    ["Admin", "Owner", "super"],
    ["Guest", "Actor", "include"],
    ["Owner", "Actor", "include"],
    ["Client", "Actor", "include"],
  ];
  const classesOf = (collector: ResidualSiteCollector) =>
    collector.rows()[0]?.classTargets?.map(([c, t]) => `${c}=${t}`);

  it("narrows `actor.firm` to the module's includers and their subclasses — sound only because Actor is a module", () => {
    const collector = collectorOf([...FIRM_DEFS, moduleDef("Actor", "module")], hierarchyOf(ACTOR_HIERARCHY));

    collector.observe(METHOD, call("actor", "firm", 12), DYNAMIC_MISS);

    expect(classesOf(collector)).toEqual([
      "Admin=User#firm",
      "Client=Client#firm",
      "Guest=User#firm",
      "Owner=User#firm",
    ]);
  });

  it("leaves the class set whole when the name is also a class", () => {
    const defs = [...FIRM_DEFS, moduleDef("Actor", "module"), moduleDef("Actor", "class")];
    const collector = collectorOf(defs, hierarchyOf(ACTOR_HIERARCHY));

    collector.observe(METHOD, call("actor", "firm", 12), DYNAMIC_MISS);

    expect(classesOf(collector)).toHaveLength(7);
  });

  it("leaves the class set whole when no includer answers the member", () => {
    const collector = collectorOf(
      [...FIRM_DEFS, moduleDef("Actor", "module")],
      hierarchyOf([["Plan", "Actor", "include"]]),
    );

    collector.observe(METHOD, call("actor", "firm", 12), DYNAMIC_MISS);

    expect(classesOf(collector)).toHaveLength(4);
  });
});

describe("ResidualSiteCollector — a member answered only by overrides of a framework member", () => {
  const RESOLVED: ResidualVerdictView = { receiverKind: "dynamic", outcome: "resolved" };
  const defs = [
    def("Presenter#blank?", "app/presenters/presenter.rb"),
    def("Invoice#firm_id", "app/models/invoice.rb"),
    def("Payment#firm_id", "app/models/payment.rb"),
  ];

  it("does not constrain the receiver, so its other calls still narrow", () => {
    const collector = collectorOf(defs);

    collector.observe(METHOD, call("resource", "blank?", 12), RESOLVED, undefined, () => ["Presenter#blank?"]);
    collector.observe(METHOD, call("resource", "firm_id", 13), DYNAMIC_MISS);

    expect(collector.narrowEmptyKinds()).toEqual([]);
    expect(collector.rows()[0]?.classTargets?.map(([c]) => c)).toEqual(["Invoice", "Payment"]);
  });
});

describe("ResidualSiteCollector — an untyped `x.class` receiver", () => {
  const defs = [
    def("Invoice#table_label", "app/models/invoice.rb"),
    def("Estimate.table_label", "app/models/estimate.rb"),
    def("Reportable#table_label", "app/models/concerns/reportable.rb"),
  ];
  const hierarchy = hierarchyOf([["Payment", "Reportable", "extend"]]);

  it("offers only class methods when there is no hierarchy to show an extended module", () => {
    const collector = new ResidualSiteCollector("app/services/billing.rb", tableOf(defs), 40, "ruby");

    collector.observe(METHOD, call("record.class", "table_label", 12), DYNAMIC_MISS);

    expect(collector.rows()[0]?.candidates).toEqual(["Estimate.table_label"]);
  });

  it("narrows a grouped `x.class` receiver to the classes the member reaches as a class method", () => {
    const collector = collectorOf(defs, hierarchy);

    collector.observe(METHOD, call("record.class", "table_label", 12), DYNAMIC_MISS);

    expect(collector.rows()[0]?.classTargets?.map(([c, t]) => `${c}=${t}`)).toEqual([
      "Estimate=Estimate.table_label",
      "Payment=Reportable#table_label",
    ]);
  });
});

describe("ResidualSiteCollector — schema columns answer a receiver group", () => {
  const COLUMN_TYPES: Record<string, string> = { "Invoice#firm_id": "Integer", "User#email": "String" };
  const returnTypes = (owner: string, member: string): string | undefined => COLUMN_TYPES[`${owner}#${member}`];

  it("keeps a class reading the member as a column in the group, with no target and the column type", () => {
    const collector = collectorOf(BASE_DEFS);

    collector.observe(METHOD, call("r", "firm_id", 12), DYNAMIC_MISS, undefined, undefined, returnTypes);

    const [row] = collector.rows();
    expect(row?.classTargets).toEqual([
      ["Invoice", null, "Integer"],
      ["Payment", "Payment#firm_id"],
    ]);
    // The row's own menu stays the method targets: only the class question changes.
    expect(row?.candidates).toEqual(["Payment#firm_id"]);
    expect(row?.downstreamGroup).toBeDefined();
    expect(collector.schemaAttributes()).toEqual([]);
  });

  it("settles a site every narrowed class reads as a column as a schema attribute, not a row", () => {
    const collector = collectorOf(BASE_DEFS);

    collector.observe(METHOD, call("r", "firm_id", 12), DYNAMIC_MISS);
    collector.observe(METHOD, call("r", "number", 13), DYNAMIC_MISS);

    expect(collector.rows()).toEqual([]);
    expect(collector.schemaAttributes()).toEqual([{ receiverKind: "dynamic", kind: "dynamic" }]);
  });

  it("carries the over-cap aggregate an ambiguous schema-attribute site stood for", () => {
    const collector = collectorOf(BASE_DEFS);
    const fanout = { sourceSymbolId: "Billing#run", callExpression: "r.firm_id", member: "firm_id", candidateCount: 9 };

    collector.observe(METHOD, call("r", "number", 12), DYNAMIC_MISS);
    collector.observe(METHOD, call("r", "firm_id", 13), {
      receiverKind: "ivar",
      outcome: "ambiguous",
      ambiguousFanout: fanout,
    });

    expect(collector.schemaAttributes()).toEqual([{ receiverKind: "ivar", kind: "ambiguous", replacesFanout: fanout }]);
  });

  it("counts a site the language excluded as a model column read as a schema attribute", () => {
    const collector = collectorOf(BASE_DEFS);

    collector.observe(METHOD, call("invoice", "firm_id", 12), DYNAMIC_MISS, () => "schemaColumn");

    expect(collector.excluded().schemaColumn).toBe(1);
    expect(collector.schemaAttributes()).toEqual([{ receiverKind: "dynamic", kind: "dynamic" }]);
  });

  it("groups an override site whose narrowed classes all read the member as a column", () => {
    const collector = collectorOf([
      def("User#email", "db/schema.rb", true),
      def("Mailer#email", "app/mailers/mailer.rb"),
      def("User#login", "app/models/user.rb"),
    ]);

    collector.observe(METHOD, call("u", "login", 12), DYNAMIC_MISS);
    collector.observe(METHOD, call("u", "email", 13), DYNAMIC_MISS, undefined, () => ["Mailer#email"], returnTypes);

    const email = collector.rows().find((r) => r.member === "email");
    expect(email?.classTargets).toEqual([["User", null, "String"]]);
    expect(email?.candidates).toEqual(["Mailer#email"]);
    expect(email?.reason).toBe("frameworkOverride");
    expect(collector.narrowEmptyKinds()).toEqual([]);
  });

  it("leaves column readers out when they would push a menu that fit past the limit and outnumber it", () => {
    const defs = [
      def("Payment#firm_id", "app/models/payment.rb"),
      def("A#firm_id", "db/schema.rb", true),
      def("B#firm_id", "db/schema.rb", true),
      def("C#firm_id", "db/schema.rb", true),
    ];
    const collector = new ResidualSiteCollector("app/services/billing.rb", tableOf(defs), 2, "ruby", {});

    collector.observe(METHOD, call("r", "firm_id", 12), DYNAMIC_MISS);

    expect(collector.rows()[0]?.classTargets).toEqual([["Payment", "Payment#firm_id"]]);
  });

  it("keeps column readers within the limit even when they overflow the menu", () => {
    const defs = [
      def("Payment#firm_id", "app/models/payment.rb"),
      def("A#firm_id", "db/schema.rb", true),
      def("B#firm_id", "db/schema.rb", true),
    ];
    const collector = new ResidualSiteCollector("app/services/billing.rb", tableOf(defs), 2, "ruby", {});

    collector.observe(METHOD, call("r", "firm_id", 12), DYNAMIC_MISS);

    expect(collector.rows()[0]?.classTargets?.map(([cls]) => cls)).toEqual(["A", "B", "Payment"]);
  });
});
