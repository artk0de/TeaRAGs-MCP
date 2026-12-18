/**
 * Every non-blank line a grep would find lands in some emitted chunk
 * (bd tea-rags-mcp-6xdwe).
 *
 * The chunker dropped two kinds of text grep sees: a whole small file (a
 * re-export barrel, a one-line class) yielded ZERO chunks, and a tiny
 * top-level statement the 50-char noise gate skipped vanished from a larger
 * file. The noise gate still keeps such text from becoming a chunk of its own;
 * it now rides in a neighbouring chunk, and a small file becomes one
 * whole-file chunk.
 *
 * Import / re-export rows of a file that has other chunks are excluded from the
 * per-line check: they are the file's `imports` payload, not chunk text — the
 * module remainder's documented contract (module-remainder.test.ts).
 */
import { beforeEach, describe, expect, it } from "vitest";

import { assignNavigationAndDocSymbolId } from "../../../../../../src/core/domains/ingest/pipeline/chunker/chunk-navigation.js";
import { TreeSitterChunker } from "../../../../../../src/core/domains/ingest/pipeline/chunker/tree-sitter.js";
import { DefaultSymbolIdComposer, LanguageFactory } from "../../../../../../src/core/domains/language/index.js";
import type { CodeChunk } from "../../../../../../src/core/types.js";

const MAX = 4500;

function uncoveredNonBlankLines(code: string, chunks: CodeChunk[]): string[] {
  const covered = new Set<number>();
  for (const c of chunks) {
    const ranges = c.metadata.lineRanges?.length ? c.metadata.lineRanges : [{ start: c.startLine, end: c.endLine }];
    for (const r of ranges) for (let l = r.start; l <= r.end; l++) covered.add(l);
  }
  return code
    .split("\n")
    .map((text, i) => ({ text, line: i + 1 }))
    .filter(({ text, line }) => text.trim() !== "" && !covered.has(line))
    .map(({ text, line }) => `${line}: ${text}`);
}

/** Every non-blank line's text appears in the content of a chunk covering it. */
function missingFromContent(code: string, chunks: CodeChunk[]): string[] {
  return code
    .split("\n")
    .filter((text) => text.trim() !== "")
    .filter((text) => !chunks.some((c) => c.content.includes(text.trim())));
}

/**
 * Non-blank lines no chunk HOLDS: a line is held when a chunk whose line span
 * claims it carries its text. A chunk claiming a line it does not carry, or
 * carrying a line under another line's number, leaves that line unheld.
 */
function unheldLines(code: string, chunks: CodeChunk[], skip: (text: string) => boolean): string[] {
  return code
    .split("\n")
    .map((text, i) => ({ text, line: i + 1 }))
    .filter(({ text }) => text.trim() !== "" && !skip(text))
    .filter(
      ({ text, line }) =>
        !chunks.some((c) => c.startLine <= line && line <= c.endLine && c.content.includes(text.trim())),
    )
    .map(({ text, line }) => `${line}: ${text}`);
}

/** `count` distinct setup rows long enough that their scope's setup chunk overflows `MAX`. */
function longLets(prefix: string, count: number, indent = "  "): string[] {
  return Array.from(
    { length: count },
    (_, i) => `${indent}let(:${prefix}_record_${i}) { create(:billing_record, amount: ${i}, currency: 'USD') }`,
  );
}

function bigFunction(name: string): string {
  const body = Array.from({ length: 6 }, (_, i) => `  const step${i} = computeTheStepValueFor${name}(${i});`);
  return [`function ${name}(): number {`, ...body, "  return step0 + step5;", "}", ""].join("\n");
}

