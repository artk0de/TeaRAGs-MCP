/**
 * The codegraph tool family reads ONE collection of ONE project (bd
 * tea-rags-mcp-bp46g.4): a `collection`, `project` or `path` list is refused
 * with the same limitation message the single-collection search tools give,
 * not a raw zod type error.
 */

import { describe, expect, it } from "vitest";
import { z } from "zod";

import { collectionPathFields } from "../../../../src/core/api/tools/codegraph.js";
import {
  GetIndexStatusSchema,
  SINGLE_COLLECTION_ONLY_MESSAGE,
  SINGLE_PROJECT_ONLY_MESSAGE,
} from "../../../../src/core/api/tools/schemas.js";

function issuesOf(input: Record<string, unknown>): string {
  const result = z.object(collectionPathFields()).safeParse(input);
  expect(result.success).toBe(false);
  return JSON.stringify(result.error?.issues);
}

describe("codegraph address fields refuse lists with the limitation message", () => {
  it("a collection list or * list names the federated tools", () => {
    expect(issuesOf({ project: "tea-rags", collection: ["main", "x"] })).toContain(SINGLE_COLLECTION_ONLY_MESSAGE);
  });

  it("a project list and a path list name the federated tools", () => {
    expect(issuesOf({ project: ["a", "b"] })).toContain(SINGLE_PROJECT_ONLY_MESSAGE);
    expect(issuesOf({ path: ["/x", "/y"] })).toContain(SINGLE_PROJECT_ONLY_MESSAGE);
  });

  it("a single collection, project and path still parse", () => {
    expect(z.object(collectionPathFields()).parse({ project: "a", collection: "main", path: "/x" })).toEqual({
      project: "a",
      collection: "main",
      path: "/x",
    });
  });
});

describe("get_index_status collection hint says what it accepts", () => {
  it("names a list as accepted and * as refused", () => {
    const text = GetIndexStatusSchema.collection.description ?? "";
    expect(text).toMatch(/list/);
    expect(text).toMatch(/\* refused/);
  });
});
