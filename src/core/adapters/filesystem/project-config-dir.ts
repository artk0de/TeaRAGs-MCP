/**
 * Reader of the project config directory `<root>/.tea-rags/` (bd tea-rags-mcp-fl2q.1.1).
 *
 * Each config file `<name>.yml` is committed; `<name>.local.yml` is the
 * uncommitted overlay merged over it. `env` of `config.yml` accepts registry
 * env keys only — canonical or deprecated alias, stored under the canonical
 * spelling — and never a secret.
 */

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { parse } from "yaml";

import { REGISTRY_ENV_GROUPS } from "../../contracts/registry-env-groups.js";
import type { ProjectConfigEnv, ProjectConfigSource } from "../../contracts/types/project-config.js";
import { ProjectConfigError } from "./project-config-errors.js";

export const PROJECT_CONFIG_DIR_NAME = ".tea-rags";

export type ProjectConfigFileName = "config" | "collections";

/** File access seam; `null` = the file is absent. */
export interface ProjectConfigDirFs {
  readFile: (path: string) => string | null;
}

const nodeFs: ProjectConfigDirFs = {
  readFile: (path) => (existsSync(path) ? readFileSync(path, "utf-8") : null),
};

/** spelling → canonical, derived from the one contract table. */
const CANONICAL_BY_SPELLING: ReadonlyMap<string, string> = new Map(
  REGISTRY_ENV_GROUPS.flatMap((group) =>
    [group.canonical, ...group.aliases].map((spelling) => [spelling, group.canonical] as const),
  ),
);

const isSecret = (key: string): boolean => key.endsWith("_API_KEY");

const isEnvScalar = (value: unknown): value is string | number | boolean =>
  typeof value === "string" || typeof value === "number" || typeof value === "boolean";

const isMap = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

export class ProjectConfigDir {
  readonly dir: string;

  constructor(
    root: string,
    private readonly fs: ProjectConfigDirFs = nodeFs,
  ) {
    this.dir = join(root, PROJECT_CONFIG_DIR_NAME);
  }

  pathOf(name: ProjectConfigFileName, local = false): string {
    return join(this.dir, local ? `${name}.local.yml` : `${name}.yml`);
  }

  /** base ⊕ local: nested maps merge key by key; scalars and lists in local replace. `{}` when both absent. */
  read(name: ProjectConfigFileName): Record<string, unknown> {
    return mergeConfig(this.parseFile(this.pathOf(name)), this.parseFile(this.pathOf(name, true)));
  }

  /** `env` of config.yml ⊕ config.local.yml, validated. Empty env when absent. Throws `ProjectConfigError`. */
  readEnv(): ProjectConfigEnv {
    const out: ProjectConfigEnv = { env: {}, sourceOf: {} };
    for (const local of [false, true]) {
      const path = this.pathOf("config", local);
      const source: ProjectConfigSource = local ? "config.local.yml" : "config.yml";
      const raw = this.parseFile(path).env;
      if (raw === undefined) continue;
      if (!isMap(raw)) throw new ProjectConfigError(path, "env must be a map of canonical registry env keys");
      for (const [key, value] of Object.entries(raw)) {
        if (isSecret(key)) {
          throw new ProjectConfigError(
            path,
            `${key}: secrets are never read from project config — keep them in the environment`,
          );
        }
        const canonical = CANONICAL_BY_SPELLING.get(key);
        if (!canonical) {
          throw new ProjectConfigError(path, `${key}: unknown key — project config accepts registry env keys only`);
        }
        if (!isEnvScalar(value)) {
          throw new ProjectConfigError(path, `${key}: value must be a string, number or boolean`);
        }
        out.env[canonical] = String(value);
        out.sourceOf[canonical] = source;
      }
    }
    return out;
  }

  private parseFile(path: string): Record<string, unknown> {
    const text = this.fs.readFile(path);
    if (text === null) return {};
    let parsed: unknown;
    try {
      parsed = parse(text);
    } catch (error) {
      throw new ProjectConfigError(path, `invalid YAML — ${error instanceof Error ? error.message : String(error)}`);
    }
    if (parsed === null || parsed === undefined) return {};
    if (!isMap(parsed)) throw new ProjectConfigError(path, "top level must be a map");
    return parsed;
  }
}

/** Nested maps merge key by key; anything else in `local` replaces. */
function mergeConfig(base: Record<string, unknown>, local: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(local)) {
    const prev = out[key];
    out[key] = isMap(prev) && isMap(value) ? mergeConfig(prev, value) : value;
  }
  return out;
}
