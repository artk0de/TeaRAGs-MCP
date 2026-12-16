/**
 * buildEffectiveIndexEnvSnapshot / buildRunningIndexEnvSnapshot — the two
 * "current" sides of the env drift axis (bd tea-rags-mcp-lg361).
 *
 * The effective one is what the NEXT index run on a collection would use, given
 * the snapshot its last run stamped. It has to reproduce what
 * `ProjectIngestFactory#forPath` does before an index run — outer env > stored
 * registry env > code default — or `EnvDriftMonitor` reports phantom drift for
 * every project whose registry env differs from the server's process env.
 *
 * The running one is this process's OWN resolved config, with no replay. The
 * two enable flags are compared against that instead, because replay would
 * restore a stamped flag and hide the flip the axis exists to explain.
 */

import { afterEach, describe, expect, it, vi } from "vitest";

import { buildRunningIndexEnvSnapshot } from "../../src/bootstrap/config/env-snapshot.js";
import { parseAppConfigZod } from "../../src/bootstrap/config/parse.js";
import { buildEffectiveIndexEnvSnapshot } from "../../src/bootstrap/effective-index-env-snapshot.js";
import { ProjectConfigError } from "../../src/core/adapters/filesystem/project-config-errors.js";
import { resolveDomainEnvCodeDefaults } from "../../src/core/api/internal/domain-env-code-defaults.js";
import type { ProjectConfigEnv } from "../../src/core/contracts/types/project-config.js";
import { EnvDriftMonitor } from "../../src/core/domains/maintenance/drift/env-drift-monitor.js";
import { renderIndexDriftRemedy } from "../../src/core/domains/maintenance/drift/remedy.js";
import { isDebug, setDebug } from "../../src/core/primitives/diagnostics/debug-flag.js";

/** A stamp in the shape `buildRegistryEnvSnapshot` writes: canonical keys only. */
const STAMP = {
  GIT_ADAPTER: "es-git",
  TRAJECTORY_GIT_ENABLED: "true",
  TRAJECTORY_GIT_LOG_MAX_AGE_MONTHS: "12",
  INGEST_ENABLE_AST: "true",
  INGEST_CHUNK_OVERLAP: "200",
  CODEGRAPH_AMBIGUOUS_RESOLVE_MODE: "strict",
  INGEST_TUNE_CHUNKER_POOL_SIZE: "8",
};

