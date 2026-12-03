import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { run } from "../../scripts/codegraph-chain-tally.js";

const fixture = (body: string) => `
class Owner < ApplicationRecord
  has_many :items, class_name: 'Item'
  has_many :children, class_name: 'Owner'
end
class Item < ApplicationRecord
  belongs_to :owner, class_name: 'Owner'
  belongs_to :settings, class_name: 'Settings'
  attribute :notes, :string
end
class Settings < ApplicationRecord
  attribute :enabled, :boolean
end
class Rival < ApplicationRecord
  belongs_to :owner, class_name: 'Owner'
  attribute :notes, :string
end
class Other
  def notes; opaque; end
  def owner; opaque; end
  def settings; opaque; end
  def enabled; opaque; end
end
class Consumer
  def run
    owner = Owner.new
    ${body}
  end
  def inspect_item(item)
    item.notes
    item.settings.enabled
  end
end
Consumer.new.run
`;

async function inspect(body: string, calls: Record<string, string>) {
  const corpus = mkdtempSync(join(tmpdir(), "coalescing-scope-"));
  try {
    writeFileSync(join(corpus, "Gemfile"), 'gem "rails"\n');
    writeFileSync(join(corpus, "fixture.rb"), fixture(body));
    const result = await run(corpus, "ruby", null, Number.MAX_SAFE_INTEGER, true, true, {
      timeOnly: true,
      callerParams: true,
    });
    for (const [call, target] of Object.entries(calls)) {
      const row = result.rows.find((site) => site.callText === call);
      expect(row, call).toBeDefined();
      expect(
        row!.runnerEdges.map((edge) => ({
          target: edge.targetSymbolId,
          kind: edge.edgeKind ?? "exact",
          confidence: edge.confidence ?? 1,
        })),
        call,
      ).toEqual([{ target, kind: "exact", confidence: 1 }]);
    }
  } finally {
    rmSync(corpus, { recursive: true, force: true });
  }
}

const helperEdges = { "item.notes": "Item#notes", "item.settings.enabled": "Settings#enabled" };
describe("1r591: unsupported coalescing scopes preserve established ordinary bindings", () => {
  it("family merge: a map lookup/build retains the helper parameter and its fields", async () => {
    await inspect(
      `owner.items.map do |source|
      item = owner.items.find { |candidate| candidate.id == source.id }
      item ||= owner.items.build
      inspect_item(item)
    end`,
      helperEdges,
    );
  });
  it("direct message: lookup/build in a lock block retains the association edge", async () => {
    await inspect(
      `lock do
      parent = owner.children.first
      parent ||= owner.children.build
      item = parent.items.find_by(id: 1)
      item ||= parent.items.build
      item.owner = parent
    end`,
      { "item.owner=": "Item#owner=" },
    );
  });
  it("inbound message: a transaction fallback retains an outer lookup's chained field", async () => {
    await inspect(
      `item = owner.items.find_by(id: 1)
    transaction do
      item ||= owner.items.build
      item.settings.enabled
    end`,
      { "item.settings.enabled": "Settings#enabled" },
    );
  });
  it("connection settings: a transaction fallback retains forwarding to a helper", async () => {
    await inspect(
      `item = owner.items.first
    transaction do
      item ||= owner.items.build
      inspect_item(item)
    end`,
      helperEdges,
    );
  });
});
