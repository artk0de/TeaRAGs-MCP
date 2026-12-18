/**
 * The codegraph `collection` hint says what the field addresses (bd
 * tea-rags-mcp-bp46g.3): with project/path a sub-collection name, main by
 * default — the same reading the search tools state.
 */
import { describe, expect, it } from "vitest";

import { collectionPathFields } from "../../../../src/core/api/tools/codegraph.js";

describe("codegraph collection hint", () => {
  it("names a sub-collection with main as the default", () => {
    expect(collectionPathFields().collection.description).toMatch(/sub-collection name \(main = default\)/);
  });
});
