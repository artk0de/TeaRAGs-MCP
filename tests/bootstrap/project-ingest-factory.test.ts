/**
 * ProjectIngestFactory — per-request registry env for an index run.
 *
 * The MCP server is long-lived with a fixed process env, so a project's
 * recorded tuning can only reach its index run through the facade the run is
 * handed. These tests pin that the resolution happens per path, that ambient
 * env still wins, and — the load-bearing one — that it is done WITHOUT touching
 * process.env, so two projects indexing concurrently cannot clobber each other
 * (tea-rags-mcp-pmfm4).
 */

import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { parseAppConfigZod } from "../../src/bootstrap/config/parse.js";
import { ProjectIngestFactory } from "../../src/bootstrap/project-ingest-factory.js";
import { ProjectConfigDir } from "../../src/core/adapters/filesystem/project-config-dir.js";
import { ProjectConfigError } from "../../src/core/adapters/filesystem/project-config-errors.js";
import type { ProjectConfigEnv } from "../../src/core/contracts/types/project-config.js";
import type { CollectionEntry } from "../../src/core/contracts/types/registry.js";

function entry(over: Partial<CollectionEntry>): CollectionEntry {
  return {
    collectionName: "code_x",
    path: "/repo",
    name: null,
    embeddingModel: "jina-v2",
    embeddingDimensions: 768,
    qdrantUrl: "http://127.0.0.1:6333",
    indexedAt: "2026-06-01T00:00:00Z",
    teaRagsVersion: "1.31.1",
    chunksCount: 10,
    ...over,
  };
}

interface FakeRegistry {
  findByName: (n: string) => CollectionEntry | null;
  findByPath: (p: string) => CollectionEntry | null;
  list: () => CollectionEntry[];
  get: (collectionName: string) => CollectionEntry | null;
}

/** Registry serving one entry per path, with no cross-path fallback. */
function registryOf(entries: CollectionEntry[]): FakeRegistry {
  return {
    findByName: (n) => entries.find((e) => e.name === n) ?? null,
    findByPath: (p) => entries.find((e) => e.path === p) ?? null,
    list: () => entries,
    get: (c) => entries.find((e) => e.collectionName === c) ?? null,
  };
}

/** Marker facade — identity is all these tests assert on. */
const facade = (id: string): { id: string } => ({ id });

