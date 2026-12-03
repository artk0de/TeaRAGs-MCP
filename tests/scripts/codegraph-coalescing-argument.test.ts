import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { run } from "../../scripts/codegraph-chain-tally.js";
import { typeOfReceiver } from "../../src/core/domains/language/ruby/resolver/strategies/type-propagation.js";

const fixture = (writes: string, roleType = "Role", otherType = "Billing::LedgerAccount") => `
module Role; end
class User; end
class Staff < ApplicationRecord
  include Role
  belongs_to :ledger_account, class_name: 'Billing::LedgerAccount'
end
class Manager < ApplicationRecord
  include Role
  belongs_to :ledger_account, class_name: '${otherType}'
end
class Billing::Firm < ApplicationRecord
  belongs_to :ledger_account, class_name: 'Billing::LedgerAccount'
end
class Billing::LedgerAccount < ApplicationRecord
  has_many :aliases, class_name: 'Billing::Alias'
end
class Billing::Alias < ApplicationRecord; end
class OtherAccount < ApplicationRecord; end
module Entry
  def self.call(*args, **kwargs); new(*args, **kwargs).call; end
  def call; perform; end
end
class UpdateAlias
  include Entry
  def initialize(user, actor, account, params)
    @user = user
    @actor = actor
    @account = account
    @params = params
  end
  def perform
    @account.aliases.build(campaign: @actor.campaign)
  end
end
class Exporter
  def build; :csv; end
end
class HttpClient
  def self.build; :request; end
end
class Controller
  # @return [${roleType}]
  def current_actor; opaque; end
  # @return [User]
  def current_user; opaque; end
  def update(params)
    ${writes}
    UpdateAlias.call(current_user, current_actor, account, params)
  end
end
`;
const first = "account = current_actor.ledger_account";
const second = "account ||= Billing::Firm.from(current_firm).ledger_account";

async function inspect(writes: string, roleType?: string, otherType?: string, extra = "") {
  const corpus = mkdtempSync(join(tmpdir(), "coalescing-argument-"));
  let fieldType: unknown;
  let bucket: string | undefined;
  try {
    writeFileSync(join(corpus, "Gemfile"), 'gem "rails"\n');
    writeFileSync(join(corpus, "fixture.rb"), fixture(writes, roleType, otherType) + extra);
    const result = await run(corpus, "ruby", null, Number.MAX_SAFE_INTEGER, true, true, {
      timeOnly: true,
      callerParams: true,
      onSite: ({ call, ctx, verdict }) => {
        if (call.callText === "@account.aliases.build(campaign: @actor.campaign)") {
          fieldType = typeOfReceiver("@account", call.startLine, ctx) ?? null;
          bucket = verdict.missBucket;
        }
      },
    });
    const row = result.rows.find(
      (candidate) => candidate.callText === "@account.aliases.build(campaign: @actor.campaign)",
    );
    expect(row).toBeDefined();
    return {
      fieldType,
      bucket,
      edges: row!.runnerEdges.map((edge) => ({
        target: edge.targetSymbolId,
        kind: edge.edgeKind ?? "exact",
        confidence: edge.confidence ?? 1,
      })),
    };
  } finally {
    rmSync(corpus, { recursive: true, force: true });
  }
}

