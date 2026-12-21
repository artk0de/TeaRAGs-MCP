/**
 * The committed side of a project's linguist-generated files — files a build
 * regenerates in place, so their working copy is not what a doc cites (bd
 * tea-rags-mcp-rjoki, tea-rags-mcp-yvicp). Read by the doc-target tree view
 * and by the index's doc-target hashing; implemented over the git CLI in
 * `adapters/vcs/git/git-cli/working-tree.ts` and injected by bootstrap, so
 * neither reader imports a VCS adapter. Paths are relative to `root`.
 */
export interface LinguistGeneratedFiles {
  /** Which of `relPaths` carry the git attribute — ONE batched read, rejecting when git cannot answer. */
  generatedPaths: (root: string, relPaths: readonly string[]) => Promise<ReadonlySet<string>>;
  /** `relPath`'s text at HEAD; undefined when HEAD does not hold it. */
  readCommittedText: (root: string, relPath: string) => Promise<string | undefined>;
}
