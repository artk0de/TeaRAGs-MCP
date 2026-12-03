import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { run } from "../../scripts/codegraph-chain-tally.js";

const relationFixture = (body: string) => `
class Message < ApplicationRecord
  scope :active, -> { where(active: true) }
end
module Query
  def self.index(user)
    records = Message.where(user: user).active
    records = records.where(enabled: true) if user
    records.joins(:owner).merge(Message.all)
  end
end
module SmsQuery
  def self.current_actor_threads(scope, user)
    scope.preload(:sender).joins(:messages, :accounts).where(deleted_at: nil).merge(Message.all)
  end
end
class FlatFacts
  # @return [Result]
  def result; opaque; end
end
class NotificationsController
  def ids; []; end
end
class Schedule
  def self.ids; []; end
end
class Contracts::Result::Data
  def ids; []; end
end
class Consumer
  def run(user, params)
    ${body}
  end
end
`;

async function relationEdges(body: string, call: string, gems = 'gem "rails"\ngem "ransack"\n', extra = "") {
  const corpus = mkdtempSync(join(tmpdir(), "chain-tally-relation-assignment-"));
  try {
    writeFileSync(join(corpus, "Gemfile"), gems);
    writeFileSync(join(corpus, "fixture.rb"), relationFixture(body) + extra);
    const harness = await run(corpus, "ruby", null, Number.MAX_SAFE_INTEGER, true, true, {
      timeOnly: true,
      callerParams: true,
    });
    const row = harness.rows.find((candidate) => candidate.callText === call);
    expect(row).toBeDefined();
    return row!.runnerEdges
      .map((edge) => ({
        kind: edge.edgeKind ?? (edge.targetSymbolId === null ? "file-only" : "exact"),
        target: edge.targetSymbolId,
        confidence: edge.confidence ?? 1,
      }))
      .sort((a, b) => a.target!.localeCompare(b.target!));
  } finally {
    rmSync(corpus, { recursive: true, force: true });
  }
}
const idsFan = ["Contracts::Result::Data#ids", "NotificationsController#ids", "Schedule.ids"].map((target) => ({
  kind: "dynamic",
  target,
  confidence: 1 / 6,
}));

describe("x092p: query search result assignments retain model-less relation ownership", () => {
  it.each([
    [
      "chat archive",
      "threads",
      "Query.index(user).lazy_preload(:client).active.ransack(params).result(distinct: true)",
    ],
    ["chat assign", "threads", "Query.index(user).lazy_preload(:client).ransack(params).result(distinct: true)"],
    ["chat destroy", "info_requests", "Query.index(user).lazy_preload(:client).ransack(params).result(distinct: true)"],
    [
      "chat mark as read",
      "threads",
      "Query.index(user).lazy_preload(:client).unread_by_fm.ransack(params).result(distinct: true)",
    ],
    [
      "chat mark as unread",
      "threads",
      "Query.index(user).lazy_preload(:client).read_by_fm.ransack(params).result(distinct: true)",
    ],
    [
      "chat unarchive",
      "threads",
      "Query.index(user).lazy_preload(:client).archived.ransack(params).result(distinct: true)",
    ],
    ["chat unassign", "threads", "Query.index(user).lazy_preload(:client).ransack(params).result(distinct: true)"],
    ["SMS assign", "sms_threads", "SmsQuery.current_actor_threads(@scope, user).ransack(params).result"],
    ["SMS unassign", "sms_threads", "SmsQuery.current_actor_threads(@scope, user).ransack(params).result"],
  ])("%s ids has no project namesake edge", async (name, local, chain) => {
    const read =
      name === "chat destroy"
        ? `transaction do\n${local}.distinct(false).mark_collection_as_deleted\n${local}.ids\nend`
        : `${local}.ids`;
    expect(await relationEdges(`${local} = ${chain}\n${read}`, `${local}.ids`)).toEqual([]);
  });
  it("a missing search gem leaves the opaque result fan intact", async () => {
    expect(
      await relationEdges(
        "threads = Query.index(user).ransack(params).result\nthreads.ids",
        "threads.ids",
        'gem "rails"\n',
      ),
    ).toEqual(idsFan);
  });
  it("inactive Rails vocabulary leaves the opaque result fan intact", async () => {
    expect(
      await relationEdges(
        "threads = Query.index(user).ransack(params).result\nthreads.ids",
        "threads.ids",
        'gem "ransack"\n',
      ),
    ).toEqual(idsFan);
  });
  it("a project declaration of the builder keeps an unknown receiver untyped", async () => {
    expect(
      await relationEdges(
        "threads = Query.index(user).ransack(params).result\nthreads.ids",
        "threads.ids",
        undefined,
        "class CustomSearch; def ransack(params); opaque; end; end\n",
      ),
    ).toEqual(idsFan);
  });
  it("an unknown method after the relation builder does not inherit relation ownership", async () => {
    expect(
      await relationEdges("threads = Query.index(user).ransack(params).result.opaque\nthreads.ids", "threads.ids"),
    ).toEqual(idsFan);
  });
  it("a later unknown assignment invalidates the earlier search result", async () => {
    expect(
      await relationEdges(
        "threads = Query.index(user).ransack(params).result\nthreads = arbitrary\nthreads.ids",
        "threads.ids",
      ),
    ).toEqual(idsFan);
  });
  it("a conditional search assignment does not type a read after the branch", async () => {
    expect(
      await relationEdges(
        "threads = arbitrary\nif user\nthreads = Query.index(user).ransack(params).result\nend\nthreads.ids",
        "threads.ids",
      ),
    ).toEqual(idsFan);
  });
  it("a declared project search result retains its existing project answer", async () => {
    const extra = `
class ProjectQuery
  # @return [ProjectSearch]
  def self.ransack(params); opaque; end
end
class ProjectSearch
  # @return [ProjectResult]
  def result; opaque; end
end
class ProjectResult
  def ids; []; end
end
`;
    expect(
      await relationEdges(
        "threads = ProjectQuery.ransack(params).result\nthreads.ids",
        "threads.ids",
        undefined,
        extra,
      ),
    ).toEqual([{ kind: "file-only", target: null, confidence: 1 }]);
  });
  it("a known non-relation receiver does not acquire framework ownership", async () => {
    const extra = `
class OrdinaryQuery; end
class TypedConsumer
  # @param query [OrdinaryQuery]
  def run(query, params)
    typed_threads = query.ransack(params).result
    typed_threads.ids
  end
end
`;
    expect(await relationEdges("nil", "typed_threads.ids", undefined, extra)).toEqual(idsFan);
  });
});

