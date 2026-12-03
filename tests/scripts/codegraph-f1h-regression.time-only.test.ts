import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { run } from "../../scripts/codegraph-chain-tally.js";

async function measure(source: string) {
  const corpus = mkdtempSync(join(tmpdir(), "f1h-real-shape-"));
  try {
    writeFileSync(join(corpus, "fixture.rb"), source);
    return await run(corpus, "ruby", null, Number.MAX_SAFE_INTEGER, true, true, { timeOnly: true, callerParams: true });
  } finally {
    rmSync(corpus, { recursive: true, force: true });
  }
}

describe("F1i inferred module cone and precision controls (58rsl)", () => {
  const source = `module Actor
  def type; self.class.name; end
end
class Employee
  include Actor
  def firm; nil; end
  def assignments; []; end
end
class Owner
  include Actor
  def firm; nil; end
  def assignments; []; end
end
class Guest
  include Actor
  def firm; nil; end
  def assignments; []; end
end
class Client
  include Actor
  def firm; nil; end
  def silo_with_client_read_write_access; []; end
end
class Outside
  def firm; nil; end
  def assignments; []; end
  def self.silo_with_client_read_write_access; []; end
end
class Directory
  def self.available(firm:); []; end
end
class Feed
  # @return [Actor]
  def current_actor; nil; end
  def entry
    lookup(current_actor)
    complete(current_actor)
    observed(Employee.new)
    observed(Owner.new)
    common(Employee.new)
    common(Owner.new)
    Guest.new
    Client.new
    Outside.new
  end
  def lookup(actor)
    Directory.available(firm: actor.firm)
  end
  def complete(actor)
    actor.silo_with_client_read_write_access
  end
  def observed(actor)
    actor.assignments
  end
  def common(actor)
    actor.type
  end
end
class Batch
  def initialize(actor); @actor = actor; end
  def assigned_client_ids
    return [] unless @actor.is_a?(Employee)
    @actor.assignments
  end
end
class Seeds
  # @return [Actor]
  def broad; nil; end
  def run
    Batch.new(Owner.new)
    Batch.new(Employee.new)
    Batch.new(broad)
  end
end
`;
  it("an inferred module instance excludes a class-only method on an instantiated includer", async () => {
    const result = await measure(
      source.replace(
        "class Guest\n  include Actor",
        "class Guest\n  include Actor\n  def self.silo_with_client_read_write_access; []; end",
      ),
    );
    const row = result.rows.find((row) => row.callText === "actor.silo_with_client_read_write_access")!;
    expect(
      row.runnerEdges.map((edge) => [edge.targetSymbolId, edge.edgeKind ?? "exact", edge.confidence ?? 1]),
    ).toEqual([["Client#silo_with_client_read_write_access", "cone", 1]]);
  });

  it("an inferred instance cone excludes an extend-only non-includer", async () => {
    const result = await measure(source.replace("class Outside\n", "class Outside\n  extend Actor\n"));
    const row = result.rows.find((row) => row.callText === "actor.firm")!;
    expect(
      row.runnerEdges.map((edge) => [edge.targetSymbolId, edge.edgeKind ?? "exact", edge.confidence ?? 1]).sort(),
    ).toEqual([
      ["Client#firm", "cone", 0.25],
      ["Employee#firm", "cone", 0.25],
      ["Guest#firm", "cone", 0.25],
      ["Owner#firm", "cone", 0.25],
    ]);
  });

  it("qualified nested and compact includers and prepends retain their own methods", async () => {
    const result = await measure(`module Family; end
module Nested
  class First
    include Family
    def label; :first; end
  end
end
class Nested::Second
  prepend Family
  def label; :second; end
end
class Feed
  # @return [Family]
  def broad; nil; end
  def entry; read(broad); Nested::First.new; Nested::Second.new; end
  def read(actor); actor.label; end
end
`);
    const row = result.rows.find((row) => row.callText === "actor.label")!;
    expect(
      row.runnerEdges.map((edge) => [edge.targetSymbolId, edge.edgeKind ?? "exact", edge.confidence ?? 1]).sort(),
    ).toEqual([
      ["Nested::First#label", "cone", 0.5],
      ["Nested::Second#label", "cone", 0.5],
    ]);
  });

  it("an inferred module cone excludes a nested namesake sharing an includer's file", async () => {
    const result = await measure(`module Family; end
class First; include Family; end
module Nested
  class First
    def label; :unrelated; end
  end
end
class Second
  include Family
  def label; :second; end
end
class Feed
  # @return [Family]
  def broad; nil; end
  def entry; read(broad); First.new; Second.new; end
  def read(actor); actor.label; end
end
`);
    const row = result.rows.find((row) => row.callText === "actor.label")!;
    expect(
      row.runnerEdges.map((edge) => [edge.targetSymbolId, edge.edgeKind ?? "exact", edge.confidence ?? 1]),
    ).toEqual([["Second#label", "cone", 1]]);
  });

  it.each([false, true])(
    "a total observed-union miss never cones over unobserved descendants (reverse=%s)",
    async (reverse) => {
      const arms = reverse ? ["Second", "First"] : ["First", "Second"];
      const result = await measure(`class First; end
class Second; end
class FirstChild < First
  def label; :first; end
end
class SecondChild < Second
  def label; :second; end
end
class Feed
  def entry
    read(${arms[0]}.new)
    read(${arms[1]}.new)
    FirstChild.new
    SecondChild.new
  end
  def read(actor); actor.label; end
end
`);
      const row = result.rows.find((row) => row.callText === "actor.label")!;
      expect(row.runnerEdges).toEqual([]);
    },
  );

  it("an inferred class-valued local retains only class-method cones", async () => {
    const result = await measure(`class Base; end
class First < Base
  def self.label; :first; end
end
class Second < Base
  def self.label; :second; end
end
class Third < Base
  def label; :instance_only; end
end
class Feed
  def entry; read(Base); end
  def read(klass); klass.label; end
end
`);
    const row = result.rows.find((row) => row.callText === "klass.label")!;
    expect(
      row.runnerEdges.map((edge) => [edge.targetSymbolId, edge.edgeKind ?? "exact", edge.confidence ?? 1]).sort(),
    ).toEqual([
      ["First.label", "cone", 0.5],
      ["Second.label", "cone", 0.5],
    ]);
  });

  it.each([
    [
      "notifications query keyword argument retains all four module includer firm declarations",
      "actor.firm",
      [
        ["Client#firm", "cone", 0.25],
        ["Employee#firm", "cone", 0.25],
        ["Guest#firm", "cone", 0.25],
        ["Owner#firm", "cone", 0.25],
      ],
    ],
    [
      "union receiver uses observed arms only despite another instantiated includer",
      "actor.assignments",
      [
        ["Employee#assignments", "cone", 0.5],
        ["Owner#assignments", "cone", 0.5],
      ],
    ],
    [
      "G1 and batch_create:91 retain Employee alone after an ivar guard",
      "@actor.assignments",
      [["Employee#assignments", "exact", 1]],
    ],
    [
      "complete:188 keeps the unique instance wrapper and rejects a namesake class scope",
      "actor.silo_with_client_read_write_access",
      [["Client#silo_with_client_read_write_access", "cone", 1]],
    ],
    ["fully agreeing observed union remains exact", "actor.type", [["Actor#type", "exact", 1]]],
  ] as const)("%s", async (_name, call, expected) => {
    const result = await measure(source);
    const rows = result.rows.filter((row) => row.callText === call);
    expect(rows).toHaveLength(1);
    expect(
      rows[0].runnerEdges.map((edge) => [edge.targetSymbolId, edge.edgeKind ?? "exact", edge.confidence ?? 1]).sort(),
    ).toEqual(expected);
  });
});