const COLLECTION = "code_abc123";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("buildEffectiveIndexEnvSnapshot", () => {
  it("replays every stamped key when the ambient env sets none of them", () => {
    const effective = buildEffectiveIndexEnvSnapshot(STAMP, COLLECTION, {});

    for (const [key, value] of Object.entries(STAMP)) expect(effective[key], key).toBe(value);
  });

  // Owner-named pin change (bd tea-rags-mcp-fl2q.1.5): the axis resolves the
  // next run in `live` mode, so an outer env no longer beats the stamp for an
  // index-shaping group — the stamp holds, as the next incremental run does.
  it("keeps the stamp over an outer value outside a rebuild — the next live run would too", () => {
    const effective = buildEffectiveIndexEnvSnapshot(STAMP, COLLECTION, {
      CODEGRAPH_AMBIGUOUS_RESOLVE_MODE: "first",
    });

    expect(effective.CODEGRAPH_AMBIGUOUS_RESOLVE_MODE).toBe("strict");
    expect(effective.TRAJECTORY_GIT_LOG_MAX_AGE_MONTHS).toBe("12");
  });

  // Owner-named pin change (bd tea-rags-mcp-fl2q.1.5): a deprecated spelling is
  // held at the stamp as its whole group, like the canonical one.
  it("holds a deprecated outer spelling at the stamped canonical value as its whole group", () => {
    const effective = buildEffectiveIndexEnvSnapshot(STAMP, COLLECTION, { GIT_LOG_MAX_AGE_MONTHS: "3" });

    expect(effective.TRAJECTORY_GIT_LOG_MAX_AGE_MONTHS).toBe("12");
  });

  it("keeps the stamp over a server env that shapes the index differently — its spawn env is every project's default (tea-rags-mcp-o0qsw)", () => {
    const effective = buildEffectiveIndexEnvSnapshot(STAMP, COLLECTION, {
      CODEGRAPH_AMBIGUOUS_RESOLVE_MODE: "first",
      GIT_LOG_MAX_AGE_MONTHS: "3",
      INGEST_TUNE_CHUNKER_POOL_SIZE: "2",
    });

    expect(effective.CODEGRAPH_AMBIGUOUS_RESOLVE_MODE).toBe("strict");
    expect(effective.TRAJECTORY_GIT_LOG_MAX_AGE_MONTHS).toBe("12");
    expect(effective.INGEST_TUNE_CHUNKER_POOL_SIZE).toBe("2");
  });

  it("materializes code defaults for keys neither side set", () => {
    const effective = buildEffectiveIndexEnvSnapshot({}, COLLECTION, {});

    expect(effective.GIT_ADAPTER).toBe("git");
    expect(effective.EMBEDDING_PROVIDER).toBeUndefined();
    expect(effective.CODEGRAPH_AMBIGUOUS_RESOLVE_MODE).toBe("strict");
  });

  it("re-attaches the identity keys the registry snapshot omits", () => {
    const off = buildEffectiveIndexEnvSnapshot({ CODEGRAPH_ENABLED: "false" }, COLLECTION, {});
    expect(off.CODEGRAPH_ENABLED).toBe("false");
    expect(off.EMBEDDING_MODEL).toBeUndefined();

    const on = buildEffectiveIndexEnvSnapshot({ CODEGRAPH_ENABLED: "true" }, COLLECTION, {
      EMBEDDING_MODEL: "mxbai-embed-large",
    });
    expect(on.CODEGRAPH_ENABLED).toBe("true");
    expect(on.EMBEDDING_MODEL).toBe("mxbai-embed-large");
  });

  it("never writes to the env it was handed", () => {
    const ambient: NodeJS.ProcessEnv = {};

    buildEffectiveIndexEnvSnapshot(STAMP, COLLECTION, ambient);

    expect(ambient).toEqual({});
  });

  it("reads process.env by default — the factory passes no ambient of its own", () => {
    const had = Object.hasOwn(process.env, "CODEGRAPH_AMBIGUOUS_RESOLVE_MODE");
    const previous = process.env.CODEGRAPH_AMBIGUOUS_RESOLVE_MODE;
    try {
      process.env.CODEGRAPH_AMBIGUOUS_RESOLVE_MODE = "first";

      // Default ambient (owner-named pin change, bd tea-rags-mcp-fl2q.1.5): the
      // stamp holds over it outside a rebuild, exactly as in the explicit-ambient
      // case above; with nothing stamped, the process value is what is read.
      expect(buildEffectiveIndexEnvSnapshot(STAMP, COLLECTION).CODEGRAPH_AMBIGUOUS_RESOLVE_MODE).toBe("strict");
      expect(buildEffectiveIndexEnvSnapshot({}, COLLECTION).CODEGRAPH_AMBIGUOUS_RESOLVE_MODE).toBe("first");
    } finally {
      if (had) process.env.CODEGRAPH_AMBIGUOUS_RESOLVE_MODE = previous;
      else delete process.env.CODEGRAPH_AMBIGUOUS_RESOLVE_MODE;
    }
    expect(Object.hasOwn(process.env, "CODEGRAPH_AMBIGUOUS_RESOLVE_MODE")).toBe(had);
  });

  it("makes no claim when the stamp carries a value this build no longer accepts", () => {
    // A retired enum member is exactly what a version bump can leave behind.
    expect(buildEffectiveIndexEnvSnapshot({ GIT_ADAPTER: "nodegit" }, COLLECTION, {})).toEqual({});
  });

  it("makes no claim when the stamped provider's secret is absent from this process", () => {
    expect(buildEffectiveIndexEnvSnapshot({ EMBEDDING_PROVIDER: "openai" }, COLLECTION, {})).toEqual({});
  });

  it("says which collection went quiet, so a silent axis is diagnosable", () => {
    const debugWas = isDebug();
    const stderr = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      setDebug(true);
      buildEffectiveIndexEnvSnapshot({ GIT_ADAPTER: "nodegit" }, COLLECTION, {});
    } finally {
      setDebug(debugWas);
    }

    expect(stderr).toHaveBeenCalledTimes(1);
    expect(stderr.mock.calls[0]?.[0]).toContain(COLLECTION);
  });

  it("stays quiet outside debug", () => {
    const debugWas = isDebug();
    const stderr = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      setDebug(false);
      buildEffectiveIndexEnvSnapshot({ GIT_ADAPTER: "nodegit" }, COLLECTION, {});
    } finally {
      setDebug(debugWas);
    }

    expect(stderr).not.toHaveBeenCalled();
  });
});

