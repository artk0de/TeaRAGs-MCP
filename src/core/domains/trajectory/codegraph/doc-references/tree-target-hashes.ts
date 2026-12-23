/**
 * Doc drift target hashes as a working tree has them (bd tea-rags-mcp-31pvm):
 * what `acknowledge_doc_sections` stamps when the request's tree has moved a
 * cited target past the index. Acknowledging against the index hash of such a
 * target is undone by the next index, which re-hashes the target from the
 * tree's text and finds the stamp stale.
 *
 * The hashes come from {@link DocTargetHashes} over the tree's state — the
 * index's files and definitions with the delta applied — so the hash function
 * is the one the next index runs, not a copy of it. Only targets the delta
 * touches are answered: a symbol or file target whose file the tree changed or
 * deleted, and a directory with a changed or deleted path anywhere below it.
 * Every other target keeps the index's hash. Pure.
 */
import type { DocTargetSnapshot } from "../../../../contracts/types/codegraph-storage.js";
import type { SymbolDefinition } from "../../../../contracts/types/codegraph.js";
import { DocTargetHashes } from "./target-body-hash.js";
import { decodeDocTargetKey } from "./target-key.js";

/** The tree's departure from the index: changed (modified or added) files with their text and walked definitions, deleted paths. */
export interface DocTargetTreeDelta {
  changed: ReadonlyMap<string, { text: string; symbols: readonly SymbolDefinition[] }>;
  deleted: ReadonlySet<string>;
}

export interface TreeDocTargetHashesInput {
  targetKeys: readonly string[];
  /** The index's definitions (`cg_symbols`). Read only for a directory target the delta touches. */
  indexSymbols: readonly SymbolDefinition[];
  /** Every file the index knows, code and docs. Read only for a directory target the delta touches. */
  indexFilePaths: Iterable<string>;
  tree: DocTargetTreeDelta;
}

/** A touched target's hash in the tree, or `gone` when the tree no longer holds it. */
export type TreeDocTargetHash = { kind: "hash"; hash: string } | { kind: "gone" };

/**
 * {@link treeDocTargetHashes} plus the snapshot of every directory and surface
 * hash it computed (bd tea-rags-mcp-bwilt.2): what an acknowledgement writes
 * beside a tree stamp, and what `review_docs` diffs a tree hash against.
 */
export interface TreeDocTargetHashes {
  hashes: Map<string, TreeDocTargetHash>;
  snapshots: DocTargetSnapshot[];
}

/** The tree hash of every target the delta touches, by key; an untouched target is absent. */
export function treeDocTargetHashes(input: TreeDocTargetHashesInput): Map<string, TreeDocTargetHash> {
  return treeDocTargetHashesWithSnapshots(input).hashes;
}

/** {@link treeDocTargetHashes} with the snapshots of the directory and surface hashes among them. */
export function treeDocTargetHashesWithSnapshots(input: TreeDocTargetHashesInput): TreeDocTargetHashes {
  const { tree } = input;
  const deltaPaths = [...tree.changed.keys(), ...tree.deleted];
  const touched = input.targetKeys.filter((key) => {
    const target = decodeDocTargetKey(key);
    // An env variable is read from anywhere and the delta carries no reads: the index's hash stands.
    if (target === null || target.kind === "env") return false;
    if (target.kind !== "directory") return tree.changed.has(target.relPath) || tree.deleted.has(target.relPath);
    return deltaPaths.some((relPath) => target.relPath === "" || relPath.startsWith(`${target.relPath}/`));
  });
  const answers = new Map<string, TreeDocTargetHash>();
  if (touched.length === 0) return { hashes: answers, snapshots: [] };

  const replaced = (relPath: string): boolean => tree.changed.has(relPath) || tree.deleted.has(relPath);
  const fileContentHashes = new Map<string, string>();
  for (const relPath of input.indexFilePaths) if (!tree.deleted.has(relPath)) fileContentHashes.set(relPath, "");
  // "" = known without a hash: the content hash comes from the tree text, as the synchronizer computes it.
  for (const relPath of tree.changed.keys()) fileContentHashes.set(relPath, "");
  const hashes = new DocTargetHashes({
    stored: new Map(),
    symbols: [
      ...input.indexSymbols.filter((definition) => !replaced(definition.relPath)),
      ...[...tree.changed.values()].flatMap((file) => file.symbols),
    ],
    fileContentHashes,
    fileContentHashesComplete: true,
    readFile: (relPath) => tree.changed.get(relPath)?.text,
  });
  for (const key of touched) {
    const hash = hashes.hashOf(key);
    answers.set(key, hash === undefined ? { kind: "gone" } : { kind: "hash", hash });
  }
  return { hashes: answers, snapshots: hashes.takeSnapshots() };
}
