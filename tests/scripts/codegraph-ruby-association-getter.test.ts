import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, it } from "vitest";

import { run } from "../../scripts/codegraph-chain-tally.js";

it("keeps ActiveRecord's association introspection external and an owned helper exact (jn5os)", async () => {
  const corpus = mkdtempSync(join(tmpdir(), "ruby-association-getter-"));
  try {
    writeFileSync(
      join(corpus, "member.rb"),
      `class Member < ApplicationRecord
  belongs_to :team
  def team
    return super if association(:team).loaded?
    owner.team
  end
end
`,
    );
    writeFileSync(
      join(corpus, "migration.rb"),
      `class Migration
  def association(*); :legacy; end
  def run; association(:team); end
end
`,
    );
    let missBucket: string | null | undefined;
    const result = await run(corpus, "ruby", null, Number.MAX_SAFE_INTEGER, true, true, {
      timeOnly: true,
      callerParams: true,
      onSite(site) {
        if (site.relPath === "member.rb" && site.call.callText === "association(:team)") {
          ({ missBucket } = site.verdict);
        }
      },
    });
    const sites = result.rows
      .filter((row) => row.callText === "association(:team)")
      .toSorted((a, b) => a.relPath.localeCompare(b.relPath));
    expect(
      sites.map((row) => [
        row.relPath,
        row.runnerEdges.map((edge) => [edge.targetSymbolId, edge.edgeKind ?? "exact", edge.confidence ?? 1]),
      ]),
    ).toEqual([
      ["member.rb", []],
      ["migration.rb", [["Migration#association", "exact", 1]]],
    ]);
    expect(missBucket).toBe("externalSkipped");
  } finally {
    rmSync(corpus, { recursive: true, force: true });
  }
});
