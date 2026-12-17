import { describe, expect, it } from "vitest";

import { fixturePhysicalCollectionName } from "../../__helpers__/collection-identity.js";
import {
  classifyCollectionFootprints,
  type FootprintInventory,
} from "../../../../src/core/domains/maintenance/footprint/census.js";

type InventoryInput = Partial<Omit<FootprintInventory, "physicalCollections" | "codegraphGenerations">> & {
  physicalCollections?: string[];
  codegraphGenerations?: string[];
};

function inventory(over: InventoryInput = {}): FootprintInventory {
  const { physicalCollections = [], codegraphGenerations = [], ...rest } = over;
  return {
    aliases: [],
    registrations: [],
    storeLogicals: [],
    inUse: new Map(),
    ...rest,
    physicalCollections: physicalCollections.map(fixturePhysicalCollectionName),
    codegraphGenerations: codegraphGenerations.map(fixturePhysicalCollectionName),
  };
}

/** The Rails migration-scope companion `<owner>_migrations` of `code_live`, alias + generation + snapshot. */
const companionOf = (owner: string): InventoryInput => ({
  physicalCollections: [`${owner}_migrations_v1`],
  aliases: [{ aliasName: `${owner}_migrations`, collectionName: `${owner}_migrations_v1` }],
  storeLogicals: [`${owner}_migrations`],
});

function merge(...parts: InventoryInput[]): InventoryInput {
  return {
    physicalCollections: parts.flatMap((p) => p.physicalCollections ?? []),
    aliases: parts.flatMap((p) => p.aliases ?? []),
    registrations: parts.flatMap((p) => p.registrations ?? []),
    codegraphGenerations: parts.flatMap((p) => p.codegraphGenerations ?? []),
    storeLogicals: parts.flatMap((p) => p.storeLogicals ?? []),
  };
}

describe("classifyCollectionFootprints — <owner>_migrations companion (2ji26)", () => {
  it("does not report the companion of a registered, live owner", () => {
    const owner: InventoryInput = {
      physicalCollections: ["code_live_v2"],
      aliases: [{ aliasName: "code_live", collectionName: "code_live_v2" }],
      registrations: [{ collectionName: "code_live", name: "live", path: "/repo", pathExists: true }],
      storeLogicals: ["code_live"],
    };

    expect(classifyCollectionFootprints(inventory(merge(owner, companionOf("code_live"))))).toEqual([]);
  });

  it("does not report the companion of an owner that only has a Qdrant collection", () => {
    const owner: InventoryInput = { physicalCollections: ["code_bare_v1"] };

    const findings = classifyCollectionFootprints(inventory(merge(owner, companionOf("code_bare"))));

    expect(findings.map((f) => f.logicalName)).toEqual(["code_bare"]);
  });

  it("lets a dead owner's collection purge carry its companion instead of a second finding", () => {
    const owner: InventoryInput = {
      physicalCollections: ["code_gone_v1"],
      aliases: [{ aliasName: "code_gone", collectionName: "code_gone_v1" }],
      registrations: [{ collectionName: "code_gone", name: null, path: "/missing", pathExists: false }],
    };

    const findings = classifyCollectionFootprints(inventory(merge(owner, companionOf("code_gone"))));

    expect(findings.map((f) => [f.findingClass, f.logicalName])).toEqual([["dead-registration", "code_gone"]]);
  });

  it("still reports a companion whose owner is gone entirely", () => {
    const findings = classifyCollectionFootprints(inventory(companionOf("code_absent")));

    expect(findings).toEqual([
      expect.objectContaining({
        findingClass: "unregistered-alias",
        logicalName: "code_absent_migrations",
        action: { kind: "collection", logicalName: "code_absent_migrations" },
      }),
    ]);
  });
});
