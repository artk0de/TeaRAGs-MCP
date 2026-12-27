/**
 * `resolve-codegraph-residual --collection` (bd tea-rags-mcp-bp46g.10): the
 * pass runs on a declared sub-collection, resolved by the rule every
 * `project + collection` reader shares, with the child's effective env.
 */

import { describe, expect, it, vi } from "vitest";
import yargs from "yargs";

import {
  resolveCodegraphResidualCommand,
  resolveResidualTarget,
  runResolveCodegraphResidual,
} from "../../../src/cli/commands/resolve-codegraph-residual.js";
import { skippedResidualReport } from "../../../src/core/api/internal/ops/residual-resolve-port.js";
import { UnknownSubCollectionError } from "../../../src/core/api/public/errors.js";
import type { CollectionEntry, RegistryLookup } from "../../../src/core/contracts/types/registry.js";

const ROOT = "/repo/app";

function entry(fields: Partial<CollectionEntry> & Pick<CollectionEntry, "collectionName" | "path">): CollectionEntry {
  return {
    name: null,
    embeddingModel: "m",
    embeddingDimensions: 8,
    qdrantUrl: "http://localhost:6333",
    indexedAt: "2026-12-17T00:00:00.000Z",
    teaRagsVersion: "1.53.0",
    chunksCount: 1,
    ...fields,
  };
}

const entries = [
  entry({ collectionName: "code_app", name: "app", path: ROOT }),
  entry({ collectionName: "code_app__docs", path: ROOT, parent: "code_app", childName: "docs" }),
];

const registry: RegistryLookup = {
  findByName: (name) => entries.find((e) => e.name === name) ?? null,
  findByPath: (path) => entries.find((e) => e.path === path && e.parent === undefined) ?? null,
  list: () => entries,
  get: (collectionName) => entries.find((e) => e.collectionName === collectionName) ?? null,
};

const projectConfigOf = () => ({
  readEnv: () => ({ env: {} }) as never,
  readCollections: () =>
    ({
      main: {},
      collections: [
        { name: "docs", type: "docs", include: ["docs/**"], exclude: [], env: { CODEGRAPH_ENABLED: "false" } },
      ],
    }) as never,
});

/** Strict, so an undeclared option fails instead of passing through. */
function parse(argv: string[]): Record<string, unknown> {
  let failure: string | undefined;
  const parsed = yargs([])
    .command({ ...resolveCodegraphResidualCommand, handler: () => undefined })
    .strict()
    .exitProcess(false)
    .fail((msg: string) => {
      failure = msg;
    })
    .parse(argv) as Record<string, unknown>;
  if (failure !== undefined) throw new Error(failure);
  return parsed;
}

describe("resolve-codegraph-residual --collection (bp46g.10)", () => {
  it("parses the flag", () => {
    expect(parse(["resolve-codegraph-residual", "--model", "kev", "--collection", "docs"])).toMatchObject({
      collection: "docs",
    });
  });

  it("runs the pass on the resolved child collection", async () => {
    const resolveCodegraphResidual = vi.fn().mockResolvedValue(skippedResidualReport("", "ask"));

    await runResolveCodegraphResidual(
      { path: ROOT, model: "kev", collectionName: "code_app__docs" },
      { createContext: async () => ({ resolveCodegraphResidual }), write: () => undefined },
    );

    expect(resolveCodegraphResidual).toHaveBeenCalledWith(ROOT, "kev", {
      mode: "ask",
      collectionName: "code_app__docs",
    });
  });

  it("resolves a declared child next to the path and seeds the child's declaration env", () => {
    const target = resolveResidualTarget(registry, { path: ROOT, collection: "docs" }, {}, projectConfigOf);

    expect(target.collectionName).toBe("code_app__docs");
    expect(target.overlay.CODEGRAPH_ENABLED).toBe("false");
  });

  it("applies the child's type defaults, like its index run", () => {
    const undeclared = () => ({
      readEnv: () => ({ env: {}, sourceOf: {} }) as never,
      readCollections: () =>
        ({
          main: {},
          collections: [{ name: "docs", type: "docs", include: ["docs/**"], exclude: [], env: {} }],
        }) as never,
    });

    const { overlay } = resolveResidualTarget(registry, { path: ROOT, collection: "docs" }, {}, undeclared);

    expect(overlay.CODEGRAPH_ENABLED).toBe("false");
  });

  it("resolves the child next to a project alias", () => {
    const target = resolveResidualTarget(
      registry,
      { project: "app", path: "/elsewhere", collection: "docs" },
      {},
      projectConfigOf,
    );

    expect(target.collectionName).toBe("code_app__docs");
  });

  it("main names the project's own collection", () => {
    expect(
      resolveResidualTarget(registry, { path: ROOT, collection: "main" }, {}, projectConfigOf).collectionName,
    ).toBe("code_app");
  });

  it("an undeclared name is refused with the typed error", () => {
    expect(() => resolveResidualTarget(registry, { path: ROOT, collection: "nope" }, {}, projectConfigOf)).toThrow(
      UnknownSubCollectionError,
    );
  });

  it("no --collection leaves the target to the path", () => {
    expect(resolveResidualTarget(registry, { path: ROOT }, {}, projectConfigOf).collectionName).toBeUndefined();
  });
});
