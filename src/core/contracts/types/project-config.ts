/**
 * Project config directory contract (`<root>/.tea-rags/`, bd tea-rags-mcp-fl2q.1.1).
 *
 * The filesystem adapter `ProjectConfigDir` produces these; the registry domain
 * consumes a parsed `ProjectConfigEnv` and never reads the files itself.
 */

/** File a project-config value came from: the committed file or its uncommitted overlay. */
export type ProjectConfigSource = "config.yml" | "config.local.yml";

export interface ProjectConfigEnv {
  /** Canonical registry env keys → string values, local overlay applied. */
  env: Record<string, string>;
  /** Which file each key's winning value came from. */
  sourceOf: Record<string, ProjectConfigSource>;
}

/** An embedding-identity key whose declared value disagrees with the one the index was built with. */
export interface EmbeddingIdentityDrift {
  /** Canonical registry env key, e.g. "EMBEDDING_MODEL". */
  key: string;
  declared: string;
  indexed: string;
  source: ProjectConfigSource | "env";
}
