import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, it } from "vitest";

import { run } from "../../scripts/codegraph-chain-tally.js";

it("dispatches only rescued types that inherit the project's message accessor (m99j1)", async () => {
  const corpus = mkdtempSync(join(tmpdir(), "ruby-rescue-accessor-"));
  try {
    writeFileSync(
      join(corpus, "gateway.rb"),
      `module Integration; end
class Integration::Gateway
  class ServiceError < StandardError
    attr_accessor :message
  end
  class Missing < ServiceError; end
  class ApiError < ServiceError; end
  class Quota < ServiceError; end
  class LocalMissing < StandardError; end
  class Throttled < StandardError; end
  class Timeout < StandardError; end
end
`,
    );
    writeFileSync(
      join(corpus, "controller.rb"),
      `class Worker
  def perform
    Integration::Gateway.read
  rescue Integration::Gateway::Missing, Integration::Gateway::LocalMissing => error
    handle(error.message)
  rescue Integration::Gateway::Throttled => error
    handle(error.message)
  rescue Integration::Gateway::ApiError, Integration::Gateway::Quota, Integration::Gateway::Timeout => error
    handle(error.message)
  rescue AuthToken::DecodeError => error
    handle(error.message)
  end
end
`,
    );
    const result = await run(corpus, "ruby", null, Number.MAX_SAFE_INTEGER, true, true, {
      timeOnly: true,
      callerParams: true,
    });
    const sites = result.rows
      .filter((row) => row.callText === "error.message")
      .toSorted((a, b) => a.startLine - b.startLine);
    expect(
      sites.map((row) => [
        row.startLine,
        row.runnerEdges.map((edge) => [edge.targetSymbolId, edge.edgeKind ?? "exact", edge.confidence ?? 1]),
      ]),
    ).toEqual([
      [5, [["Integration::Gateway::ServiceError#message", "cone", 1 / 2]]],
      [7, []],
      [9, [["Integration::Gateway::ServiceError#message", "cone", 2 / 3]]],
      [11, []],
    ]);
  } finally {
    rmSync(corpus, { recursive: true, force: true });
  }
});
