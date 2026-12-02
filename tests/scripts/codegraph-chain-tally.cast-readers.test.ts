import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { run, type TallySite } from "../../scripts/codegraph-chain-tally.js";
import type { CallContext } from "../../src/core/contracts/types/codegraph.js";
import { boundCallReturnType } from "../../src/core/domains/language/ruby/resolver/strategies/type-propagation.js";

describe("cast-only owner-keyed readers (m99j1.2.7)", () => {
  let corpus: string;
  let rows: Awaited<ReturnType<typeof run>>["rows"];
  let context: CallContext;
  let untypedSite: TallySite;
  let foreignSite: TallySite;
  const write = (rel: string, code: string) => {
    const target = join(corpus, rel);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, code);
  };
  beforeAll(async () => {
    corpus = mkdtempSync(join(tmpdir(), "f1-cast-reader-"));
    write(
      "app/models/schema/field.rb",
      `class Schema::Field
  include StoreModel::Model
  attribute :kind, :string
end
`,
    );
    write(
      "app/models/other/field.rb",
      `class Other::Field
  include StoreModel::Model
  attribute :kind, :string
end
`,
    );
    write(
      "app/models/work/mapping.rb",
      `class Work::Mapping::Entry
  attribute :record_field, Schema::Field.to_type
end
class Work::AlternateMapping
  attribute :record_field, Schema::Field.to_type
end
class Other::Mapping
  attribute :record_field, Other::Field.to_type
  attribute :foreign_field, Schema::Field.to_type
end
class Work::Broken::First
  attribute :payload, Schema::Field.to_type
end
class Work::Broken::Second
  attribute :payload, Other::Field.to_type
end
`,
    );
    write(
      "app/models/scope/options.rb",
      `class Scope::Options
  def merge(other)
    self
  end
end
class Other::Options
  def merge(other)
    nil
  end
end
class Work::BodyReader
  def options
    @options ||= Scope::Options.new
  end
end
class Work::IvarReader
  attr_reader :options
  def initialize
    @options = Scope::Options.new
  end
end
`,
    );
    write(
      "app/services/work/checks/run.rb",
      `class Work::Checks::Run
  def perform(fields, source)
    fields.each do |field|
      value = field.record_field
      value.kind
    end
    untyped_value = source.options
    untyped_value.merge({})
  end
end
class Work::Broken::Check
  def perform(source)
    data = source.payload
    data.kind
    own = Work::Broken::First.new.payload
    own.kind
  end
end
class Remote::Check
  def perform(source)
    foreign_value = source.foreign_field
    foreign_value.kind
  end
end
`,
    );
    ({ rows } = await run(corpus, "ruby", null, Number.MAX_SAFE_INTEGER, true, true, {
      timeOnly: true,
      callerParams: true,
      onSite: (site) => {
        if (site.call.callText === "value.kind") context = site.ctx;
        if (site.call.callText === "untyped_value.merge({})") untypedSite = site;
        if (site.call.callText === "foreign_value.kind") foreignSite = site;
      },
    }));
  }, 60_000);
  afterAll(() => {
    rmSync(corpus, { recursive: true, force: true });
  });
  const exact = (call: string) =>
    rows
      .find((row) => row.callText === call)
      ?.runnerEdges.filter((edge) => (edge.edgeKind ?? "exact") === "exact")
      .map((edge) => edge.targetSymbolId);

  it("reads only the agreed casts in the nearest namespace, despite foreign namespace casts", () => {
    expect(exact("value.kind")).toEqual(["Schema::Field#kind"]);
  });
  it("refuses disagreement at the nearest namespace", () => {
    expect(exact("data.kind")).toEqual([]);
  });
  it("preserves a known receiver's own fact despite disagreement elsewhere", () => {
    expect(exact("own.kind")).toEqual(["Schema::Field#kind"]);
  });
  it("never turns body-inferred or attr_reader options into a bare cast answer", () => {
    expect(boundCallReturnType("untyped_value", untypedSite.ctx, untypedSite.call)).toBeUndefined();
    expect(context.structuredReturnTypes?.["Work::BodyReader#options"]).toEqual({
      form: "instance",
      name: "Scope::Options",
    });
    expect(context.structuredReturnTypes?.["Work::IvarReader#options"]).toEqual({
      form: "instance",
      name: "Scope::Options",
    });
  });
  it("does not borrow a globally agreed cast from an unrelated owner namespace", () => {
    expect(boundCallReturnType("foreign_value", foreignSite.ctx, foreignSite.call)).toBeUndefined();
  });
});
