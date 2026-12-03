import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, it } from "vitest";

import { run } from "../../scripts/codegraph-chain-tally.js";

it("keeps external iterator elements separate from the enclosing model for symbol-to-proc (jg1w3)", async () => {
  const corpus = mkdtempSync(join(tmpdir(), "ruby-block-pass-source-"));
  try {
    writeFileSync(
      join(corpus, "model.rb"),
      `class ParentModel
  def name; :model_name; end
  def to_s; "model"; end
end
class Business < ParentModel
  TIMEZONES = Timezones::Zone.all.map(&:name)
  ALLOWED_ACTORS = [AuditEntry]
  validates :locale, inclusion: { in: International.available_locales.map(&:to_s) }
  validates :actor_type, inclusion: { in: ALLOWED_ACTORS.map(&:db_name) }
end
`,
    );
    writeFileSync(
      join(corpus, "audit.rb"),
      `class AuditEntry
  def report_code; "project-entry"; end
  def self.db_name; "project-entry"; end
end
class Auditor
  def run; [AuditEntry.new].map(&:report_code); end
end
`,
    );
    const buckets = new Map<string, string | null | undefined>();
    const result = await run(corpus, "ruby", null, Number.MAX_SAFE_INTEGER, true, true, {
      timeOnly: true,
      callerParams: true,
      onSite(site) {
        if (site.relPath === "model.rb") buckets.set(site.call.callText, site.verdict.missBucket);
      },
    });
    expect(
      ["&:name", "&:to_s"].map((callback) => ({
        callback,
        edges: result.rows.find((site) => site.callText === callback)?.runnerEdges,
        bucket: buckets.get(callback),
      })),
    ).toEqual([
      { callback: "&:name", edges: [], bucket: "externalSkipped" },
      { callback: "&:to_s", edges: [], bucket: "externalSkipped" },
    ]);
    const project = result.rows.find((site) => site.callText === "&:report_code");
    expect(
      project?.runnerEdges.map((edge) => [edge.targetSymbolId, edge.edgeKind ?? "exact", edge.confidence ?? 1]),
    ).toEqual([["AuditEntry#report_code", "exact", 1]]);
    const allowedActors = result.rows.find((site) => site.callText === "&:db_name");
    expect(
      allowedActors?.runnerEdges.map((edge) => [edge.targetSymbolId, edge.edgeKind ?? "exact", edge.confidence ?? 1]),
    ).toEqual([["AuditEntry.db_name", "exact", 1]]);
  } finally {
    rmSync(corpus, { recursive: true, force: true });
  }
});