describe("ProjectIngestFactory", () => {
  it("builds the ingest facade from the target project's registry env", async () => {
    const seen: Record<string, string>[] = [];
    const factory = new ProjectIngestFactory({
      registry: registryOf([entry({ path: "/repo/alpha", env: { INGEST_CHUNK_OVERLAP: "450" } })]),
      processIngest: facade("process") as never,
      buildIngest: (env) => {
        seen.push(env);
        return facade("alpha") as never;
      },
      ambientEnv: { INGEST_PIPELINE_CONCURRENCY: "2" },
    });

    const resolved = await factory.forPath("/repo/alpha");

    expect(resolved).toEqual(facade("alpha"));
    expect(seen).toHaveLength(1);
    expect(seen[0].INGEST_CHUNK_OVERLAP).toBe("450");
  });

  it("seeds a NEW project with another repository's backend only, never its indexing env (bd tea-rags-mcp-h4l6k)", async () => {
    const seen: Record<string, string>[] = [];
    const factory = new ProjectIngestFactory({
      registry: registryOf([
        entry({
          path: "/repo/alpha",
          env: {
            TRAJECTORY_GIT_CHUNK_MAX_FILE_LINES: "777",
            CODE_TEST_PATHS: "spec/**",
            EMBEDDING_PROVIDER: "onnx",
            QDRANT_TUNE_UPSERT_BATCH_SIZE: "64",
          },
        }),
      ]),
      processIngest: facade("process") as never,
      buildIngest: (env) => {
        seen.push(env);
        return facade("borrowed") as never;
      },
      ambientEnv: {},
    });

    await factory.forPath("/repo/brand-new");

    expect(seen).toHaveLength(1);
    expect(seen[0]).not.toHaveProperty("TRAJECTORY_GIT_CHUNK_MAX_FILE_LINES");
    expect(seen[0]).not.toHaveProperty("CODE_TEST_PATHS");
    expect(seen[0]).toMatchObject({
      EMBEDDING_PROVIDER: "onnx",
      EMBEDDING_MODEL: "jina-v2",
      QDRANT_TUNE_UPSERT_BATCH_SIZE: "64",
      QDRANT_URL: "http://127.0.0.1:6333",
    });
  });

  it("reuses the process-wide facade when the registry has no entry for the path", async () => {
    let built = 0;
    const factory = new ProjectIngestFactory({
      registry: registryOf([]),
      processIngest: facade("process") as never,
      buildIngest: () => {
        built += 1;
        return facade("scoped") as never;
      },
      ambientEnv: {},
    });

    expect(await factory.forPath("/repo/unknown")).toEqual(facade("process"));
    expect(built).toBe(0);
  });

  it("reuses the process-wide facade when the ambient env already carries every registered value", async () => {
    // The CLI worker's situation: its env was seeded from the registry before
    // the fork, so replay has nothing left to contribute and the run must stay
    // on the single composition-root facade.
    let built = 0;
    const factory = new ProjectIngestFactory({
      registry: registryOf([entry({ path: "/repo/alpha", env: { INGEST_CHUNK_OVERLAP: "450" } })]),
      processIngest: facade("process") as never,
      buildIngest: () => {
        built += 1;
        return facade("scoped") as never;
      },
      ambientEnv: {
        INGEST_CHUNK_OVERLAP: "450",
        EMBEDDING_MODEL: "jina-v2",
        QDRANT_URL: "http://127.0.0.1:6333",
      },
    });

    expect(await factory.forPath("/repo/alpha")).toEqual(facade("process"));
    expect(built).toBe(0);
  });

  it("lets the ambient env override the registered value, matching CLI precedence", async () => {
    const seen: Record<string, string>[] = [];
    const factory = new ProjectIngestFactory({
      registry: registryOf([
        entry({
          path: "/repo/alpha",
          env: { INGEST_CHUNK_OVERLAP: "450", INGEST_PIPELINE_CONCURRENCY: "6" },
          // A throughput-tuned key replays only as an operator pin (bd tea-rags-mcp-y1ynz).
          operatorPinnedEnvKeys: ["INGEST_PIPELINE_CONCURRENCY"],
        }),
      ]),
      processIngest: facade("process") as never,
      buildIngest: (env) => {
        seen.push(env);
        return facade("alpha") as never;
      },
      ambientEnv: { INGEST_CHUNK_OVERLAP: "300" },
    });

    await factory.forPath("/repo/alpha", { mode: "rebuild" });

    expect(seen[0].INGEST_CHUNK_OVERLAP).toBe("300");
    expect(seen[0].INGEST_PIPELINE_CONCURRENCY).toBe("6");
  });

  it("hands back-to-back runs of one project the same facade", async () => {
    // The facade owns the run state a repeat index depends on — the enrichment
    // coordinator, its background settle promise, the stats-refresh hook. A
    // fresh one per request would strand the previous run's enrichment.
    let built = 0;
    const factory = new ProjectIngestFactory({
      registry: registryOf([entry({ path: "/repo/alpha", env: { INGEST_CHUNK_OVERLAP: "450" } })]),
      processIngest: facade("process") as never,
      buildIngest: () => {
        built += 1;
        return facade(`scoped-${built}`) as never;
      },
      ambientEnv: {},
    });

    const first = await factory.forPath("/repo/alpha");
    const second = await factory.forPath("/repo/alpha");

    expect(second).toBe(first);
    expect(built).toBe(1);
  });

  it("gives projects with different registered env their own facade", async () => {
    const factory = new ProjectIngestFactory({
      registry: registryOf([
        entry({ path: "/repo/alpha", env: { INGEST_CHUNK_OVERLAP: "450" } }),
        entry({ path: "/repo/beta", env: { INGEST_CHUNK_OVERLAP: "300" } }),
      ]),
      processIngest: facade("process") as never,
      buildIngest: (env) => facade(`scoped-${env.INGEST_CHUNK_OVERLAP}`) as never,
      ambientEnv: {},
    });

    expect(await factory.forPath("/repo/alpha")).toEqual(facade("scoped-450"));
    expect(await factory.forPath("/repo/beta")).toEqual(facade("scoped-300"));
  });

  it("keeps two overlapping index runs on different projects from clobbering each other", async () => {
    // The failure this pins: applying per-project env by writing process.env
    // for the duration of a run. Both runs are held open at the same time, so a
    // process-global write would leak into the other run and into the server
    // process itself. Each run therefore re-reads its overlap AFTER the
    // interleave, and both sample process.env while the other run is live.
    const overlapAtEnd: Record<string, string | undefined> = {};
    const processEnvDuringRun: Record<string, string | undefined> = {};
    let releaseBoth: () => void = () => {};
    const bothStarted = new Promise<void>((resolve) => {
      releaseBoth = resolve;
    });

    const factory = new ProjectIngestFactory({
      registry: registryOf([
        entry({ path: "/repo/alpha", env: { INGEST_CHUNK_OVERLAP: "450", INGEST_PIPELINE_CONCURRENCY: "6" } }),
        entry({ path: "/repo/beta", env: { INGEST_CHUNK_OVERLAP: "300", INGEST_PIPELINE_CONCURRENCY: "2" } }),
      ]),
      processIngest: facade("process") as never,
      buildIngest: (env) =>
        ({
          indexCodebase: async (target: string) => {
            await bothStarted;
            overlapAtEnd[target] = env.INGEST_CHUNK_OVERLAP;
            processEnvDuringRun[target] = process.env.INGEST_CHUNK_OVERLAP;
          },
        }) as never,
      ambientEnv: {},
    });

    const runs = Promise.all([
      (
        (await factory.forPath("/repo/alpha")) as unknown as { indexCodebase: (p: string) => Promise<void> }
      ).indexCodebase("/repo/alpha"),
      (
        (await factory.forPath("/repo/beta")) as unknown as { indexCodebase: (p: string) => Promise<void> }
      ).indexCodebase("/repo/beta"),
    ]);
    releaseBoth();
    await runs;

    expect(overlapAtEnd["/repo/alpha"]).toBe("450");
    expect(overlapAtEnd["/repo/beta"]).toBe("300");
    expect(processEnvDuringRun["/repo/alpha"]).toBeUndefined();
    expect(processEnvDuringRun["/repo/beta"]).toBeUndefined();
    expect(process.env.INGEST_CHUNK_OVERLAP).toBeUndefined();
  });
});

