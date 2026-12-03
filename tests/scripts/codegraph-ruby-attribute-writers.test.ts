import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { run, type TallySite } from "../../scripts/codegraph-chain-tally.js";

async function calls(source: string, onSite?: (site: TallySite) => void, unrelated?: string) {
  const corpus = mkdtempSync(join(tmpdir(), "ruby-attribute-writers-"));
  try {
    writeFileSync(join(corpus, "fixture.rb"), source);
    if (unrelated) writeFileSync(join(corpus, "unrelated.rb"), unrelated);
    const result = await run(corpus, "ruby", null, Number.MAX_SAFE_INTEGER, true, true, {
      timeOnly: true,
      callerParams: true,
      onSite,
    });
    return result.rows;
  } finally {
    rmSync(corpus, { recursive: true, force: true });
  }
}

function edges(rows: Awaited<ReturnType<typeof calls>>, text: string) {
  const row = rows.find((candidate) => candidate.callText === text);
  expect(row, text).toBeDefined();
  return row!.runnerEdges.map((edge) => ({
    target: edge.targetSymbolId,
    kind: edge.edgeKind ?? "exact",
    confidence: edge.confidence ?? 1,
  }));
}

const exact = (target: string) => [{ target, kind: "exact", confidence: 1 }];

describe("Ruby attribute writer dispatch (8wvpq)", () => {
  it("retains the frozen getter at a compound update inside a Rake task", async () => {
    const corpus = mkdtempSync(join(tmpdir(), "ruby-rake-writer-"));
    try {
      writeFileSync(
        join(corpus, "transitions.rb"),
        `class Connection
  attr_accessor :subscription_state_transitions
end
class SubscriptionStateTransitions
  attr_accessor :expired_at
end
`,
      );
      writeFileSync(
        join(corpus, "update.rake"),
        `namespace :subscriptions do
  task update: :environment do
    scope.find_each do |connection|
      connection.subscription_state_transitions.expired_at += adjusted.months
    end
  end
end
`,
      );
      const { rows } = await run(corpus, "ruby", null, Number.MAX_SAFE_INTEGER, true, true, {
        timeOnly: true,
        callerParams: true,
      });
      expect(edges(rows, "connection.subscription_state_transitions.expired_at=")).toEqual([]);
      expect(edges(rows, "connection.subscription_state_transitions.expired_at")).toEqual([
        { target: "SubscriptionStateTransitions#expired_at", kind: "dynamic", confidence: 1 },
      ]);
    } finally {
      rmSync(corpus, { recursive: true, force: true });
    }
  });

  it("keeps both exact edges at compound writes and only the setter at a plain write", async () => {
    const rows = await calls(`
class Counter
  def amount; 1; end
  def amount=(value); end
  def update
    self.amount += 2
    self.amount ||= 2
    self.amount &&= 2
    self.amount = 2
    self.items << 2
    self.items[0] += 2
  end
  def items; [1]; end
  def items=(values); end
end
`);
    const edgesAt = (text: string) =>
      rows
        .filter((row) => row.callText === text)
        .flatMap((row) =>
          row.runnerEdges.map((edge) => [
            row.startLine,
            edge.targetSymbolId,
            edge.edgeKind ?? "exact",
            edge.confidence ?? 1,
          ]),
        );
    expect(edgesAt("self.amount=")).toEqual([6, 7, 8, 9].map((line) => [line, "Counter#amount=", "exact", 1]));
    expect(edgesAt("self.items=")).toEqual([]);
    expect(edgesAt("self.items")).toEqual([10, 11].map((line) => [line, "Counter#items", "exact", 1]));
    expect(edgesAt("self.amount")).toEqual([6, 7, 8].map((line) => [line, "Counter#amount", "exact", 1]));
  });

  it.each(["=", "+=", "||=", "&&="])(
    "pins self.amount %s to the writer and an ordinary read to the reader",
    async (op) => {
      const rows = await calls(`
class Setter
  def amount; 1; end
  def amount=(value); end
  def apply
    self.amount ${op} 2
    self.amount
  end
end
`);
      expect(edges(rows, "self.amount=")).toEqual(exact("Setter#amount="));
      expect(edges(rows, "self.amount")).toEqual(exact("Setter#amount"));
    },
  );

  it("writes a poll attribute without dispatching to its parser's reader", async () => {
    const rows = await calls(`
class Poll
  def multiple=(value); end
end
class Parser
  def multiple; true; end
end
class Importer
  def update
    parser = Parser.new
    poll = Poll.new
    poll.multiple = parser.multiple
  end
end
`);
    expect(edges(rows, "poll.multiple=")).toEqual(exact("Poll#multiple="));
    expect(edges(rows, "parser.multiple")).toEqual(exact("Parser#multiple"));
  });

  it("does not dispatch a possibly untyped mention writer to a namesake scope", async () => {
    const rows = await calls(`
class Mention < ApplicationRecord
  scope :silent, -> { where(silent: true) }
end
class Importer
  def update
    mention = @previous_mentions.find { |m| m.id == 1 }
    mention ||= @current_mentions.find { |m| m.id == 1 }
    mention.silent = false
    Mention.silent
  end
end
`);
    expect(edges(rows, "mention.silent=")).toEqual([]);
    expect(edges(rows, "Mention.silent")).toEqual(exact("Mention.silent"));
  });

  it("does not dispatch an external URI writer in tap to an error's host reader", async () => {
    const rows = await calls(`
class InvalidAddress
  attr_reader :host
  def report; self.host; end
end
class Redirect
  def url
    Addressable::URI.parse(request.url).tap do |uri|
      base_url = Addressable::URI.parse(request.base_url)
      uri.host = base_url.host
    end.to_s
  end
end
`);
    expect(edges(rows, "uri.host=")).toEqual([]);
    expect(edges(rows, "self.host")).toEqual(exact("InvalidAddress#host"));
  });

  it("does not substitute an unrelated project's port setter for a URI writer", async () => {
    const rows = await calls(`
class LocalServer
  def self.port=(number); end
end
class Redirect
  def url
    Addressable::URI.parse(request.url).tap do |uri|
      uri.port = request.port
    end
  end
end
`);
    expect(edges(rows, "uri.port=")).toEqual([]);
  });

  it("does not return a file-only answer for a writer the owner does not declare", async () => {
    const rows = await calls(`
class Record
  attr_reader :label
  def apply
    self.label = :visible
    self.label
  end
end
`);
    expect(edges(rows, "self.label=")).toEqual([]);
    expect(edges(rows, "self.label")).toEqual(exact("Record#label"));
  });

  it("retains the owner's file for an attachment writer generated by a class macro", async () => {
    const rows = await calls(`
class Record < ApplicationRecord
  has_attached_file :photo
  def remove_photo
    self.photo = nil
  end
end
`);
    const row = rows.find((candidate) => candidate.callText === "self.photo=");
    expect(row?.runnerEdges).toMatchObject([{ targetRelPath: "fixture.rb", targetSymbolId: null }]);
    expect(edges(rows, "self.photo=")).toEqual([{ target: null, kind: "exact", confidence: 1 }]);
  });

  it("keeps the owner file for a nested association writer with no setter in the table", async () => {
    const text = "package.items_attributes=";
    let inspected = false;
    const rows = await calls(
      `
class Item; end
class Package
  has_many :items, class_name: 'Item'
  NESTED_ASSOCIATIONS = [:items]
  accepts_nested_attributes_for(*NESTED_ASSOCIATIONS)
end
class Service
  def update
    package = Package.new
    package.items_attributes = []
  end
end
`,
      (site) => {
        if (site.call.callText !== text) return;
        inspected = true;
        expect(site.ctx.symbolTable.lookup("Package#items_attributes=")).toHaveLength(0);
      },
      "class Unrelated; def items_attributes; opaque; end; end",
    );
    expect(inspected).toBe(true);
    expect(
      rows
        .find((row) => row.callText === text)
        ?.runnerEdges.map((edge) => [
          edge.targetRelPath,
          edge.targetSymbolId,
          edge.edgeKind ?? "exact",
          edge.confidence ?? 1,
        ]),
    ).toEqual([["fixture.rb", null, "exact", 1]]);
  });

  it("retains an explicitly implemented nested attribute setter", async () => {
    const rows = await calls(`
class Package
  has_many :items
  def items_attributes=(values); save_items(values); end
  def update; self.items_attributes = []; end
end
`);
    expect(edges(rows, "self.items_attributes=")).toEqual(exact("Package#items_attributes="));
  });

  it("preserves the coarse association when its name is a constant operand", async () => {
    const rows = await calls(
      `
class Owner; end
class Item
  ASSOCIATION_NAME = :owner
  belongs_to ASSOCIATION_NAME, class_name: 'Owner'
end
class ClientCode
  def apply(parent)
    item = Item.new
    item.owner = parent
  end
end
`,
      (site) => {
        if (site.call.callText === "item.owner=") expect(site.ctx.symbolTable.lookup("Item#owner=")).toHaveLength(0);
      },
      "class Unrelated; def owner; opaque; end; end",
    );
    const row = rows.find((site) => site.callText === "item.owner=");
    expect(
      row?.runnerEdges.map((edge) => [
        edge.targetRelPath,
        edge.targetSymbolId,
        edge.edgeKind ?? "exact",
        edge.confidence ?? 1,
      ]),
    ).toEqual([["fixture.rb", null, "exact", 1]]);
  });

  it("rejects an enclosing class setter for a nested constant sharing its file", async () => {
    const rows = await calls(`
class Container
  class State < ActiveSupport::CurrentAttributes
    attribute :token
  end
  def self.token; State.token; end
  def self.token=(value)
    State.token = value
  end
end
class ClientCode
  def write; Container.token = 1; end
end
`);
    expect(edges(rows, "State.token=")).toEqual([]);
    expect(edges(rows, "Container.token=")).toEqual(exact("Container.token="));
  });

  it("selects the nested receiver's own class setter and an inherited class setter", async () => {
    const rows = await calls(`
class Outer
  class Parent
    def self.token=(value); opaque; end
  end
  class Child < Parent; end
  class State
    def self.token=(value); opaque; end
  end
  def self.token=(value); opaque; end
  def write
    State.token = 1
    Child.token = 2
  end
end
`);
    expect(edges(rows, "State.token=")).toEqual(exact("Outer::State.token="));
    expect(edges(rows, "Child.token=")).toEqual(exact("Outer::Parent.token="));
  });

  it("does not assign a class_eval host's class attribute to the enclosing hook method", async () => {
    const rows = await calls(`
module HostAttributes
  def self.extended(base)
    base.class_eval do
      class_attribute :rules, instance_writer: false
      self.rules = {}
    end
  end
  def register
    self.rules = {}
  end
end
class Model
  extend HostAttributes
end
`);
    for (const row of rows.filter((site) => site.callText === "self.rules=")) {
      expect(row.runnerEdges).toEqual([]);
    }
    expect(rows.filter((site) => site.callText === "self.rules=")).toHaveLength(2);
  });

  it("distinguishes an attachment installed by a DSL method from one declared on a model", async () => {
    const rows = await calls(`
module Images
  extend ActiveSupport::Concern
  class_methods do
    def enable_images(field)
      has_many_attached :images
    end
  end
  def sync
    self.images = []
  end
end
class AttachedModel
  has_many_attached :photos
  def update; self.photos = []; end
end
`);
    expect(edges(rows, "self.images=")).toEqual([]);
    expect(edges(rows, "self.photos=")).toEqual(exact("AttachedModel#photos="));
  });
});
