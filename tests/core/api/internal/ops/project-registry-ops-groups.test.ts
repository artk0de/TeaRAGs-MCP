import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { ProjectRegistryOps } from "../../../../../src/core/api/internal/ops/project-registry-ops.js";
import {
  InvalidParameterError,
  ProjectNameInvalidError,
  ProjectNotRegisteredError,
} from "../../../../../src/core/api/public/errors.js";
import type { RegistryFileV1 } from "../../../../../src/core/contracts/types/registry.js";
import { CollectionRegistry } from "../../../../../src/core/domains/maintenance/registry/collection-registry.js";

/**
 * Project groups through the ops layer (bd tea-rags-mcp-a9b3, spec 2026-12-15
 * §8): members are registered PARENT aliases, an unknown member writes
 * nothing, and `list_projects` shows the groups.
 */
describe("ProjectRegistryOps — project groups", () => {
  let dir: string;
  let registry: CollectionRegistry;
  let ops: ProjectRegistryOps;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "pro-groups-"));
    registry = new CollectionRegistry(dir);
    ops = new ProjectRegistryOps({ registry });
    seedParent("code_web", "/repo/web", "web");
    seedParent("code_api", "/repo/api", "api");
    seedChild("code_web", "docs");
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  function seedParent(collectionName: string, path: string, name: string): void {
    registry.record({
      collectionName,
      path,
      embeddingModel: "m",
      embeddingDimensions: 384,
      qdrantUrl: "http://q",
      indexedAt: "2026-12-01T00:00:00.000Z",
      teaRagsVersion: "1.0.0",
      chunksCount: 10,
    });
    registry.setName(collectionName, name);
  }

  function seedChild(parent: string, childName: string): void {
    const collectionName = `${parent}__${childName}`;
    registry.record({
      collectionName,
      path: "/repo/web",
      embeddingModel: "m",
      embeddingDimensions: 384,
      qdrantUrl: "http://q",
      indexedAt: "2026-12-01T00:00:00.000Z",
      teaRagsVersion: "1.0.0",
      chunksCount: 3,
      parent,
      childName,
      scope: { include: [`${childName}/**`], exclude: [] },
      description: `the ${childName}`,
      collectionType: "docs",
    });
    // A child carrying an alias must still not be a valid group member.
    registry.setName(collectionName, "web-docs");
  }

  function diskGroups(): RegistryFileV1["groups"] {
    return (JSON.parse(readFileSync(join(dir, "registry.json"), "utf-8")) as RegistryFileV1).groups;
  }

  it("registerGroup persists the members and returns them", async () => {
    await expect(ops.registerGroup({ name: "stack", projects: ["web", "api"] })).resolves.toEqual({
      name: "stack",
      projects: ["web", "api"],
    });
    expect(diskGroups()).toEqual({ stack: ["web", "api"] });
  });

  it("re-registering a group overwrites its members", async () => {
    await ops.registerGroup({ name: "stack", projects: ["web", "api"] });
    await ops.registerGroup({ name: "stack", projects: ["api"] });
    expect(diskGroups()).toEqual({ stack: ["api"] });
  });

  it("an unknown member throws ProjectNotRegisteredError naming it, and nothing is written", async () => {
    const err = await ops.registerGroup({ name: "stack", projects: ["web", "ghost"] }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProjectNotRegisteredError);
    expect((err as Error).message).toContain("'ghost'");
    expect(diskGroups()).toBeUndefined();
  });

  it("a child entry's alias is not a valid member", async () => {
    await expect(ops.registerGroup({ name: "stack", projects: ["web-docs"] })).rejects.toBeInstanceOf(
      ProjectNotRegisteredError,
    );
    expect(diskGroups()).toBeUndefined();
  });

  it("an empty member list throws InvalidParameterError", async () => {
    await expect(ops.registerGroup({ name: "stack", projects: [] })).rejects.toBeInstanceOf(InvalidParameterError);
  });

  it("a group name violating PROJECT_NAME_RE throws ProjectNameInvalidError", async () => {
    await expect(ops.registerGroup({ name: "Bad Name", projects: ["web"] })).rejects.toBeInstanceOf(
      ProjectNameInvalidError,
    );
  });

  it("a group name equal to a registered project alias is allowed", async () => {
    await expect(ops.registerGroup({ name: "web", projects: ["web", "api"] })).resolves.toEqual({
      name: "web",
      projects: ["web", "api"],
    });
  });

  it("duplicate members are stored once", async () => {
    await ops.registerGroup({ name: "stack", projects: ["web", "api", "web"] });
    expect(diskGroups()).toEqual({ stack: ["web", "api"] });
  });

  it("unregisterGroup removes the group; idempotent with removed=false", async () => {
    await ops.registerGroup({ name: "stack", projects: ["web"] });
    await expect(ops.unregisterGroup({ name: "stack" })).resolves.toEqual({ name: "stack", removed: true });
    await expect(ops.unregisterGroup({ name: "stack" })).resolves.toEqual({ name: "stack", removed: false });
    expect(diskGroups()).toBeUndefined();
  });

  it("unregistering a member project leaves the group untouched (reported as degraded at search time)", async () => {
    await ops.registerGroup({ name: "stack", projects: ["web", "api"] });
    await ops.unregister({ name: "api" });
    expect(diskGroups()).toEqual({ stack: ["web", "api"] });
  });

  it("listing without project appends the groups", async () => {
    await ops.registerGroup({ name: "stack", projects: ["web", "api"] });
    const listing = await ops.listing({});
    expect(listing.groups).toEqual({ stack: ["web", "api"] });
  });

  it("listing without groups carries no groups key", async () => {
    const listing = await ops.listing({});
    expect(listing).not.toHaveProperty("groups");
  });
});
