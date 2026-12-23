/** The local log of find_recipe lookups without a sure rule (bd tea-rags-mcp-hyp8y.5). */
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { RecipeMissStore } from "../../../../src/core/adapters/filesystem/recipe-miss-store.js";
import type { RecipeMiss } from "../../../../src/core/contracts/types/recipe.js";

const COLLECTION = "code_p";

function miss(intent: string, over: Partial<RecipeMiss> = {}): RecipeMiss {
  return { intent, match: "none", recordedAt: "2026-12-24T00:00:00.000Z", ...over };
}

describe("RecipeMissStore", () => {
  let base: string;
  let dir: string;
  let store: RecipeMissStore;
  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), "recipe-misses-"));
    dir = join(base, "snapshots");
    store = new RecipeMissStore(dir);
  });
  afterEach(() => {
    rmSync(base, { recursive: true, force: true });
  });

  const intents = (): string[] => store.list(COLLECTION).map(({ intent }) => intent);
  const file = (): string => join(dir, "code_p.recipe-misses.jsonl");

  it("creates the directory, keeps one file per collection and lists the newest first", () => {
    store.record(COLLECTION, miss("a"));
    store.record(COLLECTION, miss("b", { match: "possible", firstRecipe: "recipes/x.md", mode: "edit" }));
    store.record("code_other", miss("elsewhere"));

    expect(store.list(COLLECTION)).toEqual([
      miss("b", { match: "possible", firstRecipe: "recipes/x.md", mode: "edit" }),
      miss("a"),
    ]);
    expect(RecipeMissStore.pathFor(dir, COLLECTION)).toBe(file());
    expect(readdirSync(dir).sort()).toEqual(["code_other.recipe-misses.jsonl", "code_p.recipe-misses.jsonl"]);
  });

  it("replaces the older entry of the same intent and path, and keeps the same intent on another path", () => {
    store.record(COLLECTION, miss("a", { relativePath: "src/x.ts" }));
    store.record(COLLECTION, miss("a", { relativePath: "src/y.ts" }));
    store.record(COLLECTION, miss("a"));
    store.record(COLLECTION, miss("a", { relativePath: "src/x.ts", match: "possible", recordedAt: "2026-12-25" }));

    expect(store.list(COLLECTION)).toEqual([
      miss("a", { relativePath: "src/x.ts", match: "possible", recordedAt: "2026-12-25" }),
      miss("a"),
      miss("a", { relativePath: "src/y.ts" }),
    ]);
  });

  it("keeps the newest 500 entries", () => {
    mkdirSync(dir);
    writeFileSync(file(), Array.from({ length: 500 }, (_, i) => `${JSON.stringify(miss(`i${i}`))}\n`).join(""));

    store.record(COLLECTION, miss("new"));

    expect(intents()).toHaveLength(500);
    expect([intents()[0], intents().at(-1)]).toEqual(["new", "i1"]);
  });

  it("skips broken lines and goes on recording", () => {
    store.record(COLLECTION, miss("a"));
    appendFileSync(file(), 'null\n[1]\n{"intent": 7}\n{"intent":"no match","recordedAt":"x"}\n{"intent":"cut of');

    expect(intents()).toEqual(["a"]);
    store.record(COLLECTION, miss("b"));
    expect(intents()).toEqual(["b", "a"]);
  });

  it("keeps the old file when a write fails", () => {
    store.record(COLLECTION, miss("a"));
    chmodSync(file(), 0o444);

    expect(() => {
      store.record(COLLECTION, miss("b"));
    }).toThrow();
    expect(intents()).toEqual(["a"]);
    expect(readdirSync(dir)).toEqual(["code_p.recipe-misses.jsonl"]);
  });

  it("clears the file of one collection, also when there is none", () => {
    store.record(COLLECTION, miss("a"));

    store.clear(COLLECTION);
    store.clear(COLLECTION);

    expect(existsSync(file())).toBe(false);
    expect(store.list(COLLECTION)).toEqual([]);
  });
});
