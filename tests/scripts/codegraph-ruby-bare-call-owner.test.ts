import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, it } from "vitest";

import { run } from "../../scripts/codegraph-chain-tally.js";

it("resolves private bare helpers inside a synthetic DSL child chunk and its enclosing method (1uqa8)", async () => {
  const corpus = mkdtempSync(join(tmpdir(), "ruby-bare-call-owner-"));
  try {
    writeFileSync(
      join(corpus, "fixture.rb"),
      `module Inbox; end
class Inbox::Cleanup
  private
  def remove_in_batches
    deadline = monotonic_now + option(:delete_time_budget)
    while monotonic_now < deadline
      break
    end
  end

  def monotonic_now; Process.clock_gettime(Process::CLOCK_MONOTONIC); end
  def option(name); 1; end
end

class Backfill
  def monotonic_now; 1; end
end

class Keyring
  def self.monotonic_now; 0; end
end
`,
    );
    const result = await run(corpus, "ruby", null, Number.MAX_SAFE_INTEGER, true, true, {
      timeOnly: true,
      callerParams: true,
    });
    const sites = result.rows.filter((row) => row.callText === "monotonic_now");
    expect(
      sites
        .toSorted((a, b) => a.startLine - b.startLine)
        .map((site) => ({
          line: site.startLine,
          edges: site.runnerEdges.map((edge) => ({
            target: edge.targetSymbolId,
            kind: edge.edgeKind ?? "exact",
            confidence: edge.confidence ?? 1,
          })),
        })),
    ).toEqual([
      { line: 5, edges: [{ target: "Inbox::Cleanup#monotonic_now", kind: "exact", confidence: 1 }] },
      { line: 6, edges: [{ target: "Inbox::Cleanup#monotonic_now", kind: "exact", confidence: 1 }] },
    ]);
  } finally {
    rmSync(corpus, { recursive: true, force: true });
  }
});
