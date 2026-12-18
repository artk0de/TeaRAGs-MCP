/**
 * One doc section → its stored doc references (bd tea-rags-mcp-kv08a): the
 * accepted doc→code edges and the broken references. The single entry the
 * `DocReferenceBuilder` calls per section. Pure.
 */
import type {
  DocBrokenReferenceRow,
  DocReferenceEdgeRow,
  DocReferenceKind,
  DocReferenceResolution,
} from "../../../../contracts/types/codegraph-storage.js";
import type { DocSection } from "../../../../contracts/types/doc-section-splitter.js";
import { acceptDocReference } from "./acceptance.js";
import { extractLinkMentions, extractSymbolMentions, type SymbolMentionShape } from "./mention-extraction.js";
import { resolveLinkTarget, type DocReferenceResolver, type LinkTargetMatch } from "./mention-resolution.js";

/** Bump when extraction, resolution or acceptance changes what a doc section yields. */
export const DOC_REFERENCE_REVISION = 1;

export interface DocSectionReferences {
  edges: DocReferenceEdgeRow[];
  broken: DocBrokenReferenceRow[];
}

/** A link's match on the same scale as a symbol's resolution. */
const LINK_RESOLUTION: Record<LinkTargetMatch, DocReferenceResolution> = {
  exact: "exact",
  "unique-suffix": "unique-name",
  "ambiguous-suffix": "ambiguous",
};

/** A link target that looks like a repo path: it has a directory part or a file extension. */
const PATH_SHAPED_TARGET = /\/|\.[A-Za-z0-9]{1,8}$/u;
/** `A::B`, `Class#m`, `Class.m` — the symbol shapes precise enough to call broken when unresolved. */
const QUALIFIED_SHAPES = new Set<SymbolMentionShape>(["qualified", "member"]);

/**
 * Extract, resolve and gate every mention of one section. An edge is a mention
 * that resolved and passed {@link acceptDocReference}; a self-link to the
 * section's own file is no edge. A broken reference is a path-shaped link or a
 * qualified symbol mention that resolved to nothing — a bare identifier never
 * is (too noisy), external URLs and anchor-only links are ignored, and a
 * resolved mention the gates reject is neither. Both lists are deduplicated and
 * keep first-mention order, links before symbols.
 */
export function extractSectionReferences(section: DocSection, resolver: DocReferenceResolver): DocSectionReferences {
  const docRelPath = section.relPath;
  const location = (): Omit<DocBrokenReferenceRow, "kind" | "mention"> => ({
    docRelPath,
    sectionStart: section.startLine,
    sectionEnd: section.endLine,
    headingPath: [...section.headingPath],
  });
  const edges = new Map<string, DocReferenceEdgeRow>();
  const broken = new Map<string, DocBrokenReferenceRow>();
  const addEdge = (row: Omit<DocReferenceEdgeRow, keyof ReturnType<typeof location>>): void => {
    const key = `${row.kind}\u0000${row.targetSymbolId ?? row.targetRelPath}\u0000${row.mention}`;
    if (!edges.has(key)) edges.set(key, { ...location(), ...row });
  };
  const addBroken = (kind: DocReferenceKind, mention: string): void => {
    const key = `${kind}\u0000${mention}`;
    if (!broken.has(key)) broken.set(key, { ...location(), kind, mention });
  };

  for (const link of extractLinkMentions(section.text)) {
    const verdict = resolveLinkTarget(docRelPath, link, resolver.files);
    if (verdict.status !== "resolved") {
      // External URLs and anchor-only links are never broken references.
      const pathShaped = link.form === "path" || PATH_SHAPED_TARGET.test(link.target);
      if (verdict.status === "dead" && pathShaped) addBroken("link", link.raw);
      continue;
    }
    if (verdict.path === docRelPath) continue;
    const resolution = LINK_RESOLUTION[verdict.match];
    const gate = acceptDocReference(
      {
        kind: "link",
        sourcePath: docRelPath,
        mention: link.raw,
        targetKind: verdict.targetKind,
        target: verdict.path,
        targetPath: verdict.path,
        resolution,
        candidatePaths: verdict.candidatePaths,
      },
      resolver,
    );
    if (!gate.accepted) continue;
    addEdge({ kind: "link", mention: link.raw, targetSymbolId: null, targetRelPath: verdict.path, resolution });
  }

  for (const mention of extractSymbolMentions(section.text)) {
    const verdict = resolver.symbols.resolve(mention.mention, mention.shape, docRelPath);
    if (verdict === null) {
      if (QUALIFIED_SHAPES.has(mention.shape)) addBroken("symbol", mention.raw);
      continue;
    }
    const gate = acceptDocReference(
      {
        kind: "symbol",
        sourcePath: docRelPath,
        mention: mention.raw,
        targetKind: "symbol",
        target: verdict.target,
        targetPath: verdict.targetPath,
        resolution: verdict.resolution,
        shape: mention.shape,
        matchedPart: verdict.matchedPart,
        candidatePaths: verdict.candidatePaths,
      },
      resolver,
    );
    if (!gate.accepted) continue;
    addEdge({
      kind: "symbol",
      mention: mention.raw,
      targetSymbolId: verdict.target,
      targetRelPath: verdict.targetPath,
      resolution: verdict.resolution,
    });
  }

  return { edges: [...edges.values()], broken: [...broken.values()] };
}
