/**
 * A doc's section target stamps (bd tea-rags-mcp-ltqx3, spec decisions 2 and
 * 4): which hash of each cited target a section was last written or
 * acknowledged against. Pure.
 *
 * A section is `(headingPath, sectionOrdinal)` — the ordinal counts sections
 * with the same heading path in the doc — never a line range, so an edit above
 * a section moves none of its stamps. Its stored text hash rides on every one
 * of its stamp rows.
 *
 *   - Section text unchanged: its stored stamps carry over for every target it
 *     still cites. A re-extraction caused by a symbol delta (2ni6t) or by an
 *     edit elsewhere in the doc therefore never clears drift.
 *   - Section text changed: every cited target is stamped with its current
 *     hash — editing a section acknowledges it, and only it.
 *   - Section new (no stored stamp row): each cited target takes its first
 *     stamp from `firstStampOf` — the historical baseline
 *     (`historical-baseline.ts`), which stamps a sentinel when the target's
 *     newest commit is newer than the section's text. Without it, the current
 *     hash.
 *   - Section text unchanged, a directory target with no stored stamp (bd
 *     tea-rags-mcp-bwilt, rule b): first-stamped through `firstStampOf` too,
 *     so a section that predates directory targets is dated against the
 *     directory's membership history instead of reading clean. Its other
 *     targets keep their stamps. An edited section still acknowledges it.
 *   - Section text unchanged, a surface or lines key with no stored stamp (bd
 *     tea-rags-mcp-bwilt.2, spec §7): decided from the stamp of the key it
 *     replaced — the symbol key of the same definition, the file key of the
 *     same file. Clean (equal to that key's current hash) → the current hash,
 *     so an ack survives; dirty, a sentinel or no stamp → `firstStampOf`.
 *   - Section text unchanged, a carried stamp equal to the key's
 *     `previousRecipeHashOf` (bd tea-rags-mcp-lfj89: the surface hash before
 *     private members left it) → the current hash: clean under the old recipe
 *     stays clean, an ack survives. Any other carried stamp is kept as is.
 *   - Section text unchanged, a target added to a declared binding (bd
 *     tea-rags-mcp-ltqx3.7) → `firstStampOf`: extending a declaration does not
 *     claim the prose was checked against the new target.
 *   - A target the section no longer cites loses its stamp; a newly cited one
 *     is stamped with its current hash; one with no current hash gets none.
 */
import type { DocSectionTargetStamp } from "../../../../contracts/types/codegraph-storage.js";
import type { SymbolDefinitionKind } from "../../../../contracts/types/codegraph.js";
import type { DocSection } from "../../../../contracts/types/doc-section-splitter.js";
import { fileContentHash } from "../../../../primitives/ids/index.js";
import { isMemberSurfaceKind } from "./member-surface.js";
import type { DocSectionReferenceEdge } from "./section-references.js";
import { decodeDocTargetKey, encodeDocTargetKey, type DocDriftTarget } from "./target-key.js";

/**
 * The key a carried section cited before revision 11 in place of `target`
 * (spec §7): a surface key replaced the symbol key of the same definition, a
 * lines key the file key of its file. `undefined` for every other kind.
 */
function preRevisionKeyOf(target: DocDriftTarget): string | undefined {
  if (target.kind === "surface") {
    return encodeDocTargetKey({ kind: "symbol", relPath: target.relPath, symbolId: target.symbolId });
  }
  if (target.kind === "lines") return encodeDocTargetKey({ kind: "file", relPath: target.relPath });
  return undefined;
}

/**
 * Whether an unchanged section's `targetKey` with no stored stamp takes its
 * first stamp from the historical baseline. A directory key always does (bd
 * tea-rags-mcp-bwilt, rule b). A surface or lines key does unless the key it
 * replaced was stamped clean — its stamp equals that key's current hash — in
 * which case the section was clean, possibly acknowledged, and the ack
 * survives as a current stamp. A dirty stamp, a sentinel and no stamp at all
 * all go to the baseline. Any other key is stamped current.
 */
function baselinesCarriedTarget(
  targetKey: string,
  carried: ReadonlyMap<string, DocSectionTargetStamp>,
  hashOf: (targetKey: string) => string | undefined,
): boolean {
  const target = decodeDocTargetKey(targetKey);
  if (target === null) return false;
  if (target.kind === "directory") return true;
  const priorKey = preRevisionKeyOf(target);
  if (priorKey === undefined) return false;
  const priorStamp = carried.get(priorKey);
  return priorStamp === undefined || priorStamp.stampedHash !== hashOf(priorKey);
}

/** One newly extracted section: its identity, its text hash and the drift targets it cites. */
export interface DocSectionTargets {
  headingPath: string[];
  sectionOrdinal: number;
  sectionTextHash: string;
  targetKeys: string[];
  /** The targets are declared (`DocSection.codeBinding`): each new one is dated by history. */
  declared?: true;
}

const sectionId = (headingPath: readonly string[], sectionOrdinal: number): string =>
  `${JSON.stringify(headingPath)}\u0000${sectionOrdinal}`;

/**
 * Each section's ordinal among the doc's sections with the same heading path,
 * in doc order — the section identity a stamp carries. The one rule: stamping
 * and every reader that names a section's ordinal go through it.
 */
export function docSectionOrdinals(sections: readonly Pick<DocSection, "headingPath">[]): number[] {
  const seen = new Map<string, number>();
  return sections.map((section) => {
    const headingKey = JSON.stringify(section.headingPath);
    const ordinal = seen.get(headingKey) ?? 0;
    seen.set(headingKey, ordinal + 1);
    return ordinal;
  });
}

