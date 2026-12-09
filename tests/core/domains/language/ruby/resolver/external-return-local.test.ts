/**
 * bd tea-rags-mcp-m99j1.2.6 — a local whose every write is the result of a call
 * rooted at a constant no project file declares (`Nokogiri::HTML5.fragment`,
 * `Addressable::URI.parse`) holds a library value, so a call on it that stays
 * unresolved is external, not a recall hole — provided no project definition
 * of the member can be reached from that value.
 */
import Parser from "tree-sitter";
import RbLang from "tree-sitter-ruby";
import { describe, expect, it } from "vitest";

import type {
  CallContext,
  CallRef,
  ChunkExtraction,
  SymbolDefinition,
} from "../../../../../../src/core/contracts/types/codegraph.js";
import { RubyCallResolver } from "../../../../../../src/core/domains/language/ruby/resolver/ruby-resolver.js";
import { extractFromRubyFile } from "../../../../../../src/core/domains/language/ruby/walker/walker.js";
import { InMemoryGlobalSymbolTable } from "../../../../../../src/core/domains/trajectory/codegraph/symbols/symbol-table.js";

function parse(src: string) {
  const parser = new Parser();
  parser.setLanguage(RbLang);
  return parser.parse(src);
}

const sym = (symbolId: string, shortName: string, relPath: string, scope: string[]): SymbolDefinition => ({
  symbolId,
  fqName: symbolId,
  shortName,
  relPath,
  scope,
});

function tableWith(extra: SymbolDefinition[] = []): InMemoryGlobalSymbolTable {
  const t = new InMemoryGlobalSymbolTable();
  t.upsertFile("app/models/page.rb", [
    sym("Page", "Page", "app/models/page.rb", []),
    sym("Page#document", "document", "app/models/page.rb", ["Page"]),
    sym("Page#display_uri", "display_uri", "app/models/page.rb", ["Page"]),
    sym("Page#each", "each", "app/models/page.rb", ["Page"]),
    sym("Page.find_remote", "find_remote", "app/models/page.rb", ["Page"]),
  ]);
  for (const def of extra) t.upsertFile(def.relPath, [def]);
  return t;
}

function chunkOf(src: string): ChunkExtraction {
  const lines = src.split("\n").length;
  const extraction = extractFromRubyFile({
    tree: parse(src),
    code: src,
    relPath: "app/lib/holder.rb",
    language: "ruby",
    chunks: [{ symbolId: "Holder#run", startLine: 2, endLine: lines - 1, scope: ["Holder"] }],
  });
  const chunk = extraction.chunks[0];
  if (chunk === undefined) throw new Error("walker produced no chunk");
  return chunk;
}

function contextFor(chunk: ChunkExtraction, table: InMemoryGlobalSymbolTable): CallContext {
  return {
    callerFile: "app/lib/holder.rb",
    callerScope: ["Holder"],
    callerSymbolId: "Holder#run",
    imports: [],
    symbolTable: table,
    localBindings: chunk.localBindings,
    localCallBindings: chunk.localCallBindings,
    callResultBindings: chunk.callResultBindings,
    localAssignmentLines: chunk.localAssignmentLines,
  };
}

function siteOf(chunk: ChunkExtraction, callText: string, line: number): CallRef {
  const site = chunk.calls.find((c) => c.callText === callText && c.startLine === line);
  if (site === undefined) throw new Error(`walker emitted no call ${callText} on line ${line}`);
  return site;
}

const resolver = new RubyCallResolver();

/** Is the call at `line` classified external by the resolver's miss classifier? */
function external(lines: string[], callText: string, line: number, table = tableWith()): boolean {
  const src = ["class Holder", "  def run(html, url)", ...lines, "  end", "end"].join("\n");
  const chunk = chunkOf(src);
  return resolver.targetsExternalImport(siteOf(chunk, callText, line), contextFor(chunk, table));
}

describe("a local holding a call result rooted at a non-project constant (m99j1.2.6)", () => {
  it("is external when its only write is such a call", () => {
    expect(external(["    tree = Nokogiri::HTML5.fragment(html)", "    tree.document"], "tree.document", 4)).toBe(true);
  });

  it("is external through a local that itself holds such a value", () => {
    const lines = [
      "    original = Addressable::URI.parse(url)",
      "    normalized = original.normalize",
      "    normalized.display_uri",
    ];
    expect(external(lines, "normalized.display_uri", 5)).toBe(true);
  });

  it("is not external when the root constant is a project class", () => {
    expect(external(["    tree = Page.find_remote(url)", "    tree.document"], "tree.document", 4)).toBe(false);
  });

  it("is not external when the call takes a block — its value is the block's", () => {
    const lines = ["    tree = Timeout.timeout(5) { Page.find_remote(url) }", "    tree.document"];
    expect(external(lines, "tree.document", 4)).toBe(false);
  });

  it("is not external when another write gives the local a value of unknown origin", () => {
    const lines = ["    tree = Nokogiri::HTML5.fragment(html)", "    tree = @cached if @cached", "    tree.document"];
    expect(external(lines, "tree.document", 5)).toBe(false);
  });

  it("is not external when the project defines the member under the root's namespace", () => {
    const patch = sym("Nokogiri::Patch#document", "document", "lib/nokogiri/patch.rb", ["Nokogiri", "Patch"]);
    const lines = ["    tree = Nokogiri::HTML5.fragment(html)", "    tree.document"];
    expect(external(lines, "tree.document", 4, tableWith([patch]))).toBe(false);
  });

  it("is not external for a bare block parameter", () => {
    const lines = ["    [html].each do |tree|", "      tree.document", "    end"];
    expect(external(lines, "tree.document", 4)).toBe(false);
  });

  it("leaves a core member to the core-homonym bucket", () => {
    expect(external(["    tree = Nokogiri::HTML5.fragment(html)", "    tree.each"], "tree.each", 4)).toBe(false);
  });
});
