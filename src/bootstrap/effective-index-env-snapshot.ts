/**
 * buildEffectiveIndexEnvSnapshot — the read-side twin of the registry env
 * snapshot (`config/env-snapshot.ts`) that REPLAYS a stamp.
 *
 * It lives in the composition root, not beside the snapshot vocabulary in
 * `bootstrap/config`: replaying a stamp reads the registry domain and stating
 * the effective value of a pool-size knob reads the domains that own its
 * default, and the stable config component must reach neither (bd
 * tea-rags-mcp-umixb).
 */

import {
  applyProjectConfigEnv,
  outerEnvForProjectStamp,
  registryEnvGroupMembers,
  replayRegistryEnv,
  resolveDomainEnvCodeDefaults,
  type CollectionRegistry,
} from "../core/api/index.js";
import type { ProjectConfigEnv } from "../core/contracts/types/project-config.js";
import { isDebug } from "../core/primitives/diagnostics/index.js";
import { buildRunningIndexEnvSnapshot, parseAppConfigZod } from "./config/index.js";

/**
 * The canonical env snapshot the NEXT index run on `collectionName` would
 * produce, given the snapshot its last run stamped (`EnvDriftMonitor`, spec
 * decision 6).
 *
 * The same resolution `ProjectIngestFactory#forPath` performs for a `live` run
 * before it builds an ingest facade — project config > stamp > code default,
 * with the ambient env outranking the stamp only where `outerEnvForProjectStamp`
 * lets it (runtime groups, groups the stamp does not pin) — expressed as a
 * snapshot so it can be diffed against the stamp key for key. The axis is a
 * read path, so it always resolves live (bd tea-rags-mcp-fl2q.1.5): a process
 * env that differs from the stamp is no finding, because no incremental run
 * would apply it.
 *
 * One exception: an embedding identity the project config declares differently
 * from the stamp. A live run holds the stamp there too, so the next run would
 * not apply it, but the declaration is the project's own and only a rebuild
 * honours it — the snapshot carries the DECLARED value so the axis reports it
 * with the rebuild remedy. A process env identity never does (b91f5: a server
 * spawn env serving many models is not a declaration).
 *
 * It lives in bootstrap rather than in the monitor because `core/` must not
 * import `bootstrap/`. Replay writes onto a COPY of `ambient`; `process.env` is
 * never mutated.
 *
 * An unparseable result is no claim, not a throw. A stamp can carry a value the
 * current build no longer accepts (a retired enum member), and a project config
 * can be broken (`ProjectConfigError`); this runs on the read path behind a
 * search response, where a diagnostic must never fail the query. It is not
 * silent, though: a swallowed failure disables the whole env axis for that
 * collection, which is indistinguishable from "nothing drifted", so the reason
 * goes to the debug log under the collection's own name. Neither is tolerated
 * anywhere that matters — the next index run parses the same env and config and
 * refuses to start.
 */
export function buildEffectiveIndexEnvSnapshot(
  stored: Readonly<Record<string, string>>,
  collectionName: string,
  ambient: NodeJS.ProcessEnv = process.env,
  /** The project config of the collection's root; throws `ProjectConfigError` on a broken one. */
  readProjectConfig?: () => ProjectConfigEnv | undefined,
): Readonly<Record<string, string>> {
  try {
    const env: NodeJS.ProcessEnv = { ...outerEnvForProjectStamp(stored, ambient, "live") };
    replayRegistryEnv(stored, env);
    const projectConfig = readProjectConfig?.();
    const applied = projectConfig
      ? applyProjectConfigEnv({ overlay: {}, projectConfig, stamp: stored, mode: "live" })
      : { overlay: {}, identityDrift: [] };
    for (const key of Object.keys(applied.overlay)) {
      for (const member of registryEnvGroupMembers(key)) delete env[member];
    }
    Object.assign(env, applied.overlay);
    const snapshot = buildRunningIndexEnvSnapshot(parseAppConfigZod(env), resolveDomainEnvCodeDefaults());
    if (applied.identityDrift.length === 0) return snapshot;
    const declared: Record<string, string> = { ...snapshot };
    for (const drift of applied.identityDrift) declared[drift.key] = drift.declared;
    return declared;
  } catch (error) {
    if (isDebug()) {
      const reason = error instanceof Error ? error.message : String(error);
      console.error(
        `[Drift] env axis skipped for ${collectionName}: its env stamp or project config does not parse here — ${reason}`,
      );
    }
    return {};
  }
}

/**
 * The trajectory families a collection's own effective env turns off, for
 * `SchemaDriftMonitor` — the reading process declares one key set for every
 * collection, and a collection whose next run would not write a family's keys
 * is not missing them.
 *
 * Only codegraph is per-project: an entry records `codegraphEnabled`, and with
 * the flag on by default a recorded `false` is what keeps a project indexed
 * without it off. The recorded value resolves the way a real run resolves it
 * (`buildEffectiveIndexEnvSnapshot`, live), so a process env that exports
 * `CODEGRAPH_ENABLED=true` leaves it off, as the next incremental run would.
 */
export function disabledTrajectoryFamiliesResolver(
  registry: Pick<CollectionRegistry, "get">,
  ambient: NodeJS.ProcessEnv,
): (collectionName: string) => readonly string[] {
  return (collectionName) => {
    if (registry.get(collectionName)?.codegraphEnabled !== false) return [];
    const effective = buildEffectiveIndexEnvSnapshot({ CODEGRAPH_ENABLED: "false" }, collectionName, ambient);
    return effective.CODEGRAPH_ENABLED === "false" ? ["codegraph"] : [];
  };
}
