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
 *   - A target the section no longer cites loses its stamp; a newly cited one
 *     is stamped with its current hash; one with no current hash gets none.
 */
import type { DocSectionTargetStamp } from "../../../../contracts/types/codegraph-storage.js";
import type { DocSection } from "../../../../contracts/types/doc-section-splitter.js";
import { fileContentHash } from "../../../../primitives/ids/index.js";
import type { DocSectionReferenceEdge } from "./section-references.js";
import { encodeDocTargetKey } from "./target-key.js";

/** One newly extracted section: its identity, its text hash and the drift targets it cites. */
export interface DocSectionTargets {
  headingPath: string[];
  sectionOrdinal: number;
  sectionTextHash: string;
  targetKeys: string[];
}

const sectionId = (headingPath: readonly string[], sectionOrdinal: number): string =>
  `${JSON.stringify(headingPath)}\u0000${sectionOrdinal}`;

/**
 * A doc's sections, in doc order, with their accepted edges → the stamping
 * input: the ordinal among same-heading sections, the text hash, and the cited
 * drift targets. A symbol edge cites its definition; a directory link edge
 * (`targetKind: "dir"`, bd tea-rags-mcp-bwilt) cites its directory; any other
 * link edge cites its file only when `isFileTarget` takes it — never a doc.
 */
export function docSectionTargets(
  sections: readonly { section: DocSection; edges: readonly DocSectionReferenceEdge[] }[],
  isFileTarget: (relPath: string) => boolean,
): DocSectionTargets[] {
  const seen = new Map<string, number>();
  return sections.map(({ section, edges }) => {
    const headingKey = JSON.stringify(section.headingPath);
    const sectionOrdinal = seen.get(headingKey) ?? 0;
    seen.set(headingKey, sectionOrdinal + 1);
    const targetKeys: string[] = [];
    for (const edge of edges) {
      if (edge.targetSymbolId !== null) {
        targetKeys.push(
          encodeDocTargetKey({ kind: "symbol", relPath: edge.targetRelPath, symbolId: edge.targetSymbolId }),
        );
      } else if (edge.targetKind === "dir") {
        targetKeys.push(encodeDocTargetKey({ kind: "directory", relPath: edge.targetRelPath }));
      } else if (isFileTarget(edge.targetRelPath)) {
        targetKeys.push(encodeDocTargetKey({ kind: "file", relPath: edge.targetRelPath }));
      }
    }
    return {
      headingPath: [...section.headingPath],
      sectionOrdinal,
      sectionTextHash: fileContentHash(section.text),
      targetKeys,
    };
  });
}

/**
 * The stamp rows of `docRelPath` after its re-extraction into `sections`,
 * from its `previous` stamps and the current target hashes (`hashOf`); a
 * section with no previous row is first-stamped through `firstStampOf`.
 */
export function stampDocSections(
  docRelPath: string,
  sections: readonly DocSectionTargets[],
  previous: readonly DocSectionTargetStamp[],
  hashOf: (targetKey: string) => string | undefined,
  firstStampOf?: (section: DocSectionTargets, targetKey: string, currentHash: string) => string,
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
        stamps.push({ ...kept, docRelPath });
        continue;
      }
      if (stampedHash === undefined) continue;
      const firstStamp =
        prior === undefined && firstStampOf ? firstStampOf(section, targetKey, stampedHash) : undefined;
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
