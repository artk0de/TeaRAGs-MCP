/**
 * G1a — ActiveRecord association / scope return-type source.
 *
 * `walker/type-sources/associations.ts` reads the SAME class-body macro
 * invocations the codegraph already parses and emits `kind:"return"` facts so
 * `firm.owner` / `firm.employees` / `Post.active` receivers get a static type:
 *
 *   - `belongs_to` / `has_one`  → INSTANCE of the associated model
 *   - `has_many` / `habtm`      → CONTAINER of the associated model (a relation)
 *   - `scope`                   → CONTAINER of the ENCLOSING model (a relation)
 *
 * Precision gates (SILENCE — never fabricate): `polymorphic: true` and a
 * non-literal `class_name:` emit NO fact. `class_name:` literal wins over
 * inflection; YARD `@return` wins over an association of the same name.
 */
import Parser from "tree-sitter";
import RbLang from "tree-sitter-ruby";
import { describe, expect, it } from "vitest";

import { RubyTypeFactStore } from "../../../../../../../src/core/domains/language/ruby/walker/type-fact-store.js";
import { rubyAssociationTypeSource } from "../../../../../../../src/core/domains/language/ruby/walker/type-sources/associations.js";
import { rubyYardTypeSource } from "../../../../../../../src/core/domains/language/ruby/walker/type-sources/yard.js";
import {
  extractFromRubyFile,
  type RubyExtractInput,
} from "../../../../../../../src/core/domains/language/ruby/walker/walker.js";

function parse(src: string) {
  const parser = new Parser();
  parser.setLanguage(RbLang);
  return parser.parse(src);
}

function makeInput(code: string): RubyExtractInput {
  return { code, relPath: "test.rb", language: "ruby", tree: parse(code), chunks: [] };
}

/** All return facts the source emits for `code`, keyed by accessor method name. */
function returnFacts(code: string) {
  return rubyAssociationTypeSource.extract(makeInput(code)).filter((f) => f.kind === "return");
}

describe("rubyAssociationTypeSource — singular associations (belongs_to / has_one)", () => {
  it("belongs_to with class_name literal → instance of the literal model (class_name wins)", () => {
    const facts = returnFacts(["class Firm", '  belongs_to :owner, class_name: "User"', "end"].join("\n"));
    const owner = facts.find((f) => f.methodName === "owner");
    expect(owner?.symbolScope).toEqual(["Firm"]);
    expect(owner?.type).toEqual({ form: "instance", name: "User" });
  });

  it("belongs_to without class_name → instance of the inflected (camelized) model", () => {
    const facts = returnFacts(["class Account", "  belongs_to :firm", "end"].join("\n"));
    expect(facts.find((f) => f.methodName === "firm")?.type).toEqual({ form: "instance", name: "Firm" });
  });

  it("has_one → instance of the inflected model", () => {
    const facts = returnFacts(["class User", "  has_one :profile", "end"].join("\n"));
    expect(facts.find((f) => f.methodName === "profile")?.type).toEqual({ form: "instance", name: "Profile" });
  });
});

describe("rubyAssociationTypeSource — collection associations (has_many / habtm)", () => {
  it("has_many → container(model) with singularize+camelize element", () => {
    const facts = returnFacts(["class Firm", "  has_many :employees", "end"].join("\n"));
    expect(facts.find((f) => f.methodName === "employees")?.type).toEqual({
      form: "container",
      element: { form: "instance", name: "Employee" },
    });
  });

  it("has_and_belongs_to_many → container(model)", () => {
    const facts = returnFacts(["class Post", "  has_and_belongs_to_many :tags", "end"].join("\n"));
    expect(facts.find((f) => f.methodName === "tags")?.type).toEqual({
      form: "container",
      element: { form: "instance", name: "Tag" },
    });
  });

  it("has_many :through → container of the association's OWN model (through ignored for target)", () => {
    const facts = returnFacts(["class User", "  has_many :comments, through: :posts", "end"].join("\n"));
    expect(facts.find((f) => f.methodName === "comments")?.type).toEqual({
      form: "container",
      element: { form: "instance", name: "Comment" },
    });
  });
});

describe("rubyAssociationTypeSource — scope", () => {
  it("scope → container of the ENCLOSING model (self relation)", () => {
    const facts = returnFacts(["class Post", "  scope :active, -> { where(active: true) }", "end"].join("\n"));
    const active = facts.find((f) => f.methodName === "active");
    expect(active?.symbolScope).toEqual(["Post"]);
    expect(active?.type).toEqual({ form: "container", element: { form: "instance", name: "Post" } });
  });

  it("scope in a nested model → container of the fully-qualified enclosing model", () => {
    const facts = returnFacts(
      ["module Acme", "  class Post", "    scope :recent, -> { order(:id) }", "  end", "end"].join("\n"),
    );
    expect(facts.find((f) => f.methodName === "recent")?.type).toEqual({
      form: "container",
      element: { form: "instance", name: "Acme::Post" },
    });
  });
});