/**
 * A doc's sections, in doc order, with their accepted edges → the stamping
 * input: the ordinal among same-heading sections, the text hash, and the cited
 * drift targets. A symbol edge cites its definition; a directory link edge
 * (`targetKind: "dir"`, bd tea-rags-mcp-bwilt) cites its directory; any other
 * link edge cites its file only when `isFileTarget` takes it — never a doc.
 * bd tea-rags-mcp-bwilt.2: a symbol edge whose definition `symbolKindOf`
 * names a type kind cites its member surface instead (an unknown kind keeps
 * the symbol key), and a file link carrying a line anchor cites its lines.
 * bd tea-rags-mcp-rgogz: an env edge cites its variable by name, never the
 * file it happens to be read in.
 */
export function docSectionTargets(
  sections: readonly { section: DocSection; edges: readonly DocSectionReferenceEdge[] }[],
  isFileTarget: (relPath: string) => boolean,
  symbolKindOf?: (relPath: string, symbolId: string) => SymbolDefinitionKind | undefined,
): DocSectionTargets[] {
  const ordinals = docSectionOrdinals(sections.map(({ section }) => section));
  return sections.map(({ section, edges }, at) => {
    const sectionOrdinal = ordinals[at] ?? 0;
    const targetKeys: string[] = [];
    for (const edge of edges) {
      if (edge.untracked === true) continue;
      if (edge.kind === "env") {
        targetKeys.push(encodeDocTargetKey({ kind: "env", name: edge.mention }));
      } else if (edge.targetSymbolId !== null) {
        const surface = isMemberSurfaceKind(symbolKindOf?.(edge.targetRelPath, edge.targetSymbolId));
        targetKeys.push(
          encodeDocTargetKey({
            kind: surface ? "surface" : "symbol",
            relPath: edge.targetRelPath,
            symbolId: edge.targetSymbolId,
          }),
        );
      } else if (edge.targetKind === "dir") {
        targetKeys.push(encodeDocTargetKey({ kind: "directory", relPath: edge.targetRelPath }));
      } else if (isFileTarget(edge.targetRelPath)) {
        targetKeys.push(
          edge.lineRange
            ? encodeDocTargetKey({ kind: "lines", relPath: edge.targetRelPath, ...edge.lineRange })
            : encodeDocTargetKey({ kind: "file", relPath: edge.targetRelPath }),
        );
      }
    }
    return {
      headingPath: [...section.headingPath],
      sectionOrdinal,
      sectionTextHash: fileContentHash(section.text),
      targetKeys,
      ...(section.codeBinding === undefined ? {} : { declared: true as const }),
    };
  });
}

/**
 * The stamp rows of `docRelPath` after its re-extraction into `sections`,
 * from its `previous` stamps and the current target hashes (`hashOf`); a
 * section with no previous row — and an unchanged section's unstamped
 * directory target — is first-stamped through `firstStampOf`. A carried
 * stamp equal to `previousRecipeHashOf` of its key moves to the current hash.
 */
export function stampDocSections(
  docRelPath: string,
  sections: readonly DocSectionTargets[],
  previous: readonly DocSectionTargetStamp[],
  hashOf: (targetKey: string) => string | undefined,
  firstStampOf?: (section: DocSectionTargets, targetKey: string, currentHash: string) => string,
  previousRecipeHashOf?: (targetKey: string) => string | undefined,
): DocSectionTargetStamp[] {
  const stored = new Map<string, { sectionTextHash: string; byTarget: Map<string, DocSectionTargetStamp> }>();
  for (const stamp of previous) {
    const id = sectionId(stamp.headingPath, stamp.sectionOrdinal);
    let entry = stored.get(id);
    if (!entry) {
      entry = { sectionTextHash: stamp.sectionTextHash, byTarget: new Map() };
      stored.set(id, entry);
    }
    entry.byTarget.set(stamp.targetKey, stamp);
  }

  const stamps: DocSectionTargetStamp[] = [];
  for (const section of sections) {
    const prior = stored.get(sectionId(section.headingPath, section.sectionOrdinal));
    const carried = prior?.sectionTextHash === section.sectionTextHash ? prior.byTarget : undefined;
    for (const targetKey of new Set(section.targetKeys)) {
      // Asked for every cited target, carried or not, so each one has a current hash to be compared with.
      const stampedHash = hashOf(targetKey);
      const kept = carried?.get(targetKey);
      if (kept) {
        const cleanUnderPreviousRecipe =
          stampedHash !== undefined && kept.stampedHash === previousRecipeHashOf?.(targetKey);
        stamps.push(cleanUnderPreviousRecipe ? { ...kept, docRelPath, stampedHash } : { ...kept, docRelPath });
        continue;
      }
      if (stampedHash === undefined) continue;
      const firstStamped =
        prior === undefined ||
        (carried !== undefined && (section.declared === true || baselinesCarriedTarget(targetKey, carried, hashOf)));
      const firstStamp = firstStamped && firstStampOf ? firstStampOf(section, targetKey, stampedHash) : undefined;
      stamps.push({
        docRelPath,
        headingPath: [...section.headingPath],
        sectionOrdinal: section.sectionOrdinal,
        sectionTextHash: section.sectionTextHash,
        targetKey,
        stampedHash: firstStamp ?? stampedHash,
      });
    }
  }
  return stamps;
}