describe("1r591: coalescing association results type a service constructor argument", () => {
  it("the controller's two agreeing writes type the ivar and book association build as framework", async () => {
    expect(await inspect(`${first}\n    ${second}`)).toEqual({
      fieldType: { form: "instance", name: "Billing::LedgerAccount" },
      bucket: "externalSkipped",
      edges: [],
    });
  });

  it("an unrelated namespace's member cannot spoil owner-bound agreement", async () => {
    expect(
      await inspect(
        `${first}\n    ${second}`,
        undefined,
        undefined,
        `
class Outside::Holder
  # @return [OtherAccount]
  def ledger_account; opaque; end
end
`,
      ),
    ).toEqual({
      fieldType: { form: "instance", name: "Billing::LedgerAccount" },
      bucket: "externalSkipped",
      edges: [],
    });
  });

  it.each([
    ["unknown caller", `${first}\n    ${second}`, "Unknown", undefined],
    ["disagreed includers", `${first}\n    ${second}`, "Role", "OtherAccount"],
    ["different coalescing result", `${first}\n    account ||= OtherAccount.new`, undefined, undefined],
    ["unknown coalescing result", `${first}\n    account ||= unknown_result`, undefined, undefined],
    ["conditional initial write", `${first} if enabled?\n    ${second}`, undefined, undefined],
    ["later unknown overwrite", `${first}\n    ${second}\n    account = unknown_result`, undefined, undefined],
    ["an intervening unknown write", `${first}\n    account = unknown_result\n    ${second}`, undefined, undefined],
  ])("%s supplies no constructor fact", async (_name, writes, roleType, otherType) => {
    const result = await inspect(writes, roleType, otherType);
    expect(result.fieldType).toBeNull();
    expect(result.edges).toEqual([
      { target: "Exporter#build", kind: "dynamic", confidence: 0.25 },
      { target: "HttpClient.build", kind: "dynamic", confidence: 0.25 },
    ]);
  });
});

describe("1r591: a coalescing RHS alone does not own the relation terminal", () => {
  it.each([
    ["||=", false],
    ["=", true],
  ] as const)("%s retains conditional versus replacing assignment semantics", async (operator, framework) => {
    const corpus = mkdtempSync(join(tmpdir(), "coalescing-terminal-"));
    try {
      writeFileSync(join(corpus, "Gemfile"), 'gem "rails"\ngem "ransack"\n');
      writeFileSync(
        join(corpus, "fixture.rb"),
        `
class Message < ApplicationRecord
  scope :active, -> { where(active: true) }
end
module Query
  def self.index(user)
    records = Message.where(user: user).active
    records.joins(:owner).merge(Message.all)
  end
end
class FlatFacts
  # @return [Result]
  def result; opaque; end
end
class First
  def ids; end
end
class Second
  def ids; end
end
class Reader
  def run
    records = unknown.fetch
    records ${operator} Query.index(user).ransack(params).result
    records.ids
  end
end
`,
      );
      const result = await run(corpus, "ruby", null, Number.MAX_SAFE_INTEGER, true, true, {
        timeOnly: true,
        callerParams: true,
      });
      const row = result.rows.find((site) => site.callText === "records.ids")!;
      expect(
        row.runnerEdges.map((edge) => ({
          target: edge.targetSymbolId,
          kind: edge.edgeKind,
          confidence: edge.confidence,
        })),
      ).toEqual(
        framework
          ? []
          : [
              { target: "First#ids", kind: "dynamic", confidence: 0.25 },
              { target: "Second#ids", kind: "dynamic", confidence: 0.25 },
            ],
      );
    } finally {
      rmSync(corpus, { recursive: true, force: true });
    }
  });
});

it("1r591: the existing bound-call reader does not mistake a coalescing RHS for its ordinary write", async () => {
  const corpus = mkdtempSync(join(tmpdir(), "coalescing-bound-reader-"));
  try {
    writeFileSync(
      join(corpus, "fixture.rb"),
      `
class First
  def render; end
end
class Second
  def render; end
end
class Host
  # @return [First]
  def fetch; opaque; end
end
class Alternative
  # @return [Second]
  def fetch; opaque; end
end
class Consumer
  def run
    host = Host.new
    alternative = Alternative.new
    result = host.fetch
    result ||= alternative.fetch
    result.render
  end
end
`,
    );
    const result = await run(corpus, "ruby", null, Number.MAX_SAFE_INTEGER, true, true, {
      timeOnly: true,
      callerParams: true,
    });
    const row = result.rows.find((site) => site.callText === "result.render")!;
    expect(
      row.runnerEdges.map((edge) => ({
        target: edge.targetSymbolId,
        kind: edge.edgeKind ?? "exact",
        confidence: edge.confidence ?? 1,
      })),
    ).toEqual([{ target: "First#render", kind: "exact", confidence: 1 }]);
  } finally {
    rmSync(corpus, { recursive: true, force: true });
  }
});