describe("rubyAssociationTypeSource — silence gates (precision, never fabricate)", () => {
  it("polymorphic: true → NO fact", () => {
    const facts = returnFacts(["class Comment", "  belongs_to :owner, polymorphic: true", "end"].join("\n"));
    expect(facts.find((f) => f.methodName === "owner")).toBeUndefined();
  });

  it("non-literal class_name (an expression, not a string/constant) → NO fact", () => {
    const facts = returnFacts(["class Firm", "  belongs_to :owner, class_name: owner_class", "end"].join("\n"));
    expect(facts.find((f) => f.methodName === "owner")).toBeUndefined();
  });
});

/**
 * Where the walk stops — the return-type twin of the same boundary in
 * `collectRubyAssociationTypes` (walker/association-types.ts).
 *
 * The macros are class methods of `ActiveRecord::Base`, so they declare
 * something only where `self` is the class: the class body, plus everything a
 * block reaches from it, because a Ruby block keeps the `self` of the scope that
 * wrote it. A `def` body is the one place that is not true — at call time `self`
 * is an instance, the macro is not in its method table, and a bare
 * `has_many :posts` there raises NoMethodError or names some unrelated app
 * method. Neither reading declares an accessor, so neither justifies giving
 * every `x.posts` in the project a static return type.
 *
 * `def self.x` is excluded on a second ground: `self` IS the class, but the macro
 * runs only if something calls that class method, at a time no static walker can
 * know. A return fact is unconditional, so a conditionally-declared accessor
 * does not belong in one.
 */
describe("rubyAssociationTypeSource — class-body scope boundary", () => {
  it("emits NO fact for an association written inside an instance method body", () => {
    expect(returnFacts("class User\n  def setup\n    has_many :posts\n  end\nend\n")).toEqual([]);
  });

  it("emits NO fact for an association written inside a `def self.` class method", () => {
    expect(returnFacts("class User\n  def self.setup\n    has_many :posts\n  end\nend\n")).toEqual([]);
  });

  it("emits NO fact for a `scope` written inside a method body", () => {
    expect(returnFacts("class Post\n  def refresh\n    scope :active, -> { where(x: 1) }\n  end\nend\n")).toEqual([]);
  });

  it("keeps the class's real association when a method body also mentions one", () => {
    const facts = returnFacts("class User\n  has_many :posts\n  def setup\n    belongs_to :author\n  end\nend\n");
    expect(facts.map((f) => f.methodName)).toEqual(["posts"]);
    expect(facts[0]?.type).toEqual({ form: "container", element: { form: "instance", name: "Post" } });
  });

  it("still collects through a class-body block — a block keeps the class as `self`", () => {
    const facts = returnFacts("class User\n  if Rails.env.test?\n    has_many :posts\n  end\nend\n");
    expect(facts.find((f) => f.methodName === "posts")?.symbolScope).toEqual(["User"]);
  });
});

describe("rubyAssociationTypeSource — concern included-do attribution (ancestor lookup)", () => {
  it("association inside `included do` attributes the fact to the CONCERN, not the includer", () => {
    const code = [
      "module Trackable",
      "  extend ActiveSupport::Concern",
      "  included do",
      '    belongs_to :owner, class_name: "User"',
      "  end",
      "end",
    ].join("\n");
    const facts = returnFacts(code);
    const owner = facts.find((f) => f.methodName === "owner");
    expect(owner?.symbolScope).toEqual(["Trackable"]);
    // Store surfaces it as a `Concern#member` key the resolver reaches via
    // the includer's ancestor MRO (classAncestors[includer] contains Trackable).
    const map = RubyTypeFactStore.fromFacts(facts).structuredReturnTypesMap();
    expect(map["Trackable#owner"]).toEqual({ form: "instance", name: "User" });
  });
});

describe("rubyAssociationTypeSource — store precedence (YARD > associations)", () => {
  it("a YARD @return of the same name wins over the association's inflected type", () => {
    const code = [
      "class Firm",
      "  # @return [Admin]",
      "  def owner; end",
      '  belongs_to :owner, class_name: "User"',
      "end",
    ].join("\n");
    const input = makeInput(code);
    const facts = [...rubyYardTypeSource.extract(input), ...rubyAssociationTypeSource.extract(input)];
    const map = RubyTypeFactStore.fromFacts(facts).structuredReturnTypesMap();
    // YARD annotation beats association inflection.
    expect(map["Firm#owner"]).toEqual({ form: "instance", name: "Admin" });
  });

  it("emits facts tagged with the `associations` source", () => {
    const facts = returnFacts(["class Account", "  belongs_to :firm", "end"].join("\n"));
    expect(facts.find((f) => f.methodName === "firm")?.source).toBe("associations");
  });
});

