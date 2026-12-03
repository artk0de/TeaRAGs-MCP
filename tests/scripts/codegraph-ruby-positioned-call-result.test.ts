import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, it } from "vitest";

import { run } from "../../scripts/codegraph-chain-tally.js";

it("does not borrow a foreign factory file for a record built by an untyped chain (kvh7e)", async () => {
  const corpus = mkdtempSync(join(tmpdir(), "ruby-positioned-call-result-"));
  try {
    writeFileSync(
      join(corpus, "task.rb"),
      `class Task < ApplicationRecord
  has_many :task_changes, class_name: 'Task::Change'
end
class Task::Change < ApplicationRecord
  attr_accessor :modifications
end
`,
    );
    writeFileSync(
      join(corpus, "foreign.rb"),
      `class Foreign
  # @return [Foreign]
  def build(**); self; end
end
`,
    );
    writeFileSync(
      join(corpus, "update.rb"),
      `class Update
  def record_changes(task, actor)
    task_changes = task.task_changes.build(creator: actor, modifications: task.changes)
    if assignees_changed?
      task_changes.modifications[:assignees] = {}
    end
    if tags_changed?
      task_changes.modifications[:tags] = []
    end
  end
  # @param task [Task]
  def typed_changes(task)
    change = task.task_changes.build(modifications: {})
    change.modifications
  end
end
`,
    );
    const result = await run(corpus, "ruby", null, Number.MAX_SAFE_INTEGER, true, true, {
      timeOnly: true,
      callerParams: true,
    });
    const sites = result.rows.filter((row) => row.callText === "task_changes.modifications");
    expect(sites).toHaveLength(2);
    expect(sites.map((row) => row.runnerEdges)).toEqual([[], []]);
    const typed = result.rows.find((row) => row.callText === "change.modifications");
    expect(
      typed?.runnerEdges.map((edge) => [edge.targetSymbolId, edge.edgeKind ?? "exact", edge.confidence ?? 1]),
    ).toEqual([["Task::Change#modifications", "exact", 1]]);
  } finally {
    rmSync(corpus, { recursive: true, force: true });
  }
});

it("preserves the instance column reader after a relation finder with a scope namesake (kvh7e)", async () => {
  const corpus = mkdtempSync(join(tmpdir(), "ruby-finder-call-result-"));
  try {
    mkdirSync(join(corpus, "db"));
    writeFileSync(
      join(corpus, "db/schema.rb"),
      `ActiveRecord::Schema.define do
  create_table "payment_bills" do |t|
    t.boolean "captured"
  end
end
`,
    );
    writeFileSync(
      join(corpus, "models.rb"),
      `class PaymentBill < ApplicationRecord
  scope :captured, -> { where(captured: true) }
end
class Bill < ApplicationRecord
  has_many :payment_bills, class_name: 'PaymentBill'
end
`,
    );
    writeFileSync(
      join(corpus, "processor.rb"),
      `class Processor
  # @param bill [Bill]
  def process_bill!(bill)
    payment_bill_for_revert = bill.payment_bills.find_by(payment: @payment)
    payment_bill_for_revert.update!(captured: false) if payment_bill_for_revert.captured
  end
end
`,
    );
    const result = await run(corpus, "ruby", null, Number.MAX_SAFE_INTEGER, true, true, {
      timeOnly: true,
      callerParams: true,
    });
    const reader = result.rows.find((row) => row.callText === "payment_bill_for_revert.captured");
    expect(
      reader?.runnerEdges.map((edge) => [edge.targetSymbolId, edge.edgeKind ?? "exact", edge.confidence ?? 1]),
    ).toEqual([["PaymentBill#captured", "exact", 1]]);
  } finally {
    rmSync(corpus, { recursive: true, force: true });
  }
});

it("preserves delegated reader files when the chained assignment occurs later (kvh7e)", async () => {
  const corpus = mkdtempSync(join(tmpdir(), "ruby-future-call-result-"));
  try {
    writeFileSync(
      join(corpus, "account.rb"),
      `class Account
  delegate :confirmed?, :approved?, to: :user, prefix: true
  def self.find_remote(name); remote_lookup(name); end
end
`,
    );
    writeFileSync(
      join(corpus, "consumer.rb"),
      `class Resolver
  # @return [Account]
  def call; Account.new; end
end
class Consumer
  def deliver(name)
    mentioned_account = Account.find_remote(name)
    return unless mentioned_account.user_confirmed? && mentioned_account.user_approved?
    mentioned_account = Resolver.new.call
  end
end
`,
    );
    const result = await run(corpus, "ruby", null, Number.MAX_SAFE_INTEGER, true, true, {
      timeOnly: true,
      callerParams: true,
    });
    for (const member of ["user_confirmed?", "user_approved?"]) {
      const row = result.rows.find((candidate) => candidate.callText === `mentioned_account.${member}`);
      expect(
        row?.runnerEdges.map((edge) => [
          edge.targetRelPath,
          edge.targetSymbolId,
          edge.edgeKind ?? "exact",
          edge.confidence ?? 1,
        ]),
      ).toEqual([["account.rb", null, "exact", 1]]);
    }
  } finally {
    rmSync(corpus, { recursive: true, force: true });
  }
});