describe("F1h inferred declaration kind controls (58rsl)", () => {
  it("keeps the historical subtype cone for an inferred declared class bound", async () => {
    const result = await measure(`class Subscription; end
class FirmSubscription < Subscription
  def firm; nil; end
end
class EmployeeSubscription < Subscription
  def firm; nil; end
end
class SharedSubscription < Subscription
  def firm; nil; end
end
class Gateway
  # @return [Subscription]
  def subscription; nil; end
  def pay(subscription)
    subscription.firm
  end
  def entry
    pay(subscription)
  end
end
`);
    const row = result.rows.find((row) => row.callText === "subscription.firm")!;
    expect(row.runnerEdges.map((edge) => [edge.targetSymbolId, edge.edgeKind, edge.confidence]).sort()).toEqual([
      ["EmployeeSubscription#firm", "cone", 1 / 3],
      ["FirmSubscription#firm", "cone", 1 / 3],
      ["SharedSubscription#firm", "cone", 1 / 3],
    ]);
  });

  it("a nested class namesake does not replace the root module includer cone", async () => {
    const result = await measure(`${broadSource}\nmodule Other\n  class Actor; end\nend\n`);
    const row = result.rows.find((row) => row.callText === "actor.full_name")!;
    expect(row.runnerEdges.map((edge) => [edge.targetSymbolId, edge.edgeKind, edge.confidence]).sort()).toEqual([
      ["Employee#full_name", "cone", 0.5],
      ["Owner#full_name", "cone", 0.5],
    ]);
  });
});

