import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { run } from "../../scripts/codegraph-chain-tally.js";

describe("rooted association locals retain declaration identity (m99j1.2.8)", () => {
  it.each([
    ["render hash", "    texts = {title: intro&.title.to_s, body: intro&.body.to_s}", "intro&."],
    [
      "shortcode arguments before rescue",
      "    return if intro.blank?\n    replace(intro.title)\n    replace(intro.body)\n  rescue StandardError\n    failure",
      "intro.",
    ],
  ])("a directive-documented service %s reaches the rooted intro declaration", async (_name, reads, receiver) => {
    const corpus = mkdtempSync(join(tmpdir(), "f1h-rooted-local-"));
    try {
      writeFileSync(
        join(corpus, "fixture.rb"),
        `class ApplicationRecord; end
class TaxPreparation::OrganizerTemplate::Intro < ApplicationRecord
  def title; :wrong; end
  def body; :wrong; end
end
class TaxPreparation::OrganizerTemplate < ApplicationRecord
  has_one :intro, class_name: 'TaxPreparation::OrganizerTemplate::Intro'
end
class TaxPreparation::TaxReturnIntro < ApplicationRecord
  def title; :right; end
  def body; :right; end
end
class TaxPreparation::TaxReturn < ApplicationRecord
  has_one :intro, class_name: '::TaxPreparation::TaxReturnIntro'
end
class TaxPreparation::TaxReturns::Intro::Reader
  # @!method self.call(tax_return)
  #   @param tax_return [TaxReturn]
  def initialize(tax_return)
    @tax_return = tax_return
  end
  def render
    intro = @tax_return.intro
${reads}
  end
end

`,
      );
      const result = await run(corpus, "ruby", null, Number.MAX_SAFE_INTEGER, true, true, {
        timeOnly: true,
        callerParams: true,
      });
      for (const member of ["title", "body"]) {
        const row = result.rows.find((row) => row.callText === `${receiver}${member}`)!;
        expect(
          row.runnerEdges.map((edge) => [edge.targetSymbolId, edge.edgeKind ?? "exact", edge.confidence ?? 1]),
        ).toEqual([[`TaxPreparation::TaxReturnIntro#${member}`, "exact", 1]]);
      }
    } finally {
      rmSync(corpus, { recursive: true, force: true });
    }
  });
});
