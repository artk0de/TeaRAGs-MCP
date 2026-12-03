import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, it } from "vitest";

import { run } from "../../scripts/codegraph-chain-tally.js";

it("pins bare scope receivers inside a Rails scope lambda and leaves parameters alone (m99j1.2)", async () => {
  const corpus = mkdtempSync(join(tmpdir(), "ruby-scope-lambda-"));
  try {
    writeFileSync(
      join(corpus, "fixture.rb"),
      `module Billing; end
class Billing::Invoice < ApplicationRecord
  scope :visible_at, ->(time) {
    where(cancelled: false).
      or(recurring.where(published_at: ..time)).
      or(recurring.where(status: :paid)).
      or(recurring.where(active: false).where(published_at: ..time))
  }
  scope :recurring, -> { where.not(series_id: nil) }
  scope :shadowed, ->(recurring) { recurring.where(id: 1) }
  def recurring; :instance_reader; end
end
`,
    );
    writeFileSync(
      join(corpus, "audit.rb"),
      `class Audit < ApplicationRecord
  scope :recurring, -> { where(active: true) }
end
`,
    );
    const result = await run(corpus, "ruby", null, Number.MAX_SAFE_INTEGER, true, true, {
      timeOnly: true,
      callerParams: true,
    });
    const heads = result.rows
      .filter((row) => row.callText === "recurring")
      .toSorted((a, b) => a.startLine - b.startLine);
    expect(
      heads.map((row) => [
        row.startLine,
        row.runnerEdges.map((edge) => [edge.targetSymbolId, edge.edgeKind ?? "exact", edge.confidence ?? 1]),
      ]),
    ).toEqual([5, 6, 7].map((line) => [line, [["Billing::Invoice.recurring", "exact", 1]]]));
    const where = result.rows.find((row) => row.callText === "recurring.where(status: :paid)");
    expect(where?.runnerEdges).toEqual([]);
  } finally {
    rmSync(corpus, { recursive: true, force: true });
  }
});
