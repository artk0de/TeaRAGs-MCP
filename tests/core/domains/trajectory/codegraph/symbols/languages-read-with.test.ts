/** Which persisted rows an incremental run reads (bd tea-rags-mcp-d9z2r.2). */
import { describe, expect, it } from "vitest";

import { languagesReadWith } from "../../../../../../src/core/domains/trajectory/codegraph/symbols/language-family-record.js";

describe("languagesReadWith", () => {
  it.each([
    [["kotlin"], ["java", "kotlin"]],
    [["java"], ["java", "kotlin"]],
    [["typescript"], ["javascript", "typescript"]],
    [
      ["ruby", "java"],
      ["java", "kotlin", "ruby"],
    ],
    [["python"], ["python"]],
    [[], []],
  ])("reads the rows a run over %j needs", (walked, read) => {
    expect(languagesReadWith(walked).sort()).toEqual(read);
  });
});
