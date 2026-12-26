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
import { resolveDeclaredReference } from "./declared-references.js";
import { extractEnvVariableMentions, isChangelogDoc } from "./env-variable-mentions.js";
import { parseLineAnchor, type DocLineRange } from "./line-anchor.js";
import { mentionedMember } from "./member-declaration.js";
import { extractLinkMentions, extractSymbolMentions, type SymbolMentionShape } from "./mention-extraction.js";
import {
  linkTargetExists,
  resolveFileNameMention,
  resolveLinkTarget,
  type DocReferenceResolver,
  type LinkTargetMatch,
  type SymbolMentionResolution,
} from "./mention-resolution.js";
import { isBrokenPathMention } from "./path-mention.js";

/**
 * Bump when extraction, resolution or acceptance changes what a doc section yields.
 * 8 (bd tea-rags-mcp-bwilt): a directory link now stamps a directory target, so
 * every doc re-extracts once and each new directory key is first-stamped from
 * git history while the section's other stamps and acks carry over.
 * 9 (bd tea-rags-mcp-n2qwk): a member mention its owner's body declares is no
 * longer broken, so every doc re-extracts once to drop those broken rows.
 * 10 (bd tea-rags-mcp-7m6lf): a heading's inline code stays in its section's
 * headingPath (`Recipe x`, was `Recipe `), so every doc re-extracts once; the
 * sections under such headings get new keys and their acks reset.
 * 11 (bd tea-rags-mcp-bwilt.2): a type mention now stamps its member surface
 * and a line-anchored link its lines, so every doc re-extracts once; each new
 * surface / lines key of an unchanged section stamps current when the symbol /
 * file key it replaces was stamped clean (its ack survives), else it goes to
 * the historical baseline.
 * 12 (bd tea-rags-mcp-lfj89): a member the walker records private leaves the
 * member surface, so every stored surface key is rehashed once and a carried
 * surface stamp that was clean under the revision-11 recipe stamps current.
 * 13 (bd tea-rags-mcp-ze483): a dead inline path or scheme-less autolink is
 * broken only when it is path-shaped, carries no placeholder syntax and git
 * history once tracked it (`isBrokenPathMention`), so every doc re-extracts
 * once to drop the never-tracked rows.
 * 14 (bd tea-rags-mcp-ymf05): a docs sub-collection's files are link targets,
 * so every doc re-extracts once to gain its edges into them.
 * 15 (bd tea-rags-mcp-rgogz): an env variable name is a reference, so every
 * doc re-extracts once to gain its `env` edges and broken rows. A section's
 * other stamps and acks carry over; its new env keys stamp current.
 * 16 (bd tea-rags-mcp-ltqx3.7): a doc's frontmatter may declare the code it
 * describes, so every doc re-extracts once to pick up a declaration it already
 * carries. A doc without one keeps its rows, stamps and acks.
 */
export const DOC_REFERENCE_REVISION = 16;

/** The first revision whose docs carry `env` edges; below it a missing edge says nothing about a name. */
export const ENV_REFERENCE_REVISION = 15;

/** The first revision whose member surface leaves private members out; an index below it migrates its surface stamps. */
export const PRIVATE_MEMBER_SURFACE_REVISION = 12;

/**
 * bd tea-rags-mcp-n2qwk: an `Owner.member` mention whose member has no symbol
 * row — an interface / type property, a class field — while its owner resolved
 * uniquely is a reference to the owner, not a broken one, when the owner's own
 * lines declare the member (`DocReferenceResolver#declaresMember`, heard as a
 * `member` key). The owner edge was already stored; only the broken row goes.
 * A body edit that drops the member moves no symbol row, so it surfaces as the
 * owner edge's drift, not as a broken row, until the doc re-extracts.
 */
function ownerDeclaresMentionedMember(
  verdict: SymbolMentionResolution | null,
  mention: string,
  resolver: DocReferenceResolver,
): boolean {
  if (verdict?.matchedPart !== "owner" || verdict.resolution === "ambiguous") return false;
  const member = mentionedMember(mention);
  if (member === null || resolver.declaresMember === undefined) return false;
  return resolver.declaresMember(verdict.target, verdict.targetPath, member);
}

