/**
 * Stamps a batch of re-extracted docs (bd tea-rags-mcp-ltqx3): the stamp
 * rules of `section-stamps.ts`, with the first stamp of every new section
 * decided by the historical baseline in one asynchronous step per batch.
 *
 * Two passes of the pure `stampDocSections`: the first only records which
 * (section, target) pairs need a first stamp, the baseline decides them, the
 * second writes the rows with those decisions.
 * An env target (bd tea-rags-mcp-rgogz) is no candidate: its hash spans every
 * file reading the name, and blaming one of them would date the wrong change.
 */
import type { DocReferenceEdgeRow, DocSectionTargetStamp } from "../../../../contracts/types/codegraph-storage.js";
import type { DocSection } from "../../../../contracts/types/doc-section-splitter.js";
import { DocHistoricalBaseline, type FirstStampCandidate } from "./historical-baseline.js";
import { docSectionTargets, stampDocSections, type DocSectionTargets } from "./section-stamps.js";
import type { DocTargetHashes } from "./target-body-hash.js";
import { decodeDocTargetKey } from "./target-key.js";

/** One re-extracted doc: its sections with their accepted edges, and its stored stamps. */
export interface DocStampInput {
  relPath: string;
  sections: readonly { section: DocSection; edges: readonly DocReferenceEdgeRow[] }[];
  previous: readonly DocSectionTargetStamp[];
}

export interface DocSectionStamperInput {
  targets: DocTargetHashes;
  /** A link target that is a drift target. */
  isFileTarget: (relPath: string) => boolean;
  /** Absent → a new section is stamped with the current hashes. */
  baseline?: DocHistoricalBaseline;
  /** The surface recipe migration (bd tea-rags-mcp-lfj89): a key's hash under the previous recipe. */
  previousRecipeHashOf?: (targetKey: string) => string | undefined;
}

export class DocSectionStamper {
  constructor(private readonly input: DocSectionStamperInput) {}

  /** Every doc's full stamp set, by doc path. */
  async stamp(docs: readonly DocStampInput[]): Promise<Map<string, DocSectionTargetStamp[]>> {
    const { targets, isFileTarget, baseline, previousRecipeHashOf } = this.input;
    const hashOf = (targetKey: string) => targets.hashOf(targetKey);
    const prepared = docs.map((doc) => {
      // bd tea-rags-mcp-bwilt.2: a type mention keys its member surface, by the kind of its current definition.
      const sectionTargets = docSectionTargets(doc.sections, isFileTarget, (relPath, symbolId) =>
        targets.symbolKindOf(relPath, symbolId),
      );
      const sectionOf = new Map<DocSectionTargets, DocSection>(
        sectionTargets.map((target, at) => [target, doc.sections[at]?.section] as [DocSectionTargets, DocSection]),
      );
      return { doc, sectionTargets, sectionOf };
    });

    let decided = new Map<string, string>();
    if (baseline) {
      const candidates: FirstStampCandidate[] = [];
      for (const { doc, sectionTargets, sectionOf } of prepared) {
        stampDocSections(doc.relPath, sectionTargets, doc.previous, hashOf, (target, targetKey, currentHash) => {
          const section = sectionOf.get(target);
          // bd tea-rags-mcp-rgogz: an env variable has no path to date in history; it stamps current.
          if (section && decodeDocTargetKey(targetKey)?.kind !== "env") {
            candidates.push(this.candidate(doc.relPath, section, targetKey, currentHash));
          }
          return currentHash;
        });
      }
      decided = await baseline.decide(candidates);
    }

    const stamps = new Map<string, DocSectionTargetStamp[]>();
    for (const { doc, sectionTargets, sectionOf } of prepared) {
      stamps.set(
        doc.relPath,
        stampDocSections(
          doc.relPath,
          sectionTargets,
          doc.previous,
          hashOf,
          (target, targetKey, currentHash) => {
            const section = sectionOf.get(target);
            if (!section) return currentHash;
            return (
              decided.get(DocHistoricalBaseline.candidateKey(doc.relPath, section.startLine, targetKey)) ?? currentHash
            );
          },
          previousRecipeHashOf,
        ),
      );
    }
    return stamps;
  }

  private candidate(
    docRelPath: string,
    section: DocSection,
    targetKey: string,
    currentHash: string,
  ): FirstStampCandidate {
    const target = decodeDocTargetKey(targetKey);
    const symbolRanges = this.input.targets.definitionRanges(targetKey);
    return {
      docRelPath,
      startLine: section.startLine,
      endLine: section.endLine,
      targetKey,
      ...(target ? { targetKind: target.kind } : {}),
      targetRelPath: target === null || target.kind === "env" ? "" : target.relPath,
      ...(symbolRanges ? { symbolRanges } : {}),
      currentHash,
    };
  }
}
