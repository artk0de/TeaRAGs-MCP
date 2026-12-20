/**
 * Member surface verdicts of the `docReferences` review section (bd
 * tea-rags-mcp-bwilt.2 T7, spec §3 S5): a doc section citing a type — a class,
 * interface, enum, type alias or module — drifts on the type's member surface
 * (its own header and residual lines, each direct member's header, the member
 * set), not on its body. So an edit inside a member body no longer lists the
 * type's citers; a header edit or an added or removed member lists them, `via:
 * "member surface"`.
 *
 * The verdict compares the stored surface hash (the index's, `cg_doc_target_hashes`)
 * with the hash the tree's text and walked definitions give, computed by
 * `treeDocTargetHashes` — the function the next index runs, so header vs body
 * is decided by `MemberSurfaceIndex`, never by a second lexer here. Only cited
 * types have a stored surface hash. A type the review cannot judge (no stored
 * hash read, no extraction, no tree text, a file the walker does not yield)
 * gets no verdict and keeps the body-overlap behaviour.
 */
import type { SymbolDefinition } from "../../../../contracts/types/codegraph.js";
import {
  encodeDocTargetKey,
  isMemberSurfaceKind,
  treeDocTargetHashes,
} from "../../../../domains/trajectory/codegraph/doc-references/index.js";
import { extractFileInMemory, symbolDefinitionsOf } from "../../../../domains/trajectory/codegraph/index.js";
import type { ReviewSectionContext } from "./review-section-provider.js";

/** Per judged type id: whether the change moved its member surface. */
export interface MemberSurfaceVerdicts {
  /** Types whose surface the change moved — their citers are listed `via: "member surface"`. */
  surfaceChanged: ReadonlySet<string>;
  /** Types whose surface the change left as it was — a body-only edit, their citers are not listed. */
  bodyOnly: ReadonlySet<string>;
}

const NO_VERDICTS: MemberSurfaceVerdicts = { surfaceChanged: new Set(), bodyOnly: new Set() };

/** The member surface verdict of every cited type-kind definition the index holds in `liveFiles`. */
export async function judgeMemberSurfaces(
  context: Pick<ReviewSectionContext, "graphDb" | "reviewEdgeExtraction" | "readTreeFileText">,
  definitions: readonly SymbolDefinition[],
  liveFiles: readonly string[],
  removed: ReadonlySet<string>,
): Promise<MemberSurfaceVerdicts> {
  const { graphDb, reviewEdgeExtraction: extraction, readTreeFileText } = context;
  const listDocTargetHashes = graphDb?.listDocTargetHashes;
  if (typeof listDocTargetHashes !== "function" || extraction === undefined || readTreeFileText === undefined) {
    return NO_VERDICTS;
  }
  const live = new Set(liveFiles);
  const typeIds = new Map<string, { relPath: string; symbolId: string }>();
  for (const definition of definitions) {
    if (!live.has(definition.relPath) || removed.has(definition.symbolId)) continue;
    if (!isMemberSurfaceKind(definition.symbolKind)) continue;
    const target = { kind: "surface" as const, relPath: definition.relPath, symbolId: definition.symbolId };
    typeIds.set(encodeDocTargetKey(target), target);
  }
  if (typeIds.size === 0) return NO_VERDICTS;
  const stored = await listDocTargetHashes.call(graphDb, [...typeIds.keys()]);
  if (stored.length === 0) return NO_VERDICTS;

  const changed = new Map<string, { text: string; symbols: readonly SymbolDefinition[] }>();
  for (const { targetKey } of stored) {
    const relPath = typeIds.get(targetKey)?.relPath;
    if (relPath === undefined || changed.has(relPath)) continue;
    const text = readTreeFileText(relPath);
    const extracted = text === undefined ? null : extractFileInMemory(extraction, relPath, text);
    if (text !== undefined && extracted !== null) {
      changed.set(relPath, { text, symbols: symbolDefinitionsOf(extracted) });
    }
  }
  const judgedTargetHashes = stored.filter(({ targetKey }) => changed.has(typeIds.get(targetKey)?.relPath ?? ""));
  const treeHashes = treeDocTargetHashes({
    targetKeys: judgedTargetHashes.map((row) => row.targetKey),
    indexSymbols: [],
    indexFilePaths: [],
    tree: { changed, deleted: new Set() },
  });
  const surfaceChanged = new Set<string>();
  const bodyOnly = new Set<string>();
  for (const { targetKey, targetHash } of judgedTargetHashes) {
    const symbolId = typeIds.get(targetKey)?.symbolId;
    const treeHash = treeHashes.get(targetKey);
    // A type the tree no longer declares is the removal path's, not a surface verdict.
    if (symbolId === undefined || treeHash?.kind !== "hash") continue;
    (treeHash.hash === targetHash ? bodyOnly : surfaceChanged).add(symbolId);
  }
  return { surfaceChanged, bodyOnly };
}

/**
 * The symbol ids whose doc citers the change lists: every removed one, every
 * changed one but a type whose surface it left unmoved, and every type whose
 * surface it moved — a member added or removed may touch no line of the
 * type's own chunk.
 */
export function citedSymbolIds(
  changed: ReadonlySet<string>,
  removed: ReadonlySet<string>,
  verdicts: MemberSurfaceVerdicts,
): string[] {
  const kept = [...changed].filter((symbolId) => !verdicts.bodyOnly.has(symbolId));
  return [...new Set([...removed, ...kept, ...verdicts.surfaceChanged])];
}
