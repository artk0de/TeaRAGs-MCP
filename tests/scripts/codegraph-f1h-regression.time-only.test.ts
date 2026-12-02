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

  it("a nested class namesake does not turn a root module agreement into a class bound", async () => {
    const result = await measure(`${broadSource}\nmodule Other\n  class Actor; end\nend\n`);
    const row = result.rows.find((row) => row.callText === "actor.full_name")!;
    expect(row.runnerEdges).toEqual([]);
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
    ["proposal signing helper does not invent staff name targets", "signed_event", "actor.full_name"],
    ["CRM broadcast does not invent sentinel identity targets", "broadcast", "actor.id"],
    ["a policy branch does not promote unrelated owner client targets", "clients_query", "actor.clients"],
    ["a forwarded async creator keeps its uncertain identity", "default_args", "actor.id"],
  ])("%s", async (_name, method, call) => {
    const result = await measure(broadSource);
    const methodLine = broadSource.split("\n").findIndex((line) => line.includes(`def ${method}(`)) + 1;
    const rows = result.rows.filter(
      (row) => row.callText === call && row.startLine > methodLine && row.startLine < methodLine + 8,
    );
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      expect(row.runnerEdges).toEqual([]);
      expect(row.runnerAnswer).toBeNull();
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
      const row = result.rows.find((row) => row.callText === `@package.${member}_attributes`)!;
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
