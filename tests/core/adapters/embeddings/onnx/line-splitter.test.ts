import { describe, expect, it, vi } from "vitest";

import { LineSplitter } from "../../../../../src/core/adapters/embeddings/onnx/line-splitter.js";

describe("LineSplitter", () => {
  it("should emit complete lines", () => {
    const splitter = new LineSplitter();
    const lines: string[] = [];
    splitter.onLine((l) => lines.push(l));

    splitter.feed('{"type":"pong"}\n');
    expect(lines).toEqual(['{"type":"pong"}']);
  });

  it("should buffer partial lines", () => {
    const splitter = new LineSplitter();
    const lines: string[] = [];
    splitter.onLine((l) => lines.push(l));

    splitter.feed('{"type":');
    expect(lines).toEqual([]);

    splitter.feed('"pong"}\n');
    expect(lines).toEqual(['{"type":"pong"}']);
  });

  it("should handle multiple lines in one chunk", () => {
    const splitter = new LineSplitter();
    const lines: string[] = [];
    splitter.onLine((l) => lines.push(l));

    splitter.feed('{"a":1}\n{"b":2}\n');
    expect(lines).toEqual(['{"a":1}', '{"b":2}']);
  });

  it("should skip empty lines", () => {
    const splitter = new LineSplitter();
    const lines: string[] = [];
    splitter.onLine((l) => lines.push(l));

    splitter.feed('\n\n{"a":1}\n\n');
    expect(lines).toEqual(['{"a":1}']);
  });

  // Counted rather than timed, so the guard does not depend on machine load:
  // every search the splitter makes over text is charged at the text's length.
  it("should search each character of a long line a bounded number of times", () => {
    const CHUNK = "x".repeat(1024);
    const CHUNKS = 200;
    const splitter = new LineSplitter();
    const lines: string[] = [];
    splitter.onLine((l) => lines.push(l));

    let searched = 0;
    const spies = (["split", "indexOf", "lastIndexOf"] as const).map((method) => {
      const original = String.prototype[method] as (...args: unknown[]) => unknown;
      return vi.spyOn(String.prototype, method).mockImplementation(function (this: string, ...args: unknown[]) {
        searched += this.length;
        return original.apply(this, args) as never;
      });
    });
    try {
      for (let i = 0; i < CHUNKS; i++) splitter.feed(CHUNK);
      splitter.feed("\n");
    } finally {
      for (const spy of spies) spy.mockRestore();
    }

    expect(lines).toHaveLength(1);
    expect(lines[0]).toHaveLength(CHUNK.length * CHUNKS);
    expect(searched).toBeLessThanOrEqual(3 * CHUNK.length * CHUNKS);
  });
});