describe("ProjectIngestFactory in an MCP server process (tea-rags-mcp-o0qsw)", () => {
  // The server's spawn env is configured once for every project it serves, so
  // it is every project's DEFAULT, not this project's override. Before the fix
  // a server started with CODE_CHUNK_SIZE=2000 re-chunked a project stamped at
  // 4500 on its next incremental run — a mixed chunk set with no error.
  const SERVER_ENV = {
    EMBEDDING_MODEL: "jina-v2",
    QDRANT_URL: "http://127.0.0.1:6333",
    CODE_CHUNK_SIZE: "2000",
    TRAJECTORY_GIT_LOG_MAX_AGE_MONTHS: "24",
    INGEST_TUNE_CHUNKER_POOL_SIZE: "8",
  };

  function serverFactoryFor(
    entries: CollectionEntry[],
    serverEnv: NodeJS.ProcessEnv = SERVER_ENV,
  ): { factory: ProjectIngestFactory; seen: Record<string, string>[] } {
    const seen: Record<string, string>[] = [];
    const factory = new ProjectIngestFactory({
      registry: registryOf(entries),
      processIngest: facade("process") as never,
      buildIngest: (env) => {
        seen.push(env);
        return facade(`scoped-${seen.length}`) as never;
      },
      ambientEnv: serverEnv,
    });
    return { factory, seen };
  }

  it("builds a registered project with its own stamped index shape, and the server's runtime tuning", async () => {
    const { factory, seen } = serverFactoryFor([
      entry({
        path: "/repo/taxdome",
        env: {
          INGEST_CHUNK_SIZE: "4500",
          TRAJECTORY_GIT_LOG_MAX_AGE_MONTHS: "18",
          INGEST_TUNE_CHUNKER_POOL_SIZE: "4",
        },
      }),
    ]);

    void factory.forPath("/repo/taxdome");
    const config = parseAppConfigZod(seen[0]);

    expect(config.ingest.chunkSize).toBe(4500);
    expect(config.trajectoryGit.logMaxAgeMonths).toBe(18);
    expect(config.ingest.tune.chunkerPoolSize).toBe(8);
  });

  it("lets a legacy alias spelling in the stamp beat the server's canonical one", async () => {
    const { factory, seen } = serverFactoryFor(
      [entry({ path: "/repo/legacy", tuning: { CODE_CHUNK_OVERLAP: "300" } })],
      { INGEST_CHUNK_OVERLAP: "450" },
    );

    void factory.forPath("/repo/legacy");

    expect(parseAppConfigZod(seen[0]).ingest.chunkOverlap).toBe(300);
  });

  it("keeps handing out the process facade when the server env already carries every stamped value", async () => {
    const { factory, seen } = serverFactoryFor([
      entry({
        path: "/repo/tea-rags",
        env: { INGEST_CHUNK_SIZE: "2000", TRAJECTORY_GIT_LOG_MAX_AGE_MONTHS: "24" },
      }),
    ]);

    expect(await factory.forPath("/repo/tea-rags")).toEqual(facade("process"));
    expect(seen).toHaveLength(0);
  });

  // Round-4 P1: a READER of a project's index (the working tree's on-demand git
  // signals) must compute with the config that index was written with, by the
  // same resolution an index run of the project takes.
  it("hands a reader of a project's index the env its index runs resolve to", async () => {
    const { factory } = serverFactoryFor(
      [
        entry({
          path: "/repo/self",
          env: { TRAJECTORY_GIT_LOG_MAX_AGE_MONTHS: "36", TRAJECTORY_GIT_CHUNK_MAX_AGE_MONTHS: "3" },
        }),
      ],
      { EMBEDDING_MODEL: "jina-v2", TRAJECTORY_GIT_LOG_MAX_AGE_MONTHS: "6" },
    );

    const own = parseAppConfigZod(factory.envForPath("/repo/self"));
    const unregistered = parseAppConfigZod(factory.envForPath("/repo/unknown"));

    expect(own.trajectoryGit.logMaxAgeMonths).toBe(36);
    expect(own.trajectoryGit.chunkMaxAgeMonths).toBe(3);
    expect(unregistered.trajectoryGit.logMaxAgeMonths).toBe(6);
  });

  it("lets the server env win over a BORROWED seed — only a project's own stamp outranks it", async () => {
    const { factory, seen } = serverFactoryFor([entry({ path: "/repo/taxdome", env: { INGEST_CHUNK_SIZE: "4500" } })]);

    await factory.forPath("/repo/brand-new");

    expect(parseAppConfigZod(seen[0] ?? SERVER_ENV).ingest.chunkSize).toBe(2000);
  });
});