describe("buildRunningIndexEnvSnapshot", () => {
  it("reports this process's own resolved config, with no registry replay", () => {
    const running = buildRunningIndexEnvSnapshot(
      parseAppConfigZod({ CODEGRAPH_ENABLED: "true" }),
      resolveDomainEnvCodeDefaults(),
    );

    expect(running.CODEGRAPH_ENABLED).toBe("true");
    expect(running.TRAJECTORY_GIT_ENABLED).toBe("true");
  });

  it("resolves an absent flag to its code default — the prime-hook case", () => {
    expect(buildRunningIndexEnvSnapshot(parseAppConfigZod({}), resolveDomainEnvCodeDefaults()).CODEGRAPH_ENABLED).toBe(
      "true",
    );
  });
});

describe("the two current sides wired into EnvDriftMonitor", () => {
  const registry = {
    get: () => ({ env: STAMP, codegraphEnabled: true, embeddingModel: "nomic-embed-text" }),
  } as never;

  const monitorWithAmbient = (ambient: NodeJS.ProcessEnv) =>
    new EnvDriftMonitor(
      registry,
      (stored, collectionName) => buildEffectiveIndexEnvSnapshot(stored, collectionName, ambient),
      buildRunningIndexEnvSnapshot(parseAppConfigZod(ambient), resolveDomainEnvCodeDefaults()),
    );

  it("reports nothing when the reading process matches the stamp", () => {
    expect(monitorWithAmbient({ CODEGRAPH_ENABLED: "true" }).check(COLLECTION)).toEqual([]);
  });

  // Owner-named pin change (bd tea-rags-mcp-fl2q.1.5): outside a rebuild the
  // override that the next run applies comes from project config, not from the
  // process env — which the stamp now holds (see the control below).
  it("reports the overridden key alone, and stays quiet about the runtime one", () => {
    const findings = new EnvDriftMonitor(
      registry,
      (stored, collectionName) =>
        buildEffectiveIndexEnvSnapshot(
          stored,
          collectionName,
          { CODEGRAPH_ENABLED: "true", INGEST_TUNE_CHUNKER_POOL_SIZE: "2" },
          () => ({
            env: { CODEGRAPH_AMBIGUOUS_RESOLVE_MODE: "first", INGEST_TUNE_CHUNKER_POOL_SIZE: "2" },
            sourceOf: { CODEGRAPH_AMBIGUOUS_RESOLVE_MODE: "config.yml", INGEST_TUNE_CHUNKER_POOL_SIZE: "config.yml" },
          }),
        ),
      buildRunningIndexEnvSnapshot(parseAppConfigZod({ CODEGRAPH_ENABLED: "true" }), resolveDomainEnvCodeDefaults()),
    ).check(COLLECTION);

    expect(findings).toEqual([
      {
        axis: "env",
        subject: "CODEGRAPH_AMBIGUOUS_RESOLVE_MODE",
        indexed: "strict",
        current: "first",
        remedy: { kind: "recompute", trajectories: new Set(["codegraph"]), languages: null },
      },
    ]);
  });

  it("attributes the flag when the reading process runs with it off (the prime-hook phantom)", () => {
    expect(monitorWithAmbient({ CODEGRAPH_ENABLED: "false" }).check(COLLECTION)).toEqual([
      {
        axis: "env",
        subject: "CODEGRAPH_ENABLED",
        indexed: "true",
        current: "false",
        remedy: { kind: "none" },
        note: "explains any codegraph.* payload-key drift — restore the flag instead of rebuilding",
      },
    ]);
  });

  it("reports nothing on a project stamped differently from the server's own index shape (the taxdome phantom, tea-rags-mcp-o0qsw)", () => {
    // The server was spawned with the tea-rags-mcp session's env, tuned for the
    // self-index; taxdome was stamped at 4500 without squash-aware sessions.
    const serverEnv = {
      CODEGRAPH_ENABLED: "true",
      CODE_CHUNK_SIZE: "2000",
      TRAJECTORY_GIT_SQUASH_AWARE_SESSIONS: "true",
    };
    const taxdome = {
      get: () => ({
        env: { ...STAMP, INGEST_CHUNK_SIZE: "4500", TRAJECTORY_GIT_SQUASH_AWARE_SESSIONS: "false" },
        codegraphEnabled: true,
      }),
    } as never;
    const monitor = new EnvDriftMonitor(
      taxdome,
      (stored, collectionName) => buildEffectiveIndexEnvSnapshot(stored, collectionName, serverEnv),
      buildRunningIndexEnvSnapshot(parseAppConfigZod(serverEnv), resolveDomainEnvCodeDefaults()),
    );

    expect(monitor.check(COLLECTION)).toEqual([]);
  });

  it("reports a stamp recorded with squash-aware sessions on as git drift — its payload counts sessions, the build now counts commits", () => {
    const squashed = {
      get: () => ({
        env: { ...STAMP, TRAJECTORY_GIT_SQUASH_AWARE_SESSIONS: "true", TRAJECTORY_GIT_SESSION_GAP_MINUTES: "30" },
        codegraphEnabled: true,
      }),
    } as never;
    const ambient = { CODEGRAPH_ENABLED: "true" };
    const monitor = new EnvDriftMonitor(
      squashed,
      (stored, collectionName) => buildEffectiveIndexEnvSnapshot(stored, collectionName, ambient),
      buildRunningIndexEnvSnapshot(parseAppConfigZod(ambient), resolveDomainEnvCodeDefaults()),
    );

    const findings = monitor.check(COLLECTION);

    expect(findings).toEqual([
      {
        axis: "env",
        subject: "TRAJECTORY_GIT_SQUASH_AWARE_SESSIONS",
        indexed: "true",
        current: "false",
        remedy: { kind: "recompute", trajectories: new Set(["git"]), languages: null },
      },
    ]);
    expect(renderIndexDriftRemedy(findings[0].remedy, "proj")).toBe(
      "Run: tea-rags index-codebase --project proj --force-enrichments git",
    );
  });

  it("stays quiet on a stamp recorded with squash-aware sessions off", () => {
    const plain = {
      get: () => ({ env: { ...STAMP, TRAJECTORY_GIT_SQUASH_AWARE_SESSIONS: "false" }, codegraphEnabled: true }),
    } as never;
    const ambient = { CODEGRAPH_ENABLED: "true" };
    const monitor = new EnvDriftMonitor(
      plain,
      (stored, collectionName) => buildEffectiveIndexEnvSnapshot(stored, collectionName, ambient),
      buildRunningIndexEnvSnapshot(parseAppConfigZod(ambient), resolveDomainEnvCodeDefaults()),
    );

    expect(monitor.check(COLLECTION)).toEqual([]);
  });

  it("attributes it the same way when the reading process sets it to false", () => {
    expect(monitorWithAmbient({ CODEGRAPH_ENABLED: "false" }).check(COLLECTION)).toEqual([
      {
        axis: "env",
        subject: "CODEGRAPH_ENABLED",
        indexed: "true",
        current: "false",
        remedy: { kind: "none" },
        note: "explains any codegraph.* payload-key drift — restore the flag instead of rebuilding",
      },
    ]);
  });
});

