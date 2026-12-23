/**
 * A claimed Quick suite loses no source row (bd tea-rags-mcp-4k9m0).
 *
 * The claim sets `skipChildren`, so the engine adds no remainder of its own: a
 * row no scope chunk carries is in the index only if the hook puts it there.
 * The one text a claim may leave out is a scope's scaffolding — the row that
 * opens a `describe` / `context` / `spec()` whose content is carried elsewhere
 * (its name rides the chunk's `symbolId`) and the brace that closes it.
 */

import { describe, expect, it } from "vitest";

import type { CodeChunk } from "../../../../../../src/core/types.js";
import { chunkSwift } from "./__helpers__/swift-chunking.js";

const SPEC_PATH = "Tests/BillingTests/LedgerSpec.swift";

const LONG_EXAMPLE = [
  'it("adds an invoice to the running total of the ledger") {',
  "    ledger.add(invoice: Invoice(total: 10))",
  "    expect(ledger.total).to(equal(10))",
  "}",
];

function indented(lines: string[], depth = 1): string[] {
  return lines.map((line) => `${"    ".repeat(depth)}${line}`);
}

function quickSpec(specBody: string[], extraMembers: string[] = []): string {
  return [
    "import Quick",
    "",
    "final class LedgerSpec: QuickSpec {",
    ...indented(extraMembers),
    "    override class func spec() {",
    ...indented(specBody, 2),
    "    }",
    "}",
    "",
  ].join("\n");
}

/** How many chunks carry `row` as a line of their content. */
function carriersOf(chunks: CodeChunk[], row: string): number {
  return chunks.filter((c) => c.content.split("\n").some((line) => line.trim() === row)).length;
}

function residueOf(chunks: CodeChunk[]): CodeChunk | undefined {
  return chunks.find((c) => c.metadata.symbolId === "LedgerSpec");
}

describe("Quick scope chunker — every row of a claimed suite is in one chunk", () => {
  it("keeps the declarations of a scope whose own examples all sit in child scopes", async () => {
    const chunks = await chunkSwift(
      quickSpec([
        "var ledger: Ledger!",
        'describe("Ledger") {',
        "    var period: Period!",
        '    context("when open") {',
        ...indented(LONG_EXAMPLE, 2),
        "    }",
        "}",
      ]),
      SPEC_PATH,
    );

    expect(carriersOf(chunks, "var ledger: Ledger!")).toBe(1);
    expect(carriersOf(chunks, "var period: Period!")).toBe(1);
    expect(residueOf(chunks)?.metadata.chunkType).toBe("test_setup");
    expect(residueOf(chunks)?.metadata.lineRanges).toEqual([
      { start: 5, end: 5 },
      { start: 7, end: 7 },
    ]);
  });

  it("keeps a scope whose only example is under the floor, with the row that names it", async () => {
    const chunks = await chunkSwift(
      quickSpec([
        'describe("Ledger") {',
        '    context("empty") {',
        '        it("a") { expect(1) == 1 }',
        "    }",
        '    context("when open") {',
        ...indented(LONG_EXAMPLE, 2),
        "    }",
        "}",
      ]),
      SPEC_PATH,
    );

    expect(carriersOf(chunks, 'it("a") { expect(1) == 1 }')).toBe(1);
    expect(residueOf(chunks)?.content).toContain('context("empty") {');
    expect(residueOf(chunks)?.content).not.toContain('context("when open") {');
  });

  it("keeps the setup of a scope none of whose examples were emitted", async () => {
    const chunks = await chunkSwift(
      quickSpec([
        'describe("Ledger") {',
        "    beforeEach { open() }",
        '    context("bare") {',
        "        var x = 1",
        "    }",
        "}",
        'describe("Invoice") {',
        ...indented(LONG_EXAMPLE),
        "}",
      ]),
      SPEC_PATH,
    );

    expect(carriersOf(chunks, "beforeEach { open() }")).toBe(1);
    expect(carriersOf(chunks, "var x = 1")).toBe(1);
  });

  it("keeps an example under the floor when an oversized leaf is split per example", async () => {
    const chunks = await chunkSwift(
      quickSpec(['describe("Ledger") {', ...indented(LONG_EXAMPLE), '    it("b") { expect(2) == 2 }', "}"]),
      SPEC_PATH,
      150,
    );
    const carrier = chunks.find((c) => c.content.includes('it("b") { expect(2) == 2 }'));

    expect(carriersOf(chunks, 'it("b") { expect(2) == 2 }')).toBe(1);
    expect(carrier?.metadata.symbolId).toMatch(/^Ledger\.describe "Ledger"/);
  });

  it("keeps a short member that sits beside the spec method", async () => {
    const chunks = await chunkSwift(
      quickSpec(['describe("Ledger") {', ...indented(LONG_EXAMPLE), "}"], ["static let year = 2026"]),
      SPEC_PATH,
    );

    expect(carriersOf(chunks, "static let year = 2026")).toBe(1);
  });

  it("keeps the comments that lead and trail a scope's statements", async () => {
    const chunks = await chunkSwift(
      quickSpec([
        "// totals are in minor units",
        'describe("Ledger") {',
        "    // opened in January",
        ...indented(LONG_EXAMPLE),
        "    // closed in December",
        "}",
      ]),
      SPEC_PATH,
    );

    expect(carriersOf(chunks, "// totals are in minor units")).toBe(1);
    expect(carriersOf(chunks, "// opened in January")).toBe(1);
    expect(carriersOf(chunks, "// closed in December")).toBe(1);
  });

  it("adds no residue chunk when the scope chunks carry the whole suite", async () => {
    const chunks = await chunkSwift(quickSpec(['describe("Ledger") {', ...indented(LONG_EXAMPLE), "}"]), SPEC_PATH);

    expect(residueOf(chunks)).toBeUndefined();
  });
});