const broadSource = `module Actor
  def type; self.class.name; end
end
class Employee
  include Actor
  def full_name; :employee; end
  def clients; []; end
end
class Owner
  include Actor
  def full_name; :owner; end
  def clients; []; end
end
class Guest
  include Actor
  def id; nil; end
end
class System
  include Actor
  def id; nil; end
end
class Client
  include Actor
  def wrapper; []; end
end
class ClassScope
  def self.wrapper; []; end
end
class Feed
  # @return [Actor]
  def current_actor; nil; end
  def entry
    signed_event(current_actor)
    broadcast(current_actor)
    clients_query(current_actor)
    enqueue(current_actor)
    autosave(current_actor)
  end
  def signed_event(actor)
    actor.full_name
  end
  def broadcast(actor)
    actor.id
  end
  def clients_query(actor)
    if allowed?
      firm.clients
    else
      actor.clients
    end
  end
  def enqueue(actor)
    default_args(actor)
  end
  def default_args(actor)
    actor.id
  end
  def autosave(actor)
    actor.wrapper
  end
end
`;

describe("F1h real-site regression shapes", () => {
  it.each([
    [
      "proposal signing helper retains possible-by-type staff names",
      "signed_event",
      "actor.full_name",
      ["Employee#full_name", "Owner#full_name"],
    ],
    ["CRM broadcast retains possible-by-type sentinel identities", "broadcast", "actor.id", ["Guest#id", "System#id"]],
    [
      "a policy branch keeps its module-bound client cone",
      "clients_query",
      "actor.clients",
      ["Employee#clients", "Owner#clients"],
    ],
    [
      "a forwarded async creator keeps its module-bound identity cone",
      "default_args",
      "actor.id",
      ["Guest#id", "System#id"],
    ],
  ])("%s", async (_name, method, call, targets) => {
    const result = await measure(broadSource);
    const methodLine = broadSource.split("\n").findIndex((line) => line.includes(`def ${method}(`)) + 1;
    const rows = result.rows.filter(
      (row) => row.callText === call && row.startLine > methodLine && row.startLine < methodLine + 8,
    );
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      expect(row.runnerEdges.map((edge) => [edge.targetSymbolId, edge.edgeKind, edge.confidence]).sort()).toEqual(
        targets.map((target) => [target, "cone", 0.5]),
      );
    }
  });

  it("complete autosave retains the unique Client instance wrapper and excludes the class scope", async () => {
    const result = await measure(broadSource);
    const row = result.rows.find((row) => row.callText === "actor.wrapper")!;
    expect(row.runnerEdges.map((edge) => [edge.targetSymbolId, edge.edgeKind, edge.confidence])).toEqual([
      ["Client#wrapper", "cone", 1],
    ]);
  });

  it("canonical rooted and bare package votes preserve all three nested attribute file answers", async () => {
    const result = await measure(`class Item; end
class Package
  has_many :invoices, class_name: 'Item'
  has_many :recurrences, class_name: 'Item'
  has_many :services, class_name: 'Item'
  accepts_nested_attributes_for :invoices, :recurrences, :services
end
class Producer
  belongs_to :bare_package, class_name: 'Package'
  belongs_to :root_package, class_name: '::Package'
end
class Reader
  def initialize(package); @package = package; end
  def update
    @package.invoices_attributes = []
    @package.recurrences_attributes = []
    @package.services_attributes = []
  end
end
class Seeds
  def run
    Reader.new(Producer.first.bare_package)
    Reader.new(Producer.first.root_package)
  end
end
`);
    for (const member of ["invoices", "recurrences", "services"]) {
      const row = result.rows.find((row) => row.callText === `@package.${member}_attributes=`)!;
      expect(row).toBeDefined();
      expect(
        row.runnerEdges.map((edge) => [
          edge.targetRelPath,
          edge.targetSymbolId,
          edge.edgeKind ?? "exact",
          edge.confidence ?? 1,
        ]),
      ).toEqual([["fixture.rb", null, "exact", 1]]);
    }
  });
});

it("Python inferred nominal parameters retain their existing polymorphic cones", async () => {
  const corpus = mkdtempSync(join(tmpdir(), "f1h-python-bound-"));
  try {
    writeFileSync(
      join(corpus, "fixture.py"),
      `class Base:
    pass
class First(Base):
    def label(self):
        return 1
class Second(Base):
    def label(self):
        return 2
class Consumer:
    def __init__(self, item):
        item.label()
def seeds():
    Consumer(Base())
`,
    );
    const result = await run(corpus, "python", null, Number.MAX_SAFE_INTEGER, true, true, {
      timeOnly: true,
      callerParams: true,
    });
    const row = result.rows.find((row) => row.callText === "item.label()")!;
    expect(row).toBeDefined();
    expect(row.runnerEdges.map((edge) => [edge.targetSymbolId, edge.edgeKind, edge.confidence])).toEqual([
      ["First#label", "cone", 0.5],
      ["Second#label", "cone", 0.5],
    ]);
  } finally {
    rmSync(corpus, { recursive: true, force: true });
  }
});