describe("ProjectIngestFactory path addressing", () => {
  // The registry stores the path the pipeline resolved (`realpath(resolve(p))`),
  // while an MCP caller may address the same project by a symlink, a relative
  // path or a trailing slash. Matching on the raw string would miss the entry
  // and fall through to "most recently indexed project" — quietly running the
  // project under a DIFFERENT project's tuning.
  let realDir: string;
  let linkDir: string;

  beforeAll(() => {
    realDir = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "pif-real-")));
    linkDir = join(realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "pif-link-"))), "alias");
    symlinkSync(realDir, linkDir, "dir");
  });

  afterAll(() => {
    rmSync(linkDir, { force: true });
    rmSync(realDir, { recursive: true, force: true });
  });

  function factoryFor(target: string): { overlapUsed: () => string | undefined } {
    let used: string | undefined;
    const factory = new ProjectIngestFactory({
      registry: registryOf([
        entry({ path: realDir, env: { INGEST_CHUNK_OVERLAP: "450" }, indexedAt: "2026-01-01T00:00:00Z" }),
        entry({ path: "/repo/unrelated", env: { INGEST_CHUNK_OVERLAP: "300" }, indexedAt: "2026-06-20T00:00:00Z" }),
      ]),
      processIngest: facade("process") as never,
      buildIngest: (env) => {
        used = env.INGEST_CHUNK_OVERLAP;
        return facade("scoped") as never;
      },
      ambientEnv: {},
    });
    void factory.forPath(target);
    return { overlapUsed: () => used };
  }

  it("matches the entry when the project is addressed through a symlink", async () => {
    expect(factoryFor(linkDir).overlapUsed()).toBe("450");
  });

  it("matches the entry when the project is addressed with a trailing slash", async () => {
    expect(factoryFor(`${realDir}/`).overlapUsed()).toBe("450");
  });
});