it("x092p: an unrelated AR class override does not hide the query relation", async () => {
  const extra = `class OtherModel < ApplicationRecord; def self.ransack(params); super; end; end`;
  expect(
    await relationEdges(
      "threads = Query.index(user).ransack(params).result\nthreads.ids",
      "threads.ids",
      undefined,
      extra,
    ),
  ).toEqual([]);
});

it("x092p: a shadowing block parameter does not inherit the outer relation", async () => {
  expect(
    await relationEdges(
      "threads = Query.index(user).ransack(params).result\nunknown.each do |threads|\nthreads.ids\nend",
      "threads.ids",
    ),
  ).toEqual(idsFan);
});

it("x092p: a later block write prevents treating an outer relation as immutable", async () => {
  expect(
    await relationEdges(
      "threads = Query.index(user).ransack(params).result\ntransaction do\nthreads = arbitrary\nthreads.ids\nend",
      "threads.ids",
    ),
  ).toEqual(idsFan);
});

it("x092p: weak model-less collection facts do not replace existing organizer readers", async () => {
  const extra = `
class ApplicationExporter
  # @return [ActiveRecord::Relation]
  def collection; opaque; end
end
class Organizer
  def answers; []; end
  def organizer_template_version; opaque; end
  def section_copies; []; end
end
module OrganizerHelpers
  def self.group(organizer)
    organizer.organizer_template_version
    organizer.section_copies
  end
end
class Exporter < ApplicationExporter
  def export
    organizer = collection
    organizer.answers
    OrganizerHelpers.group(organizer)
  end
end
`;
  expect(await relationEdges("nil", "organizer.answers", undefined, extra)).toEqual([
    { kind: "exact", target: "Organizer#answers", confidence: 1 },
  ]);
  expect(await relationEdges("nil", "organizer.organizer_template_version", undefined, extra)).toEqual([
    { kind: "exact", target: "Organizer#organizer_template_version", confidence: 1 },
  ]);
  expect(await relationEdges("nil", "organizer.section_copies", undefined, extra)).toEqual([
    { kind: "exact", target: "Organizer#section_copies", confidence: 1 },
  ]);
});

it("x092p: a future destructuring write prevents typing a deferred block capture", async () => {
  expect(
    await relationEdges(
      "threads = Query.index(user).ransack(params).result\ndefer do\nthreads.ids\nend\nthreads, other = arbitrary",
      "threads.ids",
    ),
  ).toEqual(idsFan);
});

it("x092p: an active free-rate uniqueness relation keeps framework exists? ownership", async () => {
  const extra = `
class Billing::Group < ApplicationRecord
  scope :active, -> { where(active: true) }
  scope :free_rate, -> { where(free: true) }
  def uniqueness
    return unless active && free
    others = self.class.active.free_rate.where(rate: rate).where.not(id: id)
    errors.add(:rate, :taken) if others.exists?
  end
  def unknown_collection(collection)
    collection.exists?
  end
end
class Seed::Admin; def self.exists?; true; end; end
class Seed::Editor; def self.exists?; true; end; end
`;
  expect(await relationEdges("nil", "others.exists?", undefined, extra)).toEqual([]);
  expect(await relationEdges("nil", "collection.exists?", undefined, extra)).toEqual([
    { kind: "dynamic", target: "Seed::Admin.exists?", confidence: 0.25 },
    { kind: "dynamic", target: "Seed::Editor.exists?", confidence: 0.25 },
  ]);
});