describe("rubyAssociationTypeSource — registered in the inline source pipeline", () => {
  it("extractFromRubyFile surfaces association return types in structuredReturnTypes end-to-end", () => {
    const code = ["class Firm", '  belongs_to :owner, class_name: "User"', "  has_many :employees", "end"].join("\n");
    const r = extractFromRubyFile({
      tree: parse(code),
      code,
      relPath: "app/models/firm.rb",
      language: "ruby",
      chunks: [],
    });
    expect(r.structuredReturnTypes?.["Firm#owner"]).toEqual({ form: "instance", name: "User" });
    expect(r.structuredReturnTypes?.["Firm#employees"]).toEqual({
      form: "container",
      element: { form: "instance", name: "Employee" },
    });
  });
});

describe("rubyAssociationTypeSource — ActiveStorage attachments", () => {
  it("has_one_attached → instance of ActiveStorage::Attached::One", () => {
    const facts = returnFacts(["class Document", "  has_one_attached :file", "end"].join("\n"));
    expect(facts.find((f) => f.methodName === "file")?.type).toEqual({
      form: "instance",
      name: "ActiveStorage::Attached::One",
    });
  });

  it("has_many_attached → instance of ActiveStorage::Attached::Many", () => {
    const facts = returnFacts(["class Document", "  has_many_attached :scans", "end"].join("\n"));
    expect(facts.find((f) => f.methodName === "scans")?.type).toEqual({
      form: "instance",
      name: "ActiveStorage::Attached::Many",
    });
  });
});

/**
 * bd tea-rags-mcp-bafe8 — `attribute :name, <cast>`: the reader answers what the
 * cast type yields, and the declaration overrides the schema column it shares a
 * name with. The monolith's `attribute :payload, OutboxEvent::Payload.to_type`
 * read as `Hash` — the JSONB column's type — and `event.payload.event_name`
 * lost its reader.
 */
describe("rubyAssociationTypeSource — attribute cast (attribute-cast)", () => {
  it("a caster the model builds from one of its classes → that class's instances", () => {
    const facts = returnFacts(
      [
        "module Tech::EventDispatcher",
        "  class OutboxEvent < ApplicationRecord",
        "    attribute :payload, OutboxEvent::Payload.to_type",
        "  end",
        "end",
      ].join("\n"),
    );
    const payload = facts.find((f) => f.methodName === "payload");
    expect(payload?.symbolScope).toEqual(["Tech", "EventDispatcher", "OutboxEvent"]);
    expect(payload?.type).toEqual({ form: "instance", name: "OutboxEvent::Payload" });
  });

  it("`Klass.new` claims nothing: a gem type's constructor reads the same, and its values are not that class", () => {
    const facts = returnFacts(["class Invoice", "  attribute :amount, Money.new", "end"].join("\n"));
    expect(facts.filter((f) => f.methodName === "amount")).toEqual([]);
  });

  // bd tea-rags-mcp-kd3te — two owners casting the same reader name to different classes: the
  // flat bare-name map is last-writer-wins, so the cast is read under its owner only.
  it("the cast is read under its owner only: tagged `attribute-cast`, kept out of the flat map", () => {
    const code = [
      "module TaxPreparation::OrganizerTemplate",
      "  class Question",
      "    attribute :display_conditions, Question::Condition.to_type",
      "  end",
      "  class Section",
      "    attribute :display_conditions, Section::Condition.to_type",
      "  end",
      "end",
    ].join("\n");
    const facts = rubyAssociationTypeSource.extract(makeInput(code));
    expect(facts.map((f) => [f.source, f.symbolScope.join("::"), f.methodName])).toEqual([
      ["attribute-cast", "TaxPreparation::OrganizerTemplate::Question", "display_conditions"],
      ["attribute-cast", "TaxPreparation::OrganizerTemplate::Section", "display_conditions"],
    ]);
    const store = RubyTypeFactStore.fromFacts(facts);
    expect(store.returnTypeByMethod()).toEqual({ display_conditions: "Section::Condition" });
    expect(store.returnTypeByMethod(new Set(["attribute-cast"]))).toEqual({});
    expect(Object.keys(store.structuredReturnTypesMap())).toEqual([
      "TaxPreparation::OrganizerTemplate::Question#display_conditions",
      "TaxPreparation::OrganizerTemplate::Section#display_conditions",
    ]);
  });

  it("a column symbol → the column's value class", () => {
    const facts = returnFacts(["class Firm", "  attribute :token, :string", "end"].join("\n"));
    expect(facts.find((f) => f.methodName === "token")?.type).toEqual({ form: "instance", name: "String" });
  });

  it("a bare constant or a gem type's constructor claims nothing", () => {
    const facts = returnFacts(
      ["class Firm", "  attribute :token, TokenType", "  attribute :other, ActiveModel::Type::String.new", "end"].join(
        "\n",
      ),
    );
    expect(facts.filter((f) => f.methodName === "token" || f.methodName === "other")).toEqual([]);
  });

  it("a YARD @return of the same reader wins over the cast", () => {
    const code = [
      "class Firm",
      "  # @return [Encrypted]",
      "  def token; end",
      "  attribute :token, :jsonb",
      "end",
    ].join("\n");
    const facts = [
      ...rubyYardTypeSource.extract(makeInput(code)),
      ...rubyAssociationTypeSource.extract(makeInput(code)),
    ];
    const map = RubyTypeFactStore.fromFacts(facts).structuredReturnTypesMap();
    expect(map["Firm#token"]).toEqual({ form: "instance", name: "Encrypted" });
  });
});