describe("ProjectIngestFactory run modes (bd tea-rags-mcp-fl2q.1.4)", () => {
  // An index run that does not rebuild keeps the index it extends consistent:
  // the project's registry stamp outranks an invocation env for every
  // index-shaping group. Only a rebuild (`--force` / `forceReindex`, or the
  // project's first index) lets the env re-shape the index. A project's
  // `.tea-rags/config.yml` outranks both.
  const NO_CONFIG: ProjectConfigEnv = { env: {}, sourceOf: {} };

  function modeFactoryFor(
    entries: CollectionEntry[],
    ambientEnv: NodeJS.ProcessEnv,
    projectConfigOf?: (root: string) => ProjectConfigEnv,
  ): { factory: ProjectIngestFactory; seen: Record<string, string>[] } {
    const seen: Record<string, string>[] = [];
    const factory = new ProjectIngestFactory({
      registry: registryOf(entries),
      processIngest: facade("process") as never,
      buildIngest: (env) => {
        seen.push(env);
        return facade(`scoped-${seen.length}`) as never;
      },
      ambientEnv,
      ...(projectConfigOf ? { projectConfigOf } : {}),
    });
    return { factory, seen };
  }

  const stamped = entry({ path: "/repo/alpha", env: { INGEST_CHUNK_SIZE: "4500" } });

  it("keeps the stamp over an invocation env outside a rebuild, and lets the env win on a rebuild", () => {
    const { factory } = modeFactoryFor([stamped], { INGEST_CHUNK_SIZE: "2000" });

    expect(parseAppConfigZod(factory.envForPath("/repo/alpha")).ingest.chunkSize).toBe(4500);
    expect(parseAppConfigZod(factory.envForPath("/repo/alpha", { mode: "rebuild" })).ingest.chunkSize).toBe(2000);
  });

  it("builds the live facade with the stamp and hands a rebuild the env's own facade", async () => {
    const { factory, seen } = modeFactoryFor([stamped], {
      INGEST_CHUNK_SIZE: "2000",
      EMBEDDING_MODEL: "jina-v2",
      QDRANT_URL: "http://127.0.0.1:6333",
    });

    await factory.forPath("/repo/alpha");
    const rebuilt = await factory.forPath("/repo/alpha", { mode: "rebuild" });

    expect(parseAppConfigZod(seen[0]).ingest.chunkSize).toBe(4500);
    // The rebuild overlay is empty (the env already says everything), so the
    // run is handed the process facade, which was built from that same env.
    expect(rebuilt).toEqual(facade("process"));
  });

  it("lets a deprecated alias spelling in the shell lose to the canonical stamp live, and win on a rebuild", () => {
    const { factory } = modeFactoryFor([stamped], { CODE_CHUNK_SIZE: "2000" });

    expect(parseAppConfigZod(factory.envForPath("/repo/alpha")).ingest.chunkSize).toBe(4500);
    expect(parseAppConfigZod(factory.envForPath("/repo/alpha", { mode: "rebuild" })).ingest.chunkSize).toBe(2000);
  });

  it("lets project config outrank both the stamp and the env, in either mode", () => {
    const { factory } = modeFactoryFor([stamped], { INGEST_CHUNK_SIZE: "2000" }, () => ({
      env: { INGEST_CHUNK_SIZE: "3000" },
      sourceOf: { INGEST_CHUNK_SIZE: "config.yml" },
    }));

    expect(parseAppConfigZod(factory.envForPath("/repo/alpha")).ingest.chunkSize).toBe(3000);
    expect(parseAppConfigZod(factory.envForPath("/repo/alpha", { mode: "rebuild" })).ingest.chunkSize).toBe(3000);
  });

  it("reads project config from the project's own entry root, else from the addressed path", () => {
    const roots: string[] = [];
    const { factory } = modeFactoryFor([stamped], {}, (root) => {
      roots.push(root);
      return NO_CONFIG;
    });

    factory.envForPath("/repo/alpha");
    factory.envForPath("/repo/brand-new");

    expect(roots).toEqual(["/repo/alpha", "/repo/brand-new"]);
  });

  it("holds the stamped model against a config model in live mode and reports one config.yml drift", async () => {
    const { factory, seen } = modeFactoryFor([stamped], {}, () => ({
      env: { EMBEDDING_MODEL: "model-b" },
      sourceOf: { EMBEDDING_MODEL: "config.yml" },
    }));

    await factory.forPath("/repo/alpha");

    expect(seen[0].EMBEDDING_MODEL).toBe("jina-v2");
    expect(factory.identityDriftFor("/repo/alpha")).toEqual([
      { key: "EMBEDDING_MODEL", declared: "model-b", indexed: "jina-v2", source: "config.yml" },
    ]);
  });

  it("reports no drift when the config model equals the stamp", () => {
    const { factory } = modeFactoryFor([stamped], {}, () => ({
      env: { EMBEDDING_MODEL: "jina-v2" },
      sourceOf: { EMBEDDING_MODEL: "config.yml" },
    }));

    expect(factory.identityDriftFor("/repo/alpha")).toEqual([]);
    expect(factory.envForPath("/repo/alpha").EMBEDDING_MODEL).toBe("jina-v2");
  });

  it("drops the config endpoint together with a held config model", () => {
    const { factory } = modeFactoryFor(
      [entry({ path: "/repo/alpha", embeddingBaseUrl: "http://stamp:11434" })],
      {},
      () => ({
        env: { EMBEDDING_MODEL: "model-b", EMBEDDING_BASE_URL: "http://config:11434" },
        sourceOf: { EMBEDDING_MODEL: "config.yml", EMBEDDING_BASE_URL: "config.yml" },
      }),
    );

    const env = factory.envForPath("/repo/alpha");

    expect(env.EMBEDDING_MODEL).toBe("jina-v2");
    expect(env.EMBEDDING_BASE_URL).toBe("http://stamp:11434");
    expect(factory.identityDriftFor("/repo/alpha")).toHaveLength(1);
  });

  it("applies the config model on a rebuild and reports no drift", () => {
    const { factory } = modeFactoryFor([stamped], {}, () => ({
      env: { EMBEDDING_MODEL: "model-b" },
      sourceOf: { EMBEDDING_MODEL: "config.yml" },
    }));

    expect(factory.envForPath("/repo/alpha", { mode: "rebuild" }).EMBEDDING_MODEL).toBe("model-b");
    expect(factory.identityDriftFor("/repo/alpha", { mode: "rebuild" })).toEqual([]);
  });

  it("reports an env model that differs from the stamp as `env` drift in live mode", () => {
    const { factory } = modeFactoryFor([stamped], { EMBEDDING_MODEL: "shell-model" });

    expect(factory.envForPath("/repo/alpha").EMBEDDING_MODEL).toBe("jina-v2");
    expect(factory.identityDriftFor("/repo/alpha")).toEqual([
      { key: "EMBEDDING_MODEL", declared: "shell-model", indexed: "jina-v2", source: "env" },
    ]);
  });

  it("treats a path with no own entry as a rebuild: a borrowed seed never outranks the env", () => {
    const { factory } = modeFactoryFor([entry({ path: "/repo/alpha", embeddingModel: "seed-model" })], {
      EMBEDDING_MODEL: "shell-model",
    });

    for (const options of [undefined, { mode: "live" as const }, { mode: "rebuild" as const }]) {
      expect(factory.envForPath("/repo/brand-new", options).EMBEDDING_MODEL).toBe("shell-model");
      expect(factory.identityDriftFor("/repo/brand-new", options)).toEqual([]);
    }
  });

  it("still gap-fills a new project from the borrowed seed where the env is silent", () => {
    const { factory } = modeFactoryFor([entry({ path: "/repo/alpha", embeddingModel: "seed-model" })], {});

    expect(factory.envForPath("/repo/brand-new").EMBEDDING_MODEL).toBe("seed-model");
  });

  it("treats an empty project config exactly like no project config", () => {
    const ambient = { INGEST_CHUNK_SIZE: "2000", EMBEDDING_MODEL: "shell-model" };
    const bare = modeFactoryFor([stamped], ambient).factory;
    const empty = modeFactoryFor([stamped], ambient, () => NO_CONFIG).factory;

    for (const mode of ["live", "rebuild"] as const) {
      expect(empty.envForPath("/repo/alpha", { mode })).toEqual(bare.envForPath("/repo/alpha", { mode }));
      expect(empty.identityDriftFor("/repo/alpha", { mode })).toEqual(bare.identityDriftFor("/repo/alpha", { mode }));
    }
  });

  it("surfaces a broken project config as an error of the index run", async () => {
    const broken = new Error("config.yml: invalid YAML");
    const { factory, seen } = modeFactoryFor([stamped], {}, () => {
      throw broken;
    });

    await expect(factory.forPath("/repo/alpha")).rejects.toBe(broken);
    await expect(factory.forPath("/repo/alpha", { mode: "rebuild" })).rejects.toBe(broken);
    expect(() => factory.envForPath("/repo/alpha")).toThrow(broken);
    expect(seen).toHaveLength(0);
  });

  it("gives two modes of one project separate facades when their overlays differ", async () => {
    const { factory, seen } = modeFactoryFor([stamped], { INGEST_CHUNK_SIZE: "2000", INGEST_CHUNK_OVERLAP: "100" });

    const live = await factory.forPath("/repo/alpha");
    const rebuild = await factory.forPath("/repo/alpha", { mode: "rebuild" });

    expect(live).not.toBe(rebuild);
    expect(seen).toHaveLength(2);
    expect(parseAppConfigZod(seen[0]).ingest.chunkSize).toBe(4500);
    expect(parseAppConfigZod(seen[1]).ingest.chunkSize).toBe(2000);
  });

  it("shares one facade between the two modes when their overlays are equal", async () => {
    const { factory, seen } = modeFactoryFor([stamped], { INGEST_CHUNK_OVERLAP: "100" });

    const live = await factory.forPath("/repo/alpha");
    const rebuild = await factory.forPath("/repo/alpha", { mode: "rebuild" });

    expect(rebuild).toBe(live);
    expect(seen).toHaveLength(1);
  });

  it("hands the process facade when the env already equals what project config declares", async () => {
    // The CLI worker's situation after fl2q.1.4: the parent seeded the resolved
    // env, project config included, so the worker has nothing left to apply.
    const { factory, seen } = modeFactoryFor(
      [stamped],
      { INGEST_CHUNK_SIZE: "3000", EMBEDDING_MODEL: "jina-v2", QDRANT_URL: "http://127.0.0.1:6333" },
      () => ({ env: { INGEST_CHUNK_SIZE: "3000" }, sourceOf: { INGEST_CHUNK_SIZE: "config.yml" } }),
    );

    expect(await factory.forPath("/repo/alpha")).toEqual(facade("process"));
    expect(seen).toHaveLength(0);
  });

  describe("envForEntry — the read path resolves live (bd tea-rags-mcp-fl2q.1.5)", () => {
    const modelA = entry({ path: "/repo/alpha", embeddingModel: "model-a", env: { INGEST_CHUNK_SIZE: "4500" } });
    const configOf = (env: Record<string, string>) => (): ProjectConfigEnv => ({
      env,
      sourceOf: Object.fromEntries(Object.keys(env).map((key) => [key, "config.yml" as const])),
    });

    it("holds the stamped index shape over the process env by default", () => {
      const { factory } = modeFactoryFor([modelA], { INGEST_CHUNK_SIZE: "2000" });

      expect(parseAppConfigZod(factory.envForEntry(modelA)).ingest.chunkSize).toBe(4500);
    });

    it("binds the stamped model over a process env model B and a project config model C", () => {
      const { factory } = modeFactoryFor(
        [modelA],
        { EMBEDDING_MODEL: "model-b" },
        configOf({ EMBEDDING_MODEL: "model-c", EMBEDDING_BASE_URL: "http://c:8080" }),
      );

      const env = factory.envForEntry(modelA, { mode: "live" });

      expect(env.EMBEDDING_MODEL).toBe("model-a");
      expect(env.EMBEDDING_BASE_URL).toBeUndefined();
    });

    it("applies the project config's endpoint when it names the stamped model", () => {
      const { factory } = modeFactoryFor(
        [modelA],
        { EMBEDDING_BASE_URL: "http://process:8080" },
        configOf({ EMBEDDING_MODEL: "model-a", EMBEDDING_BASE_URL: "http://config:8080" }),
      );

      expect(factory.envForEntry(modelA).EMBEDDING_BASE_URL).toBe("http://config:8080");
    });

    it("applies the project config's non-identity keys over the stamp", () => {
      const { factory } = modeFactoryFor([modelA], {}, configOf({ INGEST_CHUNK_SIZE: "3000" }));

      expect(parseAppConfigZod(factory.envForEntry(modelA)).ingest.chunkSize).toBe(3000);
    });

    it("reads the project config of the entry's own path", () => {
      const roots: string[] = [];
      const { factory } = modeFactoryFor([modelA], {}, (root) => {
        roots.push(root);
        return { env: {}, sourceOf: {} };
      });

      factory.envForEntry(modelA);

      expect(roots).toEqual(["/repo/alpha"]);
    });

    it("lets a rebuild apply the process env, as an index run's rebuild does", () => {
      const { factory } = modeFactoryFor([modelA], { INGEST_CHUNK_SIZE: "2000" });

      expect(parseAppConfigZod(factory.envForEntry(modelA, { mode: "rebuild" })).ingest.chunkSize).toBe(2000);
    });

    it("rejects on a broken project config — the caller decides how to degrade", () => {
      const { factory } = modeFactoryFor([modelA], {}, () => {
        throw new ProjectConfigError("/repo/alpha/.tea-rags/config.yml", "invalid YAML");
      });

      expect(() => factory.envForEntry(modelA)).toThrow(ProjectConfigError);
    });
  });
});

