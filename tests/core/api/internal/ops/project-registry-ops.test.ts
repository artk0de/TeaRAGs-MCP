import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { validatePath } from "../../../../../src/core/adapters/filesystem/path-canonicalization.js";
import type { QdrantManager } from "../../../../../src/core/adapters/qdrant/client.js";
import { ProjectRegistryOps } from "../../../../../src/core/api/internal/ops/project-registry-ops.js";
import {
  InvalidParameterError,
  MissingArgumentError,
  PathDoesNotExistError,
  ProjectNameInvalidError,
  ProjectNameNotUniqueError,
  ProjectPathAlreadyRegisteredError,
} from "../../../../../src/core/api/public/errors.js";
import { PROJECT_LISTING_COMPACT_FIELDS } from "../../../../../src/core/contracts/types/registry.js";
import { CollectionRegistry } from "../../../../../src/core/domains/maintenance/registry/collection-registry.js";
import { resolveCollectionName } from "../../../../../src/core/primitives/ids/collection-identity.js";

describe("ProjectRegistryOps", () => {
  let dir: string;
  let realPath: string;
  let ops: ProjectRegistryOps;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "pro-"));
    realPath = join(dir, "repo");
    mkdirSync(realPath, { recursive: true });
    writeFileSync(join(realPath, ".keep"), "");
    ops = new ProjectRegistryOps({ registry: new CollectionRegistry(dir) });
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("register() upserts a name and returns collectionName", async () => {
    const out = await ops.register({ path: realPath, name: "alpha" });
    expect(out.collectionName).toMatch(/^code_[a-f0-9]{8}$/);
    expect(out.alreadyIndexed).toBe(false);
  });

  it("register() throws PathDoesNotExistError on missing path", async () => {
    await expect(ops.register({ path: "/no/such/path", name: "x" })).rejects.toThrow(PathDoesNotExistError);
  });

  it("register() throws ProjectNameInvalidError on bad regex", async () => {
    await expect(ops.register({ path: realPath, name: "BAD NAME" })).rejects.toThrow(ProjectNameInvalidError);
  });

  it("register() throws ProjectNameNotUniqueError on duplicate name", async () => {
    const repo2 = join(dir, "repo2");
    mkdirSync(repo2);
    await ops.register({ path: realPath, name: "shared" });
    await expect(ops.register({ path: repo2, name: "shared" })).rejects.toThrow(ProjectNameNotUniqueError);
  });

  /**
   * bd tea-rags-mcp-dxa9w — one path, one entry.
   *
   * A relocation leaves the registry holding a collection the path no longer
   * hashes to (`register` re-points the entry, the data stays put). Asking the
   * HASH what lives at this directory therefore answers "nothing", and the
   * registration used to create a SECOND entry for the same directory —
   * splitting every path-addressed reader between the two with nothing to say
   * which is right. The claim on a path belongs to whoever already holds it.
   */
  describe("a directory another entry already claims", () => {
    const CLAIMED = "code_moved";

    async function seedClaim(name: string | null, chunksCount = 7): Promise<CollectionRegistry> {
      const registry = new CollectionRegistry(dir);
      const canonicalPath = await validatePath(realPath);
      // The premise: the entry's collection is NOT what its path hashes to.
      expect(resolveCollectionName(canonicalPath)).not.toBe(CLAIMED);
      registry.record({
        collectionName: CLAIMED,
        path: canonicalPath,
        embeddingModel: "m",
        embeddingDimensions: 384,
        qdrantUrl: "http://localhost:6333",
        indexedAt: "2026-09-01T00:00:00.000Z",
        teaRagsVersion: "1.0.0",
        chunksCount,
      });
      if (name !== null) registry.setName(CLAIMED, name);
      return registry;
    }

    it("adopts an unnamed entry instead of minting a second one", async () => {
      const registry = await seedClaim(null);

      const out = await new ProjectRegistryOps({ registry }).register({ path: realPath, name: "adopted" });

      expect(out).toEqual({ collectionName: CLAIMED, alreadyIndexed: true });
      expect(registry.findByName("adopted")?.collectionName).toBe(CLAIMED);
      expect(registry.list()).toHaveLength(1);
    });

    it("renames the claimant rather than minting a second entry beside it", async () => {
      // An entry holds ONE name, so re-registering a claimed directory under a
      // new alias renames it — the long-standing `register` behaviour, and it
      // leaves one entry on the directory either way. What used to break the
      // invariant was deriving the collection from the HASH, which recorded a
      // second entry instead of touching this one.
      const registry = await seedClaim("owner");

      const out = await new ProjectRegistryOps({ registry }).register({ path: realPath, name: "renamed" });

      expect(out).toEqual({ collectionName: CLAIMED, alreadyIndexed: true });
      expect(registry.list()).toHaveLength(1);
      expect(registry.findByName("renamed")?.collectionName).toBe(CLAIMED);
      expect(registry.findByName("owner")).toBeNull();
    });

    it("refuses to re-point a stale alias onto a directory another entry holds", async () => {
      // The one route left to TWO entries on one path: the stale-alias
      // re-point (a moved worktree re-registering its name) aimed at a
      // directory that is not free. Its ordinary case — a directory nothing
      // claims — is untouched and covered below.
      const registry = await seedClaim("live");
      registry.record({
        collectionName: "code_ghost",
        path: join(dir, "vanished"),
        embeddingModel: "m",
        embeddingDimensions: 384,
        qdrantUrl: "http://localhost:6333",
        indexedAt: "2026-09-01T00:00:00.000Z",
        teaRagsVersion: "1.0.0",
        chunksCount: 3,
      });
      registry.setName("code_ghost", "ghost");

      await expect(new ProjectRegistryOps({ registry }).register({ path: realPath, name: "ghost" })).rejects.toThrow(
        ProjectPathAlreadyRegisteredError,
      );
      expect(registry.get("code_ghost")?.path).toBe(join(dir, "vanished"));
      expect(registry.list().filter((e) => e.path === registry.get(CLAIMED)?.path)).toHaveLength(1);
    });

    it("names the collection, not a phantom alias, when the claimed directory has no name", async () => {
      // The claimant's collectionName is NOT an alias. Reporting it as one told
      // the operator to "use the existing alias 'code_moved'", which resolves
      // nowhere (bd tea-rags-mcp-dxa9w re-review NEW-3).
      const registry = await seedClaim(null);
      registry.record({
        collectionName: "code_ghost",
        path: join(dir, "vanished"),
        embeddingModel: "m",
        embeddingDimensions: 384,
        qdrantUrl: "http://localhost:6333",
        indexedAt: "2026-09-01T00:00:00.000Z",
        teaRagsVersion: "1.0.0",
        chunksCount: 3,
      });
      registry.setName("code_ghost", "ghost");

      const failure = await new ProjectRegistryOps({ registry })
        .register({ path: realPath, name: "ghost" })
        .then(() => null)
        .catch((e: unknown) => e);

      expect(failure).toBeInstanceOf(ProjectPathAlreadyRegisteredError);
      // Rendered, not just `message`: the hint is a separate field that only
      // `toUserMessage` composes, and it is the half that legitimately says
      // "another alias" — so the claim under test ("this collection name is
      // not an alias") has to be pinned across both.
      const rendered = (failure as ProjectPathAlreadyRegisteredError).toUserMessage();
      expect(rendered).toMatch(/collection 'code_moved' \(no alias\)/);
      expect(rendered).not.toMatch(/alias 'code_moved'/);
      expect(rendered).not.toMatch(/as 'code_moved'/);
    });

    it("still re-points a stale alias onto a directory nothing claims", async () => {
      const registry = new CollectionRegistry(dir);
      registry.record({
        collectionName: "code_ghost",
        path: join(dir, "vanished"),
        embeddingModel: "m",
        embeddingDimensions: 384,
        qdrantUrl: "http://localhost:6333",
        indexedAt: "2026-09-01T00:00:00.000Z",
        teaRagsVersion: "1.0.0",
        chunksCount: 3,
      });
      registry.setName("code_ghost", "ghost");

      const out = await new ProjectRegistryOps({ registry }).register({ path: realPath, name: "ghost" });

      expect(out).toEqual({ collectionName: "code_ghost", alreadyIndexed: true });
      expect(registry.get("code_ghost")?.path).toBe(await validatePath(realPath));
    });

    it("is idempotent when the same alias re-registers its own relocated path", async () => {
      const registry = await seedClaim("moved");

      const out = await new ProjectRegistryOps({ registry }).register({ path: realPath, name: "moved" });

      expect(out).toEqual({ collectionName: CLAIMED, alreadyIndexed: true });
      expect(registry.list()).toHaveLength(1);
    });
  });

  it("list() returns all entries", async () => {
    await ops.register({ path: realPath, name: "alpha" });
    const out = await ops.list();
    expect(out.projects).toHaveLength(1);
    expect(out.projects[0].name).toBe("alpha");
  });

  describe("listing()", () => {
    let repo2: string;
    beforeEach(async () => {
      repo2 = join(dir, "repo2");
      mkdirSync(repo2);
      await ops.register({ path: realPath, name: "alpha" });
      await ops.register({ path: repo2, name: "alphabet" });
    });

    it("pins the compact field list, in wire order", () => {
      expect([...PROJECT_LISTING_COMPACT_FIELDS]).toEqual([
        "name",
        "path",
        "collectionName",
        "chunksCount",
        "indexedAt",
        "codegraphEnabled",
        "worktreeOf",
        "parent",
      ]);
    });

    it("default rows carry only compact fields, in compact order", async () => {
      const out = await ops.listing({});
      expect(out.projects).toHaveLength(2);
      expect(out.empty).toBeUndefined();
      for (const row of out.projects) {
        const keys = Object.keys(row);
        expect(keys).toEqual(PROJECT_LISTING_COMPACT_FIELDS.filter((f) => keys.includes(f)));
        expect(keys).toEqual(expect.arrayContaining(["name", "path", "collectionName"]));
      }
    });

    it("project filter returns that one full record", async () => {
      const out = await ops.listing({ project: "alpha" });
      expect(out.projects).toHaveLength(1);
      expect(out.projects[0]).toEqual(expect.objectContaining({ name: "alpha", teaRagsVersion: expect.any(String) }));
      expect(Object.keys(out.projects[0]).length).toBeGreaterThan(PROJECT_LISTING_COMPACT_FIELDS.length);
    });

    it("unknown alias answers empty with the nearest aliases", async () => {
      const out = await ops.listing({ project: "alph" });
      expect(out.projects).toEqual([]);
      expect(out.empty?.reason).toBe("unknownProject");
      expect(out.empty?.message).toContain("alph");
      expect(out.empty?.suggestions).toEqual(["alpha", "alphabet"]);
    });
  });

  it("unregister() is idempotent (removed=false when missing)", async () => {
    const out1 = await ops.unregister({ name: "nope" });
    expect(out1.removed).toBe(false);
    await ops.register({ path: realPath, name: "alpha" });
    const out2 = await ops.unregister({ name: "alpha" });
    expect(out2.removed).toBe(true);
  });

  describe("unregister() by path (bd tea-rags-mcp-usbb5)", () => {
    /** What `index-codebase <path>` leaves behind: an entry with a path and no alias. */
    async function recordNameless(registry: CollectionRegistry): Promise<string> {
      const canonical = await validatePath(realPath);
      const collectionName = resolveCollectionName(canonical);
      registry.record({
        collectionName,
        path: canonical,
        embeddingModel: "m",
        embeddingDimensions: 1,
        qdrantUrl: "http://q",
        indexedAt: "",
        teaRagsVersion: "",
        chunksCount: 3,
      });
      return collectionName;
    }

    it("removes a nameless entry addressed by its path", async () => {
      const registry = new CollectionRegistry(dir);
      const byPath = new ProjectRegistryOps({ registry });
      const collectionName = await recordNameless(registry);
      expect(await byPath.unregister({ path: realPath })).toEqual({ removed: true });
      expect(registry.get(collectionName)).toBeNull();
    });

    it("resolves the path the way registration does (trailing slash, symlinked spelling)", async () => {
      const registry = new CollectionRegistry(dir);
      const byPath = new ProjectRegistryOps({ registry });
      const collectionName = await recordNameless(registry);
      const link = join(dir, "link");
      symlinkSync(realPath, link);
      expect(byPath.findEntry({ path: `${link}/` })?.collectionName).toBe(collectionName);
      expect(await byPath.unregister({ path: `${link}/` })).toEqual({ removed: true });
    });

    it("is idempotent for a path nothing claims", async () => {
      expect(await ops.unregister({ path: join(dir, "nowhere") })).toEqual({ removed: false });
    });

    it("rejects both name and path", async () => {
      await expect(ops.unregister({ name: "alpha", path: realPath })).rejects.toBeInstanceOf(InvalidParameterError);
    });

    it("rejects neither name nor path", async () => {
      await expect(ops.unregister({})).rejects.toBeInstanceOf(MissingArgumentError);
    });

    it("addresses an entry by its collection name", async () => {
      const registry = new CollectionRegistry(dir);
      const byCollection = new ProjectRegistryOps({ registry });
      const collectionName = await recordNameless(registry);
      expect(await byCollection.unregister({ collection: collectionName })).toEqual({ removed: true });
    });

    it("rejects collection together with name", async () => {
      await expect(ops.unregister({ name: "alpha", collection: "code_x" })).rejects.toBeInstanceOf(
        InvalidParameterError,
      );
    });
  });

  describe("leftover footprint addressing (bd tea-rags-mcp-usbb5 follow-up)", () => {
    function recordAt(registry: CollectionRegistry, collectionName: string, path: string, name?: string): void {
      registry.record({
        collectionName,
        path,
        embeddingModel: "m",
        embeddingDimensions: 1,
        qdrantUrl: "http://q",
        indexedAt: "",
        teaRagsVersion: "",
        chunksCount: 1,
      });
      if (name) registry.setName(collectionName, name);
    }

    it("leftoverAddress is the path when the path still derives the collection", async () => {
      const canonical = await validatePath(realPath);
      const registry = new CollectionRegistry(dir);
      recordAt(registry, resolveCollectionName(canonical), canonical, "alpha");
      const entry = registry.findByName("alpha")!;
      expect(new ProjectRegistryOps({ registry }).leftoverAddress(entry)).toEqual({ path: canonical });
    });

    it("leftoverAddress is the collection when the path no longer derives it", async () => {
      const canonical = await validatePath(realPath);
      const registry = new CollectionRegistry(dir);
      recordAt(registry, "code_moved", canonical, "moved");
      const entry = registry.findByName("moved")!;
      expect(new ProjectRegistryOps({ registry }).leftoverAddress(entry)).toEqual({ collection: "code_moved" });
    });

    it("unclaimedCollectionFor derives the collection of an unregistered path", async () => {
      const canonical = await validatePath(realPath);
      expect(ops.unclaimedCollectionFor({ path: realPath })).toBe(resolveCollectionName(canonical));
      expect(ops.unclaimedCollectionFor({ collection: "code_gone" })).toBe("code_gone");
    });

    it("unclaimedCollectionFor answers null for a name, a registered collection, or one of its generations", async () => {
      const registry = new CollectionRegistry(dir);
      recordAt(registry, "code_live", await validatePath(realPath), "live");
      const withLive = new ProjectRegistryOps({ registry });
      expect(withLive.unclaimedCollectionFor({ name: "gone" })).toBeNull();
      expect(withLive.unclaimedCollectionFor({ collection: "code_live" })).toBeNull();
      expect(withLive.unclaimedCollectionFor({ collection: "code_live_v3" })).toBeNull();
    });
  });

  describe("recoverFromQdrant", () => {
    it("populates registry from Qdrant collections + sample payload", async () => {
      const recDir = mkdtempSync(join(tmpdir(), "rec-"));
      try {
        const registry = new CollectionRegistry(recDir);
        const qdrant = {
          url: "http://localhost:6333",
          listCollections: async () => ["code_abc", "code_def"],
          getCollectionInfo: async (n: string) => ({
            name: n,
            vectorSize: n === "code_abc" ? 384 : 768,
            pointsCount: 0,
            distance: "Cosine" as const,
            hybridEnabled: false,
            status: "green" as const,
            optimizerStatus: "ok",
          }),
          scrollFiltered: async () => [{ id: "x", payload: { embeddingModel: "m-fake" } }],
        };
        const embeddings = {
          getModel: () => "m-fake",
          getDimensions: () => 384,
        };
        const recOps = new ProjectRegistryOps({
          registry,
          qdrant: qdrant as never,
          embeddings: embeddings as never,
          snapshotDir: "/no/snapshots",
        });
        await recOps.recoverFromQdrant();
        const list = registry.list();
        expect(list).toHaveLength(2);
        expect(list.find((e) => e.collectionName === "code_abc")?.embeddingDimensions).toBe(384);
        expect(list.find((e) => e.collectionName === "code_def")?.embeddingDimensions).toBe(768);
        expect(list.find((e) => e.collectionName === "code_abc")?.embeddingModel).toBe("m-fake");
        expect(list.find((e) => e.collectionName === "code_abc")?.qdrantUrl).toBe("http://localhost:6333");
      } finally {
        rmSync(recDir, { recursive: true, force: true });
      }
    });

    it("skips collections already present in registry", async () => {
      const recDir = mkdtempSync(join(tmpdir(), "rec-skip-"));
      try {
        const registry = new CollectionRegistry(recDir);
        registry.record({
          collectionName: "code_abc",
          path: "/existing/path",
          embeddingModel: "existing-model",
          embeddingDimensions: 512,
          qdrantUrl: "http://existing",
          indexedAt: "2026-01-01T00:00:00Z",
          teaRagsVersion: "1.0.0",
          chunksCount: 99,
        });
        const qdrant = {
          url: "http://localhost:6333",
          listCollections: async () => ["code_abc"],
          getCollectionInfo: async () => ({
            name: "code_abc",
            vectorSize: 384,
            pointsCount: 0,
            distance: "Cosine" as const,
            hybridEnabled: false,
            status: "green" as const,
            optimizerStatus: "ok",
          }),
          scrollFiltered: async () => [{ id: "x", payload: { embeddingModel: "m-fake" } }],
        };
        const recOps = new ProjectRegistryOps({ registry, qdrant: qdrant as never });
        await recOps.recoverFromQdrant();
        const entry = registry.get("code_abc");
        expect(entry?.embeddingModel).toBe("existing-model");
        expect(entry?.embeddingDimensions).toBe(512);
        expect(entry?.chunksCount).toBe(99);
      } finally {
        rmSync(recDir, { recursive: true, force: true });
      }
    });

    // bd tea-rags-mcp-9j2cy — a force run builds code_x_v14 off to the side and
    // holds it by its live indexing marker until the alias flips. Recovery must
    // not register that build as a project; a dead build is fair game.
    it("skips a collection an in-flight force run is building, recovers a dead build", async () => {
      const recDir = mkdtempSync(join(tmpdir(), "rec-inflight-"));
      try {
        const registry = new CollectionRegistry(recDir);
        const now = new Date().toISOString();
        const long = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
        const markers: Record<string, Record<string, unknown>> = {
          code_x_v14: { indexingComplete: false, startedAt: now, lastHeartbeat: now },
          code_dead_v3: { indexingComplete: false, startedAt: long, lastHeartbeat: long },
        };
        const qdrant = {
          url: "http://localhost:6333",
          listCollections: async () => ["code_x_v14", "code_dead_v3"],
          getCollectionInfo: async (n: string) => ({
            name: n,
            vectorSize: 384,
            pointsCount: 0,
            distance: "Cosine" as const,
            hybridEnabled: false,
            status: "green" as const,
            optimizerStatus: "ok",
          }),
          scrollFiltered: async () => [],
          countPoints: async () => 0,
          getPoint: async (collection: string) => (markers[collection] ? { payload: markers[collection] } : null),
        };
        const recOps = new ProjectRegistryOps({ registry, qdrant: qdrant as never });
        await recOps.recoverFromQdrant();
        expect(registry.list().map((e) => e.collectionName)).toEqual(["code_dead_v3"]);
      } finally {
        rmSync(recDir, { recursive: true, force: true });
      }
    });

    it("throws if recoverFromQdrant called without qdrant injected", async () => {
      const recDir = mkdtempSync(join(tmpdir(), "rec2-"));
      try {
        const recOps = new ProjectRegistryOps({ registry: new CollectionRegistry(recDir) });
        await expect(recOps.recoverFromQdrant()).rejects.toThrow();
      } finally {
        rmSync(recDir, { recursive: true, force: true });
      }
    });

    // Marker-payload branches in recoverFromQdrant (lines 262, 265, 267) were
    // previously uncovered — the original recovery test only supplied
    // embeddingModel. These cases exercise each conditional assignment so a
    // future regression that drops one branch fails loudly.
    it("recovers teaRagsVersion from marker payload", async () => {
      const recDir = mkdtempSync(join(tmpdir(), "rec-ver-"));
      try {
        const registry = new CollectionRegistry(recDir);
        const qdrant = {
          url: "http://localhost:6333",
          listCollections: async () => ["code_ver"],
          getCollectionInfo: async () => ({
            name: "code_ver",
            vectorSize: 384,
            pointsCount: 0,
            distance: "Cosine" as const,
            hybridEnabled: false,
            status: "green" as const,
            optimizerStatus: "ok",
          }),
          scrollFiltered: async () => [
            {
              id: "x",
              payload: {
                embeddingModel: "jina-v2",
                teaRagsVersion: "1.42.0",
              },
            },
          ],
          countPoints: async () => 5,
        };
        const recOps = new ProjectRegistryOps({ registry, qdrant: qdrant as never });
        await recOps.recoverFromQdrant();
        const entry = registry.get("code_ver");
        expect(entry?.teaRagsVersion).toBe("1.42.0");
        expect(entry?.embeddingModel).toBe("jina-v2");
        expect(entry?.chunksCount).toBe(5);
      } finally {
        rmSync(recDir, { recursive: true, force: true });
      }
    });

    it("recovers indexedAt from marker payload (preferred over completedAt)", async () => {
      const recDir = mkdtempSync(join(tmpdir(), "rec-ia-"));
      try {
        const registry = new CollectionRegistry(recDir);
        const qdrant = {
          url: "http://localhost:6333",
          listCollections: async () => ["code_ia"],
          getCollectionInfo: async () => ({
            name: "code_ia",
            vectorSize: 384,
            pointsCount: 0,
            distance: "Cosine" as const,
            hybridEnabled: false,
            status: "green" as const,
            optimizerStatus: "ok",
          }),
          scrollFiltered: async () => [
            {
              id: "x",
              payload: {
                indexedAt: "2026-05-20T10:00:00.000Z",
                // completedAt also present — indexedAt MUST win.
                completedAt: "2026-04-01T00:00:00.000Z",
              },
            },
          ],
          countPoints: async () => 3,
        };
        const recOps = new ProjectRegistryOps({ registry, qdrant: qdrant as never });
        await recOps.recoverFromQdrant();
        const entry = registry.get("code_ia");
        expect(entry?.indexedAt).toBe("2026-05-20T10:00:00.000Z");
      } finally {
        rmSync(recDir, { recursive: true, force: true });
      }
    });

    it("falls back to completedAt when indexedAt is absent", async () => {
      const recDir = mkdtempSync(join(tmpdir(), "rec-ca-"));
      try {
        const registry = new CollectionRegistry(recDir);
        const qdrant = {
          url: "http://localhost:6333",
          listCollections: async () => ["code_ca"],
          getCollectionInfo: async () => ({
            name: "code_ca",
            vectorSize: 384,
            pointsCount: 0,
            distance: "Cosine" as const,
            hybridEnabled: false,
            status: "green" as const,
            optimizerStatus: "ok",
          }),
          scrollFiltered: async () => [
            {
              id: "x",
              payload: {
                completedAt: "2026-04-15T12:00:00.000Z",
              },
            },
          ],
          countPoints: async () => 2,
        };
        const recOps = new ProjectRegistryOps({ registry, qdrant: qdrant as never });
        await recOps.recoverFromQdrant();
        const entry = registry.get("code_ca");
        expect(entry?.indexedAt).toBe("2026-04-15T12:00:00.000Z");
      } finally {
        rmSync(recDir, { recursive: true, force: true });
      }
    });

    it("records qdrantEmbedded=true from the live Qdrant manager (embedded daemon)", async () => {
      // Symmetric with recordRegistryEntry: recover must remember WHETHER the
      // collection lives on the embedded daemon, not just its (ephemeral) URL —
      // otherwise the recovered entry has no flag and a later index-codebase
      // run pins the daemon's stale port. See tea-rags-mcp-jo5yj.
      const recDir = mkdtempSync(join(tmpdir(), "rec-emb-"));
      try {
        const registry = new CollectionRegistry(recDir);
        const qdrant = {
          url: "http://127.0.0.1:57331",
          isEmbedded: true,
          listCollections: async () => ["code_emb"],
          getCollectionInfo: async () => ({
            name: "code_emb",
            vectorSize: 384,
            pointsCount: 0,
            distance: "Cosine" as const,
            hybridEnabled: false,
            status: "green" as const,
            optimizerStatus: "ok",
          }),
          scrollFiltered: async () => [{ id: "x", payload: { embeddingModel: "m" } }],
          countPoints: async () => 1,
        };
        const recOps = new ProjectRegistryOps({ registry, qdrant: qdrant as never });
        await recOps.recoverFromQdrant();
        expect(registry.get("code_emb")?.qdrantEmbedded).toBe(true);
        // The daemon's port is ephemeral: persisting it pins a dead address on
        // the next daemon restart (bd tea-rags-mcp-lzynm). Only the sentinel is durable.
        expect(registry.get("code_emb")?.qdrantUrl).toBe("embedded");
      } finally {
        rmSync(recDir, { recursive: true, force: true });
      }
    });

    it("records qdrantEmbedded=false from an external Qdrant manager", async () => {
      const recDir = mkdtempSync(join(tmpdir(), "rec-ext-"));
      try {
        const registry = new CollectionRegistry(recDir);
        const qdrant = {
          url: "http://localhost:6333",
          isEmbedded: false,
          listCollections: async () => ["code_ext"],
          getCollectionInfo: async () => ({
            name: "code_ext",
            vectorSize: 384,
            pointsCount: 0,
            distance: "Cosine" as const,
            hybridEnabled: false,
            status: "green" as const,
            optimizerStatus: "ok",
          }),
          scrollFiltered: async () => [{ id: "x", payload: { embeddingModel: "m" } }],
          countPoints: async () => 1,
        };
        const recOps = new ProjectRegistryOps({ registry, qdrant: qdrant as never });
        await recOps.recoverFromQdrant();
        expect(registry.get("code_ext")?.qdrantEmbedded).toBe(false);
        expect(registry.get("code_ext")?.qdrantUrl).toBe("http://localhost:6333");
      } finally {
        rmSync(recDir, { recursive: true, force: true });
      }
    });
  });

  describe("register() backend address (bd tea-rags-mcp-lzynm)", () => {
    function liveQdrant(url: string, isEmbedded: boolean): QdrantManager {
      return {
        url,
        isEmbedded,
        collectionExists: vi.fn().mockResolvedValue(true),
        countPoints: vi.fn().mockResolvedValue(0),
        getCollectionInfo: vi.fn().mockResolvedValue({ vectorSize: 384 }),
        scrollFiltered: vi.fn().mockResolvedValue([]),
      } as unknown as QdrantManager;
    }

    it("persists the embedded sentinel, never the daemon's ephemeral port", async () => {
      const registry = new CollectionRegistry(dir);
      await new ProjectRegistryOps({ registry, qdrant: liveQdrant("http://127.0.0.1:58372", true) }).register({
        path: realPath,
        name: "alpha",
      });

      const stored = registry.list()[0];
      expect(stored.qdrantUrl).toBe("embedded");
      expect(stored.qdrantEmbedded).toBe(true);
    });

    it("persists an external Qdrant's address as-is", async () => {
      const registry = new CollectionRegistry(dir);
      await new ProjectRegistryOps({ registry, qdrant: liveQdrant("http://qdrant.internal:6333", false) }).register({
        path: realPath,
        name: "alpha",
      });

      const stored = registry.list()[0];
      expect(stored.qdrantUrl).toBe("http://qdrant.internal:6333");
      expect(stored.qdrantEmbedded).toBe(false);
    });
  });

  describe("tryEnrichFromQdrant honesty (audit #14)", () => {
    it("leaves indexedAt empty when marker payload is absent (no fake Date.now stamp)", async () => {
      const qdrant = {
        url: "http://localhost:6333",
        collectionExists: vi.fn().mockResolvedValue(true),
        countPoints: vi.fn().mockResolvedValue(42), // non-zero chunks
        getCollectionInfo: vi.fn().mockResolvedValue({ vectorSize: 384 }),
        scrollFiltered: vi.fn().mockResolvedValue([]), // no marker
      } as unknown as QdrantManager;

      const registry = new CollectionRegistry(dir);
      const opsWithQdrant = new ProjectRegistryOps({ registry, qdrant });
      await opsWithQdrant.register({ path: realPath, name: "alpha" });

      const stored = registry.list()[0];
      // Old code: stamped new Date() here. New code: leaves "" honestly.
      expect(stored.indexedAt).toBe("");
      // Sanity: not a freshly-minted 2026-XX timestamp.
      expect(stored.indexedAt).not.toMatch(/^2026-/);
    });

    it("preserves marker-derived indexedAt when payload has it", async () => {
      const qdrant = {
        url: "http://localhost:6333",
        collectionExists: vi.fn().mockResolvedValue(true),
        countPoints: vi.fn().mockResolvedValue(42),
        getCollectionInfo: vi.fn().mockResolvedValue({ vectorSize: 384 }),
        scrollFiltered: vi.fn().mockResolvedValue([
          {
            payload: {
              embeddingModel: "jina-v2",
              teaRagsVersion: "1.25.0",
              indexedAt: "2026-05-01T00:00:00.000Z",
              _type: "indexing_metadata",
            },
          },
        ]),
      } as unknown as QdrantManager;

      const registry = new CollectionRegistry(dir);
      const opsWithQdrant = new ProjectRegistryOps({ registry, qdrant });
      await opsWithQdrant.register({ path: realPath, name: "beta" });

      const stored = registry.list()[0];
      expect(stored.indexedAt).toBe("2026-05-01T00:00:00.000Z");
      expect(stored.embeddingModel).toBe("jina-v2");
      expect(stored.teaRagsVersion).toBe("1.25.0");
    });

    it("falls back to completedAt when only completedAt is set", async () => {
      const qdrant = {
        url: "http://localhost:6333",
        collectionExists: vi.fn().mockResolvedValue(true),
        countPoints: vi.fn().mockResolvedValue(42),
        getCollectionInfo: vi.fn().mockResolvedValue({ vectorSize: 384 }),
        scrollFiltered: vi.fn().mockResolvedValue([
          {
            payload: {
              embeddingModel: "jina-v2",
              completedAt: "2026-05-02T00:00:00.000Z",
              _type: "indexing_metadata",
            },
          },
        ]),
      } as unknown as QdrantManager;

      const registry = new CollectionRegistry(dir);
      const opsWithQdrant = new ProjectRegistryOps({ registry, qdrant });
      await opsWithQdrant.register({ path: realPath, name: "gamma" });

      const stored = registry.list()[0];
      expect(stored.indexedAt).toBe("2026-05-02T00:00:00.000Z");
    });
  });
});
