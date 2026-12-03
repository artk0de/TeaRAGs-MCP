import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { run } from "../../scripts/codegraph-chain-tally.js";

async function edges(source: string, call: string) {
  const corpus = mkdtempSync(join(tmpdir(), "single-host-concern-"));
  try {
    writeFileSync(join(corpus, "fixture.rb"), source);
    const result = await run(corpus, "ruby", null, Number.MAX_SAFE_INTEGER, true, true, {
      timeOnly: true,
      callerParams: true,
    });
    const row = result.rows.find((candidate) => candidate.callText === call);
    expect(row).toBeDefined();
    return row!.runnerEdges.map((edge) => ({
      target: edge.targetSymbolId,
      kind: edge.edgeKind ?? "exact",
      confidence: edge.confidence ?? 1,
    }));
  } finally {
    rmSync(corpus, { recursive: true, force: true });
  }
}

const exact = (target: string) => [{ target, kind: "exact", confidence: 1 }];

describe("spei3: single include host reads are not dispatch hooks", () => {
  it("process collection: a constructor-typed ivar keeps Suspensions#suspended?", async () => {
    expect(
      await edges(
        `
module Profile::Suspensions
  def suspended?
    suspended_at.present? && !instance_actor?
  end
end
class Profile
  include Profile::Suspensions
  def instance_actor?; false; end
end
class Collection
  def initialize(account); @account = account; end
  def process; @account.suspended?; end
end
Collection.new(Profile.new)
`,
        "@account.suspended?",
      ),
    ).toEqual(exact("Profile::Suspensions#suspended?"));
  });

  it("cache hydrator: a typed local keeps InteractionPolicy#feature_policy_for_account", async () => {
    expect(
      await edges(
        `
module Profile::InteractionPolicy
  def feature_policy_for_account(other)
    return :denied if other.nil? || local?
    return :automatic if local?
    :manual
  end
end
class Profile
  include Profile::InteractionPolicy
  def local?; true; end
end
class Hydrator
  def run(account)
    stale_account = Profile.new
    stale_account.feature_policy_for_account(account)
  end
end
`,
        "stale_account.feature_policy_for_account(account)",
      ),
    ).toEqual(exact("Profile::InteractionPolicy#feature_policy_for_account"));
  });

  it.each(["perform", "self.perform", "return perform", "(perform)"])(
    "single-includer delegation survives: %s",
    async (body) => {
      expect(
        await edges(
          `
module Entry
  def call; ${body}; end
end
class Create
  include Entry
  def perform; :done; end
end
class Caller
  def run
    service = Create.new
    service.call
  end
end
`,
          "service.call",
        ),
      ).toEqual(exact("Create#perform"));
    },
  );

  it.each(["inheritance", "multiple includers"])("retains non-pure dispatch through %s", async (channel) => {
    expect(
      await edges(
        `
${channel === "inheritance" ? "class" : "module"} Entry
  def call
    audit
    perform
  end
end
class Create ${channel === "inheritance" ? "< Entry" : ""}
  ${channel === "inheritance" ? "" : "include Entry"}
  def perform; :done; end
end
${channel === "inheritance" ? "" : "class Refresh; include Entry; def perform; :refreshed; end; end"}
class Caller
  def run
    service = Create.new
    service.call
  end
end
`,
        "service.call",
      ),
    ).toEqual(exact("Create#perform"));
  });

  it("an unrelated non-includer does not supply a hook", async () => {
    expect(
      await edges(
        `
module Concern
  def ready?; !enabled?; end
end
class Host; include Concern; end
class Outside
  def enabled?; true; end
end
class Caller
  def run
    host = Host.new
    host.ready?
  end
end
`,
        "host.ready?",
      ),
    ).toEqual(exact("Concern#ready?"));
  });
});