/**
 * bd tea-rags-mcp-n2qwk: an owner-only verdict that is ambiguous because ONE
 * owner id is defined in several files (`CallRef` the contract interface and a
 * file-local `type CallRef = …` alias) narrows to the single definition whose
 * lines declare the member — the member picks the owner. Any other verdict,
 * owners of different ids, and zero or several declaring definitions come back
 * unchanged, so the ambiguous gates still decide them.
 */
function narrowOwnerByMember(
  verdict: SymbolMentionResolution | null,
  mention: string,
  resolver: DocReferenceResolver,
): SymbolMentionResolution | null {
  if (verdict?.matchedPart !== "owner" || verdict.resolution !== "ambiguous") return verdict;
  const member = mentionedMember(mention);
  const { declaresMember } = resolver;
  if (member === null || declaresMember === undefined) return verdict;
  const definitions = resolver.symbols.definitionsWithId(verdict.target) ?? [];
  if (definitions.length !== verdict.candidates) return verdict;
  const declaring = definitions.filter((row) => declaresMember(row.symbolId, row.relPath, member));
  const [only] = declaring;
  if (declaring.length !== 1 || only === undefined) return verdict;
  return {
    ...verdict,
    resolution: "unique-name",
    candidates: 1,
    targetPath: only.relPath,
    targetLine: only.startLine ?? 0,
    candidateSample: [only.symbolId],
    candidatePaths: [only.relPath],
  };
}

/**
 * An accepted edge as stamping sees it (bd tea-rags-mcp-bwilt): the stored row
 * plus `targetKind: "dir"` on a link the resolver read as a directory, so
 * `docSectionTargets` keys it as a directory without guessing from path
 * prefixes. In memory only — `cg_doc_edges` stores the bare row, and file and
 * doc links keep exactly that shape.
 * bd tea-rags-mcp-bwilt.2: `lineRange` is the parsed line anchor of a file
 * link (`#L40-58`), so `docSectionTargets` keys it as a lines target — also
 * in memory only.
 */
export interface DocSectionReferenceEdge extends DocReferenceEdgeRow {
  targetKind?: "dir";
  lineRange?: DocLineRange;
  /** Found in text a declared binding stands for (`DocSection.trackedText`): stored as a citation, never stamped. */
  untracked?: true;
}

export interface DocSectionReferences {
  edges: DocSectionReferenceEdge[];
  broken: DocBrokenReferenceRow[];
}

/** A link's match on the same scale as a symbol's resolution. */
const LINK_RESOLUTION: Record<LinkTargetMatch, DocReferenceResolution> = {
  exact: "exact",
  "unique-suffix": "unique-name",
  "ambiguous-suffix": "ambiguous",
};

/** A file link's parsed line anchor (spec §5), spread onto its edge; a directory link never has one. */
function lineRangeOf(targetKind: string, anchor: string | null): { lineRange?: DocLineRange } {
  const lineRange = targetKind === "dir" ? undefined : parseLineAnchor(anchor);
  return lineRange ? { lineRange } : {};
}

/** A link target that looks like a repo path: it has a directory part or a file extension. */
const PATH_SHAPED_TARGET = /\/|\.[A-Za-z0-9]{1,8}$/u;
/** `A::B`, `Class#m`, `Class.m` — the symbol shapes precise enough to call broken when unresolved. */
const QUALIFIED_SHAPES = new Set<SymbolMentionShape>(["qualified", "member"]);

