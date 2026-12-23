/**
 * What the project's TRACKED files say about env variable names (bd
 * tea-rags-mcp-rgogz) — the text outside the index the doc-reference hook
 * judges a documented name by. Implemented over the git CLI in
 * `adapters/vcs/git/git-cli/tracked-env-names.ts` and injected by bootstrap, so
 * the codegraph trajectory never imports a VCS adapter. Both reads reject when
 * git cannot answer (no repository, spawn failure): the caller then calls no
 * name broken.
 */
export interface TrackedEnvNames {
  /**
   * Which of `names` a tracked non-doc file accounts for, tests included: the
   * name stands there as a word, or a literal piece of it joined to a runtime
   * value (`${prefix}_CONE_MAX`, `"TEA_RAGS_" + key`) can spell it.
   */
  accountedFor: (projectRoot: string, names: readonly string[]) => Promise<ReadonlySet<string>>;
  /** The tracked env sample files (`.env.example`, …), project-relative, indexed or not. */
  sampleFiles: (projectRoot: string) => Promise<readonly string[]>;
}