describe("ProjectIngestFactory run modes with real addressing and config files (bd tea-rags-mcp-fl2q.1.4)", () => {
  let realDir: string;
  let linkDir: string;

  beforeAll(() => {
    realDir = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "pif-mode-real-")));
    linkDir = join(realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "pif-mode-link-"))), "alias");
    symlinkSync(realDir, linkDir, "dir");
  });

  afterAll(() => {
    rmSync(linkDir, { force: true });
    rmSync(realDir, { recursive: true, force: true });
  });

  afterEach(() => {
    rmSync(join(realDir, ".tea-rags"), { recursive: true, force: true });
  });

  function realFactory(ambientEnv: NodeJS.ProcessEnv): ProjectIngestFactory {
    return new ProjectIngestFactory({
      registry: registryOf([
        entry({ path: realDir, env: { INGEST_CHUNK_OVERLAP: "450" }, indexedAt: "2026-01-01T00:00:00Z" }),
        entry({ path: "/repo/unrelated", env: { INGEST_CHUNK_OVERLAP: "300" }, indexedAt: "2026-06-20T00:00:00Z" }),
      ]),
      processIngest: facade("process") as never,
      buildIngest: () => facade("scoped") as never,
      ambientEnv,
      projectConfigOf: (root) => new ProjectConfigDir(root).readEnv(),
    });
  }

  function writeConfig(text: string): void {
    mkdirSync(join(realDir, ".tea-rags"), { recursive: true });
    writeFileSync(join(realDir, ".tea-rags", "config.yml"), text);
  }

  it("finds the project's own entry through a symlink and a trailing slash in both modes", () => {
    const factory = realFactory({ INGEST_CHUNK_OVERLAP: "100" });

    for (const addressed of [linkDir, `${realDir}/`, `${linkDir}/`]) {
      expect(factory.envForPath(addressed).INGEST_CHUNK_OVERLAP).toBe("450");
      expect(factory.envForPath(addressed, { mode: "rebuild" }).INGEST_CHUNK_OVERLAP).toBe("100");
    }
  });

  it("reads the config of the entry root when the project is addressed through a symlink", () => {
    writeConfig("env:\n  INGEST_CHUNK_OVERLAP: 222\n");
    const factory = realFactory({ INGEST_CHUNK_OVERLAP: "100" });

    expect(factory.envForPath(linkDir).INGEST_CHUNK_OVERLAP).toBe("222");
    expect(factory.envForPath(`${realDir}/`, { mode: "rebuild" }).INGEST_CHUNK_OVERLAP).toBe("222");
  });

  it.each([
    ["an empty config.yml", ""],
    ["a config.yml without `env`", "collections:\n  - name: main\n"],
  ])("treats %s exactly like no config", (_label, text) => {
    const ambient = { INGEST_CHUNK_OVERLAP: "100" };
    const without = realFactory(ambient);
    const expectedLive = without.envForPath(realDir);
    const expectedRebuild = without.envForPath(realDir, { mode: "rebuild" });

    writeConfig(text);
    const factory = realFactory(ambient);

    expect(factory.envForPath(realDir)).toEqual(expectedLive);
    expect(factory.envForPath(realDir, { mode: "rebuild" })).toEqual(expectedRebuild);
  });

  it("rejects the index run with a ProjectConfigError when config.yml is broken", async () => {
    writeConfig("env: [unclosed\n");
    const factory = realFactory({});

    await expect(factory.forPath(realDir)).rejects.toBeInstanceOf(ProjectConfigError);
  });
});
