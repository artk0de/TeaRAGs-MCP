import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, it } from "vitest";

import { run } from "../../scripts/codegraph-chain-tally.js";

it("7xxqd: self.class relation assignment retains framework ownership through scopes and where.not", async () => {
  const corpus = mkdtempSync(join(tmpdir(), "chain-tally-self-class-relation-"));
  try {
    writeFileSync(join(corpus, "Gemfile"), 'gem "rails"\n');
    writeFileSync(
      join(corpus, "fixture.rb"),
      `
class Billing::Group < ApplicationRecord
  scope :active, -> { where(active: true) }
  scope :default, -> { where(is_default: true) }
  def default_group_uniqueness
    return unless is_default && active
    others = self.class.active.default.where.not(id: id)
    errors.add(:is_default, :taken) if others.exists?
  end
  def unknown_collection(collection)
    collection.exists?
  end
end
class Seed::Admin
  def self.exists?; true; end
end
class Seed::Editor
  def self.exists?; true; end
end
`,
    );
    const harness = await run(corpus, "ruby", null, Number.MAX_SAFE_INTEGER, true, true, {
      timeOnly: true,
      callerParams: true,
    });
    expect(harness.rows.find((row) => row.callText === "others.exists?")?.runnerEdges).toEqual([]);
    expect(
      harness.rows
        .find((row) => row.callText === "collection.exists?")
        ?.runnerEdges.map((edge) => ({
          kind: edge.edgeKind,
          target: edge.targetSymbolId,
          confidence: edge.confidence,
        })),
    ).toEqual([
      { kind: "dynamic", target: "Seed::Admin.exists?", confidence: 0.25 },
      { kind: "dynamic", target: "Seed::Editor.exists?", confidence: 0.25 },
    ]);
  } finally {
    rmSync(corpus, { recursive: true, force: true });
  }
}, 60_000);