describe("TreeSitterChunker — every non-blank line is chunked", () => {
  let chunker: TreeSitterChunker;

  beforeEach(async () => {
    chunker = new TreeSitterChunker(
      { chunkSize: MAX, chunkOverlap: 450, maxChunkSize: MAX },
      new DefaultSymbolIdComposer(),
      await LanguageFactory.preloaded(),
    );
  });

  it("turns a TypeScript re-export barrel into one whole-file chunk that keeps its imports", async () => {
    const code = 'export * from "./routes";\nexport { mocks } from "./mocks";\n';
    const { chunks, imports } = await chunker.chunkWithTree(code, "/repo/Routes/index.ts", "typescript");

    expect(chunks).toHaveLength(1);
    expect(chunks[0].metadata.chunkType).toBe("block");
    expect(chunks[0].metadata.language).toBe("typescript");
    expect(chunks[0].startLine).toBe(1);
    expect(chunks[0].endLine).toBe(2);
    expect(uncoveredNonBlankLines(code, chunks)).toEqual([]);
    expect(missingFromContent(code, chunks)).toEqual([]);
    expect(imports).toEqual(expect.arrayContaining(["./routes", "./mocks"]));
  });

  it("turns a one-line Ruby class into one chunk carrying the class symbolId", async () => {
    const code = "class Firm < Base; end\n";
    const chunks = await chunker.chunk(code, "/repo/lib/firm.rb", "ruby");

    expect(chunks).toHaveLength(1);
    expect(chunks[0].metadata.symbolId).toBe("Firm");
    expect(missingFromContent(code, chunks)).toEqual([]);
  });

  it("keeps a one-line Ruby file with a require and a tiny method whole", async () => {
    const code = 'require "x"\ndef ping = :pong\n';
    const chunks = await chunker.chunk(code, "/repo/lib/ping.rb", "ruby");

    expect(chunks).toHaveLength(1);
    expect(uncoveredNonBlankLines(code, chunks)).toEqual([]);
    expect(missingFromContent(code, chunks)).toEqual([]);
  });

  it("puts a tiny top-level function between two big ones into a neighbouring chunk", async () => {
    const code = [bigFunction("first"), "function tiny() {}", "", bigFunction("second")].join("\n");
    const chunks = await chunker.chunk(code, "/repo/steps.ts", "typescript");

    expect(uncoveredNonBlankLines(code, chunks)).toEqual([]);
    expect(missingFromContent(code, chunks)).toEqual([]);
    // The noise gate still holds: no chunk of its own for the tiny function.
    expect(chunks.map((c) => c.metadata.symbolId)).toEqual(["first", "second"]);
  });

  it("puts a tiny Ruby method between two big ones into some chunk", async () => {
    const big = (name: string): string[] => [
      `  def ${name}`,
      ...Array.from({ length: 5 }, (_, i) => `    value_${i} = compute_the_value_for_${name}(${i})`),
      "  end",
      "",
    ];
    const code = ["class Steps", ...big("first"), "  def x; 1; end", "", ...big("second"), "end", ""].join("\n");
    const chunks = await chunker.chunk(code, "/repo/steps.rb", "ruby");

    expect(missingFromContent(code, chunks)).toEqual([]);
  });

  it("keeps a tiny file of a language with no grammar (character fallback)", async () => {
    const code = "FOO=1\n";
    const chunks = await chunker.chunk(code, "/repo/settings.env", "unknown");

    expect(chunks).toHaveLength(1);
    expect(chunks[0].metadata.chunkType).toBe("block");
    expect(missingFromContent(code, chunks)).toEqual([]);
  });

  it("keeps a tiny tree-sitter file with no chunkable node", async () => {
    const code = "export const x = 1;\n";
    const chunks = await chunker.chunk(code, "/repo/x.ts", "typescript");

    expect(chunks).toHaveLength(1);
    expect(missingFromContent(code, chunks)).toEqual([]);
  });

  it("keeps a tiny headingless markdown file as one documentation chunk", async () => {
    const code = "Short text.\n";
    const chunks = await chunker.chunk(code, "/repo/tiny.md", "markdown");

    expect(chunks).toHaveLength(1);
    expect(chunks[0].content).toBe("Short text.");
    expect(chunks[0].metadata.isDocumentation).toBe(true);
    expect(chunks[0].metadata.chunkType).toBe("block");
    expect(chunks[0].metadata.headingPath).toEqual([]);
    assignNavigationAndDocSymbolId(chunks, "/repo");
    expect(chunks[0].metadata.symbolId).toMatch(/^doc:[0-9a-f]{12}$/);
    expect(missingFromContent(code, chunks)).toEqual([]);
  });

  it("keeps a tiny markdown file holding only a heading line", async () => {
    const code = "# Title\n";
    const chunks = await chunker.chunk(code, "/repo/title.md", "markdown");

    expect(chunks).toHaveLength(1);
    expect(chunks[0].metadata.isDocumentation).toBe(true);
    expect(missingFromContent(code, chunks)).toEqual([]);
  });

  it("keeps a tiny YAML file as one documentation chunk", async () => {
    const code = "debug: true\n";
    const chunks = await chunker.chunk(code, "/repo/config/app.yaml", "yaml");

    expect(chunks).toHaveLength(1);
    expect(chunks[0].metadata.isDocumentation).toBe(true);
    expect(chunks[0].metadata.chunkType).toBe("block");
    expect(chunks[0].metadata.headingPath).toEqual([]);
    assignNavigationAndDocSymbolId(chunks, "/repo");
    expect(chunks[0].metadata.symbolId).toMatch(/^doc:[0-9a-f]{12}$/);
    expect(missingFromContent(code, chunks)).toEqual([]);
  });

  it("keeps every line of a Rake task file in some chunk (bd tea-rags-mcp-k0602)", async () => {
    const code = [
      'require "csv"',
      "",
      "def log_line(text) = puts(text)",
      "",
      "namespace :billing do",
      "  # Syncs every billing invoice.",
      '  desc "Seed"',
      "  task seed: :environment do",
      "    Template.where(kind: :billing).find_each(&:seed!)",
      "  end",
      "",
      "  namespace :cache do",
      "    task :clear do",
      "      Rails.cache.clear",
      "    end",
      "  end",
      "  task default: :seed",
      '  desc "dangling"',
      "end",
      "",
      'desc "Run all"',
      "task all: %w[billing:sync]",
      "",
    ].join("\n");
    const chunks = await chunker.chunk(code, "/repo/lib/tasks/billing.rake", "ruby");

    // A namespace's own `do` row is carried as its title row, without the
    // block opener, exactly as an RSpec scope's is; a bare `end` is no search
    // target. Every other line is chunk text verbatim.
    const searchable = code
      .split("\n")
      .filter((text) => text.trim() !== "" && text.trim() !== "end" && text.trim() !== 'require "csv"')
      .map((text) => text.replace(/\s+do$/, ""))
      .join("\n");
    expect(missingFromContent(searchable, chunks)).toEqual([]);
  });

  it("keeps a comment directly after 'describe … do' in some chunk (bd tea-rags-mcp-50v59)", async () => {
    const code = [
      'require "rspec"',
      "",
      "describe Billing do",
      "  # Syncs every billing invoice nightly.",
      "  describe '#charge' do",
      "    it 'charges the card' do",
      "      expect(Billing.new.charge).to eq(1)",
      "    end",
      "  end",
      "end",
      "",
    ].join("\n");
    const chunks = await chunker.chunk(code, "/repo/spec/billing_spec.rb", "ruby");

    // tree-sitter parents a comment between the block opener and the first
    // statement to the do_block, not the body, so the reader only collects it
    // when the vocabulary opts into rows above the body (Rake does since
    // k0602; this is RSpec's pin of the same coverage guarantee).
    const searchable = code
      .split("\n")
      .filter((text) => text.trim() !== "" && text.trim() !== "end" && text.trim() !== 'require "rspec"')
      .map((text) => text.replace(/\s+do$/, ""))
      .join("\n");
    expect(missingFromContent(searchable, chunks)).toEqual([]);
  });

  // bd tea-rags-mcp-adt4d: a scope's setup chunk is not a contiguous slice of
  // the file — its rows skip blank lines and child scopes — so when it
  // overflows and the size post-pass cuts it, each part's line span has to come
  // from the rows it actually carries, not from counting rows down from the
  // chunk's first line (which read the container-header row as source and
  // dropped the first row of a comment block under `describe … do`).
  it("holds the first row of a multi-line comment block under 'describe … do' when the setup is split (bd tea-rags-mcp-adt4d)", async () => {
    const code = [
      "RSpec.describe Billing, type: :request do",
      "  # Moved from GrowthBilling (TD-102189). The flag is default-on in",
      "  # test; the legacy assertions below pin it off.",
      "  let!(:independent_billing_domain) { create(:feature_flag, name: :independent_billing_domain, enabled: false) }",
      "",
      ...longLets("first", 30),
      "",
      ...longLets("second", 30),
      "",
      "  it 'charges the card' do",
      "    expect(Billing.new.charge).to eq(1)",
      "  end",
      "end",
      "",
    ].join("\n");
    const chunks = await chunker.chunk(code, "/repo/spec/billing_spec.rb", "ruby");

    expect(chunks.filter((c) => c.metadata.name?.includes("(part ")).length).toBeGreaterThan(1);
    expect(unheldLines(code, chunks, (text) => text.trim() === "end" || text.endsWith(" do"))).toEqual([]);
  });

  it("holds every setup row of a split scope whose setup sits around a child scope (bd tea-rags-mcp-adt4d)", async () => {
    const code = [
      "describe Billing do",
      "  # Syncs every billing invoice nightly.",
      "  # Second row of the block.",
      ...longLets("head", 30),
      "",
      "  context 'when overdue' do",
      "    let(:overdue) { true }",
      "",
      "    it 'flags the invoice' do",
      "      expect(Billing.new.flag).to eq(1)",
      "    end",
      "  end",
      "",
      ...longLets("tail", 30),
      "",
      "  it 'charges the card' do",
      "    expect(Billing.new.charge).to eq(1)",
      "  end",
      "end",
      "",
    ].join("\n");
    const chunks = await chunker.chunk(code, "/repo/spec/billing_spec.rb", "ruby");

    expect(chunks.filter((c) => c.metadata.name?.includes("(part ")).length).toBeGreaterThan(1);
    expect(unheldLines(code, chunks, (text) => text.trim() === "end" || text.endsWith(" do"))).toEqual([]);
  });

  it("holds every setup row of a split Vitest describe whose rows skip blank lines (bd tea-rags-mcp-adt4d)", async () => {
    const consts = (prefix: string): string[] =>
      Array.from(
        { length: 30 },
        (_, i) => `  const ${prefix}Record${i} = createBillingRecord({ amount: ${i}, currency: "USD", note: "seed" });`,
      );
    const code = [
      'import { describe, expect, it } from "vitest";',
      "",
      'describe("Billing", () => {',
      "  // Syncs every billing invoice nightly.",
      "  // Second row of the block.",
      ...consts("head"),
      "",
      ...consts("tail"),
      "",
      '  it("charges the card", () => {',
      "    expect(new Billing().charge()).toBe(1);",
      "  });",
      "});",
      "",
    ].join("\n");
    const chunks = await chunker.chunk(code, "/repo/tests/billing.test.ts", "typescript");

    expect(chunks.filter((c) => c.metadata.name?.includes("(part ")).length).toBeGreaterThan(1);
    expect(
      unheldLines(code, chunks, (text) => text.startsWith("import ") || text.trim() === "});" || text.endsWith("{")),
    ).toEqual([]);
  });

  it("still yields no chunk for a blank markdown or YAML file", async () => {
    expect(await chunker.chunk("\n \n", "/repo/blank.md", "markdown")).toEqual([]);
    expect(await chunker.chunk("\n", "/repo/config/blank.yaml", "yaml")).toEqual([]);
  });

  it("still yields no chunk for a blank file", async () => {
    expect(await chunker.chunk("", "/repo/empty.ts", "typescript")).toEqual([]);
    expect(await chunker.chunk("  \n\n", "/repo/blank.rb", "ruby")).toEqual([]);
  });
});