describe("rooted literals stay pending until declaration lookup (F1h)", () => {
  it("A1: compact declaring owner retains a canonical rooted return reference", () => {
    const facts = returnFacts("class Crm::Import\n  belongs_to :firm, class_name: '::Firm'\nend\n");
    expect(facts).toContainEqual({
      kind: "return",
      source: "associations",
      symbolScope: ["Crm", "Import"],
      methodName: "firm",
      type: { form: "instance", name: "Firm", rootAnchored: true },
    });
  });
  it.each(["has_many", "has_and_belongs_to_many"])("A2: %s retains a rooted collection reference", (macro) => {
    expect(returnFacts(`class Reader\n  ${macro} :hubs, class_name: '::Hub'\nend\n`)[0]?.type).toEqual({
      form: "container",
      element: { form: "instance", name: "Hub", rootAnchored: true },
    });
  });
  it("A2: rooted has_one keeps its singular model shape", () => {
    expect(returnFacts("class Reader\n  has_one :hub, class_name: '::Hub'\nend\n")[0]?.type).toEqual({
      form: "instance",
      name: "Hub",
      rootAnchored: true,
    });
  });
  it("A3: interpolation is not a literal, even when its first string fragment is a constant", () => {
    expect(returnFacts('class Reader\n  belongs_to :hub, class_name: "::Hub#{suffix}"\nend\n')).toEqual([]);
  });
  it("rooted facts never enter the walker's early flat, ivar or local type channels", () => {
    const out = extractFromRubyFile(
      makeInput(`class Reader
  belongs_to :hub, class_name: '::Hub'
  def initialize
    @target = hub
  end
  def run
    value = hub
    value.ping
  end
end
`),
    );
    expect(out.structuredReturnTypes?.["Reader#hub"]).toEqual({ form: "instance", name: "Hub", rootAnchored: true });
    expect(out.functionReturnTypes?.hub).toBeUndefined();
    expect(out.classFieldTypes?.Reader?.["@target"]).toBeUndefined();
    expect(out.associationTypes?.Reader?.hub).toBeUndefined();
    expect(out.chunks.flatMap((chunk) => chunk.localBindings?.value ?? [])).toEqual([]);
  });
});

describe("association declaration scope provenance (nlgnr)", () => {
  it.each([
    ["winning explicit literal", "belongs_to :firm, class_name: 'Firm'", true],
    ["inferred association", "belongs_to :firm", false],
    [
      "same-name higher-priority YARD",
      "belongs_to :firm, class_name: 'Firm'\n  # @return [Firm]\n  def firm; nil; end",
      false,
    ],
  ])("records only %s", (_name, body, expected) => {
    const extraction = extractFromRubyFile(makeInput(`class Nested::Reader < ApplicationRecord\n  ${body}\nend\n`));
    expect(extraction.associationDeclarationScopes).toEqual(
      expected ? { "Nested::Reader#firm": "Nested::Reader" } : undefined,
    );
    expect(extraction.structuredReturnTypes?.["Nested::Reader#firm"]).toEqual({ form: "instance", name: "Firm" });
  });
});

it("an explicit literal retains a top-level owner's own constant namespace (nlgnr)", () => {
  const extraction = extractFromRubyFile(
    makeInput("class Reader < ApplicationRecord\n  belongs_to :hub, class_name: 'Hub'\nend\n"),
  );
  expect(extraction.associationDeclarationScopes).toEqual({ "Reader#hub": "Reader" });
});