/**
 * Extract, resolve and gate every mention of one section. An edge is a mention
 * that resolved and passed {@link acceptDocReference}; a self-link to the
 * section's own file is no edge. A broken reference is a path-shaped link that
 * resolved to nothing and does not exist on disk (`resolver.pathExists`) — an
 * inline path or autolink also once tracked in git ({@link isBrokenPathMention}) — or a
 * qualified symbol mention whose member did not resolve while its container is
 * an in-project symbol (`SymbolMentionIndex#containerResolves`). Never broken:
 * a bare identifier or a bare file name (too noisy), an abbreviated path
 * several files or directories end in, external URLs and anchor-only links,
 * a link whose every reading escapes the project root, and a resolved mention
 * the gates reject. An env variable name (`envVerdict`) is an `env` edge when
 * the code reads it and a broken `env` reference when nothing defines it; it
 * passes no gate, naming no file or symbol, and stands beside the symbol edge
 * of a constant spelled the same. Both lists are deduplicated and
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
  const edges = new Map<string, DocSectionReferenceEdge>();
  const broken = new Map<string, DocBrokenReferenceRow>();
  const addEdge = (row: Omit<DocSectionReferenceEdge, keyof ReturnType<typeof location>>): void => {
    const key = `${row.kind}\u0000${row.targetSymbolId ?? row.targetRelPath}\u0000${row.mention}`;
    if (edges.has(key)) return;
    const untracked = section.trackedText !== undefined && !section.trackedText.includes(row.mention);
    edges.set(key, { ...location(), ...row, ...(untracked ? { untracked: true as const } : {}) });
  };
  const addBroken = (kind: DocReferenceKind, mention: string): void => {
    const key = `${kind}\u0000${mention}`;
    if (!broken.has(key)) broken.set(key, { ...location(), kind, mention });
  };
  if (section.codeBinding !== undefined) {
    const { targets, invalid } = section.codeBinding;
    if (targets.length === 0 && invalid.length === 0) resolver.noteCodeFree?.(docRelPath);
    for (const mention of invalid) addBroken("link", mention);
    for (const mention of targets) {
      const references = resolveDeclaredReference(mention, resolver);
      if (references === undefined) addBroken("link", mention);
      for (const reference of references ?? []) {
        addEdge({
          kind: reference.targetSymbolId === null ? "link" : "symbol",
          mention,
          resolution: "exact",
          ...reference,
        });
      }
    }
    return { edges: [...edges.values()], broken: [...broken.values()] };
  }
  const { pathExists } = resolver;
  const existsOnDisk = (target: string): boolean =>
    pathExists !== undefined && linkTargetExists(docRelPath, target, pathExists);

  for (const link of extractLinkMentions(section.text)) {
    const fileName = link.form === "file-name";
    const verdict = fileName
      ? resolveFileNameMention(link.target, link.anchor, resolver.files)
      : resolveLinkTarget(docRelPath, link, resolver.files);
    if (verdict.status !== "resolved") {
      // External URLs, anchor-only links, ambiguous abbreviations and bare file names are never broken.
      const pathShaped = link.form === "path" || PATH_SHAPED_TARGET.test(link.target);
      if (
        verdict.status === "dead" &&
        pathShaped &&
        !fileName &&
        !existsOnDisk(link.target) &&
        (link.form === "markdown" || isBrokenPathMention(docRelPath, link.target, link.raw, resolver.everTracked))
      ) {
        addBroken("link", link.raw);
      }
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
    addEdge({
      kind: "link",
      mention: link.raw,
      targetSymbolId: null,
      targetRelPath: verdict.path,
      resolution,
      ...(verdict.targetKind === "dir" ? { targetKind: "dir" as const } : {}),
      ...lineRangeOf(verdict.targetKind, verdict.anchor),
    });
  }

  for (const mention of extractSymbolMentions(section.text)) {
    const verdict = narrowOwnerByMember(
      resolver.symbols.resolve(mention.mention, mention.shape, docRelPath),
      mention.mention,
      resolver,
    );
    if (
      QUALIFIED_SHAPES.has(mention.shape) &&
      verdict?.matchedPart !== "full" &&
      resolver.symbols.containerResolves(mention.mention) &&
      !ownerDeclaresMentionedMember(verdict, mention.mention, resolver)
    ) {
      addBroken("symbol", mention.raw);
    }
    if (verdict === null) continue;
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

  const { envVerdict } = resolver;
  if (envVerdict !== undefined && !isChangelogDoc(docRelPath)) {
    for (const name of extractEnvVariableMentions(section.text, section.fencedText)) {
      const verdict = envVerdict(name);
      if (verdict.status === "read") {
        addEdge({
          kind: "env",
          mention: name,
          targetSymbolId: null,
          targetRelPath: verdict.targetRelPath,
          resolution: "exact",
        });
      } else if (verdict.status === "broken" && resolver.symbols.definitionsWithShortName(name) === undefined) {
        // An indexed constant of that name defines it, whatever the tracked text answered.
        addBroken("env", name);
      }
    }
  }

  return { edges: [...edges.values()], broken: [...broken.values()] };
}