describe("embedding identity drift on the env axis (bd tea-rags-mcp-fl2q.1.5)", () => {
  // A collection stamped with model A. Read paths resolve live: they report
  // what a PROJECT CONFIG declares differently, never what the process env does.
  const stamped = {
    get: () => ({ env: STAMP, codegraphEnabled: true, embeddingModel: "model-a", path: "/repo/alpha" }),
  } as never;
  const configOf = (env: Record<string, string>) => (): ProjectConfigEnv => ({
    env,
    sourceOf: Object.fromEntries(Object.keys(env).map((key) => [key, "config.yml" as const])),
  });
  const monitorWith = (ambient: NodeJS.ProcessEnv, readProjectConfig?: () => ProjectConfigEnv | undefined) =>
    new EnvDriftMonitor(
      stamped,
      (stored, collectionName) => buildEffectiveIndexEnvSnapshot(stored, collectionName, ambient, readProjectConfig),
      buildRunningIndexEnvSnapshot(parseAppConfigZod(ambient), resolveDomainEnvCodeDefaults()),
    );

  it("reports a project-config model that differs from the stamp as one finding whose remedy is a rebuild", () => {
    const findings = monitorWith({ CODEGRAPH_ENABLED: "true" }, configOf({ EMBEDDING_MODEL: "model-c" })).check(
      COLLECTION,
    );

    expect(findings).toEqual([
      { axis: "env", subject: "EMBEDDING_MODEL", indexed: "model-a", current: "model-c", remedy: { kind: "force" } },
    ]);
    expect(renderIndexDriftRemedy(findings[0].remedy, "alpha")).toBe(
      "Run: tea-rags index-codebase --project alpha --force",
    );
  });

  it("reports nothing when the project config names the stamped model (control)", () => {
    expect(
      monitorWith({ CODEGRAPH_ENABLED: "true" }, configOf({ EMBEDDING_MODEL: "model-a" })).check(COLLECTION),
    ).toEqual([]);
  });

  it("reports nothing for a process env model that differs from the stamp with no project config — a spawn env is no declaration (b91f5)", () => {
    expect(monitorWith({ CODEGRAPH_ENABLED: "true", EMBEDDING_MODEL: "model-b" }).check(COLLECTION)).toEqual([]);
    expect(
      monitorWith({ CODEGRAPH_ENABLED: "true", EMBEDDING_MODEL: "model-b" }, configOf({})).check(COLLECTION),
    ).toEqual([]);
  });

  it("reports the config's model, not the process env's, when all three differ", () => {
    const findings = monitorWith(
      { CODEGRAPH_ENABLED: "true", EMBEDDING_MODEL: "model-b" },
      configOf({ EMBEDDING_MODEL: "model-c" }),
    ).check(COLLECTION);

    expect(findings.map((f) => [f.subject, f.current])).toEqual([["EMBEDDING_MODEL", "model-c"]]);
  });

  it("treats a reader with no config to read (an unregistered root) as no project config", () => {
    expect(
      monitorWith({ CODEGRAPH_ENABLED: "true", EMBEDDING_MODEL: "model-b" }, () => undefined).check(COLLECTION),
    ).toEqual([]);
  });

  it("makes no claim on a broken project config, and says which collection went quiet in debug", () => {
    const debugWas = isDebug();
    const stderr = vi.spyOn(console, "error").mockImplementation(() => undefined);
    let findings: unknown;
    try {
      setDebug(true);
      findings = monitorWith({ CODEGRAPH_ENABLED: "true" }, () => {
        throw new ProjectConfigError("/repo/alpha/.tea-rags/config.yml", "invalid YAML");
      }).check(COLLECTION);
    } finally {
      setDebug(debugWas);
    }

    expect(findings).toEqual([]);
    expect(stderr.mock.calls[0]?.[0]).toContain(COLLECTION);
  });
});
