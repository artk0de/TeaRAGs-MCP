/**
 * `makeStrictJsonSafe`: raw control characters inside JSON string literals —
 * which strict MCP clients reject — are escaped to the JSON short form or
 * `\uXXXX`, while structural whitespace outside strings and already-escaped
 * sequences stay byte-identical. `formatMcpError` marks the result an error.
 */
import { describe, expect, it } from "vitest";

import { formatMcpError, makeStrictJsonSafe } from "../../../../src/core/api/tools/format.js";

const ch = (code: number): string => String.fromCharCode(code);

describe("makeStrictJsonSafe", () => {
  it("escapes every raw control char inside a string so a strict parser reads the original value", () => {
    const value = `x${ch(8)}${ch(9)}${ch(10)}${ch(12)}${ch(13)}${ch(1)}y`;
    const text = `{\n  "a": "${value}",\n  "b": 1\n}`;

    const safe = makeStrictJsonSafe(text);

    expect(safe).toContain(String.raw`"x\b\t\n\f\r\u0001y"`);
    // Structural newlines outside the string survive as raw newlines.
    expect(safe.startsWith("{\n  ")).toBe(true);
    expect((JSON.parse(safe) as { a: string }).a).toBe(value);
  });

  it("keeps an escaped quote inside a string from ending it", () => {
    const text = `{"q": "say \\"hi${ch(9)}\\" now${ch(10)}", "n": "${ch(31)}"}`;

    const safe = makeStrictJsonSafe(text);

    expect(JSON.parse(safe)).toEqual({ q: `say "hi${ch(9)}" now${ch(10)}`, n: ch(31) });
  });

  it("returns clean text and already-escaped sequences unchanged", () => {
    const clean = '{"a": "plain", "b": "tab\\tand\\u000b"}';
    expect(makeStrictJsonSafe(clean)).toBe(clean);
    const pretty = '{\n\t"a": "x"\n}';
    expect(makeStrictJsonSafe(pretty)).toBe(pretty);
  });
});

describe("formatMcpError", () => {
  it("prefixes the message and flags the result as an error", () => {
    expect(formatMcpError("boom")).toEqual({ content: [{ type: "text", text: "Error: boom" }], isError: true });
  });
});
