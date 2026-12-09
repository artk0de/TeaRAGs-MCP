import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { run, type TallySite } from "../../scripts/codegraph-chain-tally.js";
import { boundCallReturnType } from "../../src/core/domains/language/ruby/resolver/strategies/type-propagation.js";

describe("single-record readers over scoped associations (m99j1.2.4)", () => {
  let corpus: string;
  let rows: Awaited<ReturnType<typeof run>>["rows"];
  const sites = new Map<string, TallySite>();
  const write = (rel: string, code: string) => {
    const target = join(corpus, rel);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, code);
  };
  beforeAll(async () => {
    corpus = mkdtempSync(join(tmpdir(), "assoc-single-readers-"));
    write(
      "app/models/application_record.rb",
      `class ApplicationRecord < ActiveRecord::Base
  self.abstract_class = true
end
`,
    );
    write(
      "app/models/library/shelf.rb",
      `module Library
  class Shelf < ApplicationRecord
    belongs_to :member
    scope :open_to_members, -> { where(open: true) }
    scope :visible, -> { where(hidden: false) }

    def label
      name
    end
  end
end
`,
    );
    write(
      "app/models/note.rb",
      `class Note < ApplicationRecord
  belongs_to :member
  scope :recent, -> { order(created_at: :desc) }

  def body_text
    body
  end
end
`,
    );
    write(
      "app/models/profile.rb",
      `class Profile < ApplicationRecord
  belongs_to :member

  def headline
    title
  end
end
`,
    );
    write(
      "app/models/member.rb",
      `class Member < ApplicationRecord
  has_many :shelves, class_name: 'Library::Shelf'
  has_many :notes
  has_many :active_notes, -> { where(active: true) }, class_name: 'Note'
  has_many :rooted_notes, class_name: '::Note'
  has_one :profile

  def open_to_members
    shelves.open_to_members.first
  end

  def visible_shelf
    shelves.open_to_members.visible.last
  end

  def keyed_shelf(name)
    shelves.where(name: name).find_by(kind: 'main')
  end

  def recent_note
    notes.recent.take
  end

  def latest_active_note
    active_notes.recent.first
  end

  def rooted_recent_note(id)
    rooted_notes.recent.find(id)
  end

  def profile_first
    profile.recent.first
  end

  def array_first
    list = [Note.new]
    list.first
  end

  def untyped_first
    something_else.recent.first
  end

  def counted_notes
    notes.recent.first(2)
  end

  def self_rooted_note
    self.notes.recent.last
  end

  def unknown_hop_note
    notes.undeclared_filter.first
  end

  def looping_note
    looping_note.recent.first
  end
end

class VipMember < Member
end
`,
    );
    write(
      "app/services/library/shelves/resolve_open.rb",
      `module Library
  module Shelves
    class ResolveOpen
      def initialize(member_id)
        @member = Member.find(member_id)
      end

      def call
        shelf = @member.open_to_members
        shelf.label
        visible = @member.visible_shelf
        visible.label
        keyed = @member.keyed_shelf('x')
        keyed.label
        recent = @member.recent_note
        recent.body_text
        active = @member.latest_active_note
        active.body_text
        rooted = @member.rooted_recent_note(1)
        rooted.body_text
        from_profile = @member.profile_first
        from_profile.headline
        from_array = @member.array_first
        from_array.body_text
        untyped = @member.untyped_first
        untyped.body_text
        counted = @member.counted_notes
        counted.body_text
        self_rooted = @member.self_rooted_note
        self_rooted.body_text
        unknown_hop = @member.unknown_hop_note
        unknown_hop.body_text
        looping = @member.looping_note
        looping.body_text
        inherited = VipMember.find(1).open_to_members
        inherited.label
      end
    end
  end
end
`,
    );
    ({ rows } = await run(corpus, "ruby", null, Number.MAX_SAFE_INTEGER, true, true, {
      timeOnly: true,
      callerParams: true,
      onSite: (site) => {
        sites.set(site.call.callText, site);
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
  const receiverType = (binding: string, call: string) => {
    const site = sites.get(call);
    if (site === undefined) throw new Error(`no site ${call}`);
    return boundCallReturnType(binding, site.ctx, site.call);
  };

  it("types a has_many wrapper whose tail runs a scope of the element class before `.first`", () => {
    expect(receiverType("shelf", "shelf.label")).toEqual({ form: "instance", name: "Library::Shelf" });
    expect(exact("shelf.label")).toEqual(["Library::Shelf#label"]);
  });
  it("follows a chain of element-class scopes before `.last`", () => {
    expect(exact("visible.label")).toEqual(["Library::Shelf#label"]);
  });
  it("follows query vocabulary before a keyed reader", () => {
    expect(exact("keyed.label")).toEqual(["Library::Shelf#label"]);
  });
  it("types a direct has_many scoped through `.take`", () => {
    expect(exact("recent.body_text")).toEqual(["Note#body_text"]);
  });
  it("types a lambda-scoped has_many with class_name", () => {
    expect(exact("active.body_text")).toEqual(["Note#body_text"]);
  });
  it("types a rooted class_name association through `.find(id)`", () => {
    expect(exact("rooted.body_text")).toEqual(["Note#body_text"]);
  });
  it("publishes nothing for a has_one reader, an Array local, a non-association receiver or a counted reader", () => {
    expect(receiverType("from_profile", "from_profile.headline")).toBeUndefined();
    expect(receiverType("from_array", "from_array.body_text")).toBeUndefined();
    expect(receiverType("untyped", "untyped.body_text")).toBeUndefined();
    expect(receiverType("counted", "counted.body_text")).toBeUndefined();
  });
  it("types a `self.`-rooted chain and an inherited wrapper", () => {
    expect(exact("self_rooted.body_text")).toEqual(["Note#body_text"]);
    expect(exact("inherited.label")).toEqual(["Library::Shelf#label"]);
  });
  it("answers nothing for a hop no fact types or a wrapper reaching itself", () => {
    expect(receiverType("unknown_hop", "unknown_hop.body_text")).toBeUndefined();
    expect(receiverType("looping", "looping.body_text")).toBeUndefined();
  });
});