describe("F1i nullable bounds retain receiver dispatch after union-miss protection (58rsl)", () => {
  it("authentication keyword payload keeps both nullable module identity arms", async () => {
    const result = await measure(`module Actor; end
class Guest
  include Actor
  def id; nil; end
end
class System
  include Actor
  def id; nil; end
end
class Tokens
  # @param actor [Actor, nil]
  def build(actor: nil)
    encode(actor_id: actor&.id)
  end
end
`);
    const row = result.rows.find((row) => row.callText === "actor&.id")!;
    expect(
      row.runnerEdges.map((edge) => [edge.targetSymbolId, edge.edgeKind ?? "exact", edge.confidence ?? 1]).sort(),
    ).toEqual([
      ["Guest#id", "cone", 0.5],
      ["System#id", "cone", 0.5],
    ]);
  });

  it("a nullable module worker keeps its common predicate and includer's readers after a nil guard", async () => {
    const result = await measure(`module Connection
  def usable?; true; end
end
class Provider
  include Connection
  def firm; nil; end
  def firm_id; 1; end
end
class Worker
  # @param connection [Connection, nil]
  def self.perform(connection)
    return if connection.nil? || !connection.usable?
    owner = connection.firm.owner
    with_firm(connection.firm_id)
  end
end
`);
    for (const [call, target, kind] of [
      ["connection.usable?", "Connection#usable?", "exact"],
      ["connection.firm", "Provider#firm", "cone"],
      ["connection.firm_id", "Provider#firm_id", "cone"],
    ]) {
      const row = result.rows.find((row) => row.callText === call)!;
      expect(
        row.runnerEdges.map((edge) => [edge.targetSymbolId, edge.edgeKind ?? "exact", edge.confidence ?? 1]),
      ).toEqual([[target, kind, 1]]);
    }
  });

  it("nullable class bounds keep direct members and an unpinned file answer", async () => {
    const result = await measure(`class Record
  attr_reader :id, :items
  def archived?; false; end
end
class Stack; end
class Other
  def read_at; nil; end
end
class Readers
  # @param record [Record, nil]
  def read(record)
    record&.id
    record.items
    record.archived?
  end
  # @param stack [Stack, nil]
  def attributes(stack)
    {read_at: stack&.read_at}
  end
end
`);
    for (const [call, target] of [
      ["record&.id", "Record#id"],
      ["record.items", "Record#items"],
      ["record.archived?", "Record#archived?"],
    ]) {
      const row = result.rows.find((row) => row.callText === call)!;
      expect(
        row.runnerEdges.map((edge) => [edge.targetSymbolId, edge.edgeKind ?? "exact", edge.confidence ?? 1]),
      ).toEqual([[target, "exact", 1]]);
    }
    const row = result.rows.find((row) => row.callText === "stack&.read_at")!;
    expect(
      row.runnerEdges.map((edge) => [
        edge.targetRelPath,
        edge.targetSymbolId,
        edge.edgeKind ?? "exact",
        edge.confidence ?? 1,
      ]),
    ).toEqual([["fixture.rb", null, "exact", 1]]);
  });

  it("a nullable result replaced on the nil branch keeps its later predicate", async () => {
    const result = await measure(`class Outcome
  def self.done; new; end
  def done?; true; end
  def skip?; false; end
end
class Scheduler
  # @param result [Outcome, nil]
  def apply(result)
    result = Outcome.done if result.nil?
    raise 'invalid' unless result.is_a?(Outcome)
    if result.done?
      finish
    elsif result.skip?
      wait
    end
  end
end
`);
    for (const [call, target] of [
      ["result.done?", "Outcome#done?"],
      ["result.skip?", "Outcome#skip?"],
    ]) {
      const row = result.rows.find((row) => row.callText === call)!;
      expect(
        row.runnerEdges.map((edge) => [edge.targetSymbolId, edge.edgeKind ?? "exact", edge.confidence ?? 1]),
      ).toEqual([[target, "exact", 1]]);
    }
  });
});

describe("F1i union misses preserve ordinary external classification (58rsl)", () => {
  it.each(["nil?", "respond_to?(:label)"])("a typed union's core %s call stays outside dispatch", async (member) => {
    const result = await measure(`class First; end
class Second; end
class Other
  def nil?; false; end
  def respond_to?(member); false; end
end
class Another
  def nil?; false; end
  def respond_to?(member); false; end
end
class Feed
  def entry; read(First.new); read(Second.new); end
  def read(value); value.${member}; end
end
`);
    const row = result.rows.find((row) => row.callText === `value.${member}`)!;
    expect(row.runnerEdges).toEqual([]);
    expect(row.dispatchOutcome).toBe("none");
  });
});
