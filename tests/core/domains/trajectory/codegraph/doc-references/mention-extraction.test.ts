import { describe, expect, it } from "vitest";

import {
  extractLinkMentions,
  extractSymbolMentions,
  stripBreadcrumb,
} from "../../../../../../src/core/domains/trajectory/codegraph/doc-references/index.js";

const mentionsOf = (text: string): string[] => extractSymbolMentions(text).map((m) => m.mention);

describe("extractSymbolMentions", () => {
  it("takes backticked qualified names, Class#method, Class.method, snake_case and CamelCase", () => {
    const text =
      "Call `Billing::InvoiceForm` then `Reranker#rerank` and `ClientPolicy.authorize!(@user, :x)`; " +
      "`create_demo_clients` runs, `PaymentGateway` too, `::Firm` is the root.";
    expect(mentionsOf(text)).toEqual([
      "Billing::InvoiceForm",
      "Reranker#rerank",
      "ClientPolicy.authorize!",
      "create_demo_clients",
      "PaymentGateway",
      "Firm",
    ]);
  });

  it("classifies the mention shape and its context", () => {
    const [qualified, instance, single, snake] = extractSymbolMentions("`A::B` and `Foo#bar` and `Widget` and `do_it`");
    expect(qualified).toMatchObject({ shape: "qualified", context: "backtick" });
    expect(instance).toMatchObject({ shape: "member", context: "backtick" });
    expect(single).toMatchObject({ shape: "camel", context: "backtick" });
    expect(snake).toMatchObject({ shape: "snake", context: "backtick" });
  });

  it("drops lone lowercase words, literals and non-identifier spans", () => {
    expect(mentionsOf("`firm` `nil` `true` `npm run build` `{ id: 1 }` `42` `x`")).toEqual([]);
  });

  it("keeps lowerCamel identifiers and reads a lowercase dotted chain by its tail", () => {
    const [camel, dotted] = extractSymbolMentions("`lookupSymbolIds` and `actor.firm_id`");
    expect(camel).toMatchObject({ mention: "lookupSymbolIds", shape: "lowerCamel" });
    expect(dotted).toMatchObject({ mention: "firm_id", shape: "dotted-tail", raw: "actor.firm_id" });
  });

  it("finds strongly qualified names in prose but not plain capitalised words", () => {
    const mentions = extractSymbolMentions("The Workflow engine calls Billing::Charge and Reranker#rerank here.");
    expect(mentions.map((m) => [m.mention, m.context])).toEqual([
      ["Billing::Charge", "prose"],
      ["Reranker#rerank", "prose"],
    ]);
  });

  it("does not read identifiers out of link URLs or plain web URLs in prose", () => {
    expect(mentionsOf("[see](docs/Foo::Bar.md) and https://example.com/A::B")).toEqual([]);
  });

  it("D1 never reads a dotted name ending in a file extension as a symbol", () => {
    expect(mentionsOf("`SKILL.md`, `README.md`, AGENTS.md, CLAUDE.md, `foo.ts`, `Node.js` and `Foo.bar`")).toEqual([
      "Foo.bar",
    ]);
  });
});

describe("extractLinkMentions — file names (D1)", () => {
  it("collects slash-less file names, backticked or in prose, as file-name mentions", () => {
    const links = extractLinkMentions("`SKILL.md`, README.md and `foo.test.ts`; not src/core/x.ts nor [a](b.md).");
    expect(links.map((l) => [l.form, l.target])).toEqual([
      ["file-name", "SKILL.md"],
      ["file-name", "README.md"],
      ["file-name", "foo.test.ts"],
      ["path", "src/core/x.ts"],
      ["markdown", "b.md"],
    ]);
  });
});

describe("extractLinkMentions", () => {
  it("collects markdown links, autolinks and repo-looking paths", () => {
    const links = extractLinkMentions(
      "See [guide](../guide.md#setup) and <docs/a.md>, also `src/core/x.ts:42` and app/models/user.rb.",
    );
    expect(links.map((l) => [l.form, l.target, l.anchor])).toEqual([
      ["markdown", "../guide.md", "setup"],
      ["autolink", "docs/a.md", null],
      ["path", "src/core/x.ts", null],
      ["path", "app/models/user.rb", null],
    ]);
  });

  it("keeps external and anchor-only links so the funnel can count them", () => {
    const links = extractLinkMentions("[x](https://a.b/c) [y](#local) [z](mailto:a@b.c)");
    expect(links.map((l) => l.target)).toEqual(["https://a.b/c", "", "mailto:a@b.c"]);
  });
});

describe("stripBreadcrumb", () => {
  it("drops the multi-part breadcrumb and a leading ancestor-only heading the chunker prepends", () => {
    expect(stripBreadcrumb("# T > ## S — \n| a |")).toBe("| a |");
    expect(stripBreadcrumb("# Title\n## Effects\n- x")).toBe("## Effects\n- x");
    expect(stripBreadcrumb("# Title\n\n# Title\n## One\nbody")).toBe("# Title\n## One\nbody");
    expect(stripBreadcrumb("# Only\nbody text")).toBe("# Only\nbody text");
  });
});

describe("extractLinkMentions — markup that is not an autolink (bd tea-rags-mcp-ac9l0 F3)", () => {
  const linksOf = (text: string): string[] => extractLinkMentions(text).map((link) => link.raw);

  it("drops HTML/JSX closing tags, self-closing tags and email addresses", () => {
    const text =
      "<AiQuery>find it</AiQuery> and <details><summary>More</summary></details>, a <br/> break, " +
      "mail <noreply@anthropic.com>.";
    expect(linksOf(text)).toEqual([]);
  });

  it("keeps a real URL autolink and a real repo-path autolink", () => {
    expect(linksOf("See <https://example.com/a> and <src/a.ts>.")).toEqual(["https://example.com/a", "src/a.ts"]);
  });
});

describe("HTML comments are not read (bd tea-rags-mcp-ac9l0 F10)", () => {
  it("finds no symbol or link mention inside <!-- … -->", () => {
    const text = "<!-- TODO: `Billing::Charge#perform` and [x](src/hidden.ts) and lib/y.ts -->\nPlain prose.";
    expect(extractSymbolMentions(text)).toEqual([]);
    expect(extractLinkMentions(text)).toEqual([]);
  });

  it("still finds mentions outside a comment, at their original offsets", () => {
    const text = "<!-- note -->\nCall `Billing::Charge#perform`, see src/a.ts.";
    expect(mentionsOf(text)).toEqual(["Billing::Charge#perform"]);
    const [link] = extractLinkMentions(text);
    expect(link).toMatchObject({ raw: "src/a.ts", offset: text.indexOf("src/a.ts") });
  });
});
