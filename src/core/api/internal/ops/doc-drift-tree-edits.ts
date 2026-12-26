/**
 * The stored doc drift a working tree's own doc edits have overtaken (bd
 * tea-rags-mcp-jlt9n). Doc sections are extracted at index time, so a section
 * the agent just edited reads dirty — or a mention it just fixed reads broken —
 * until the next index. In the tree view of `review_docs` every doc a listed
 * row lives in is read from the tree; a doc whose text hash differs from the
 * one its sections were extracted from is re-split with the splitter the index
 * cuts sections with, and each stored row is compared with the tree's section:
 *
 * - dirty: by (headingPath, ordinal) → section text hash, the hash the stamp
 *   carry-over of `stampDocSections` compares. A differing hash, or a section
 *   the tree no longer has (heading renamed, section deleted), is an edit
 *   pending the next index — not dirty.
 * - broken: the index keeps no section text for a section that cites nothing
 *   resolvable, so a broken mention is pending only when no tree section under
 *   its heading still holds the mention (fixed, heading renamed, deleted). An
 *   edit that kept the mention leaves it broken: it still is.
 *
 * Docs are read from the tree, not from the request's delta: the delta is
 * routed to the addressed collection, and a doc a docs child admits never
 * shows in the main collection's delta although its drift lives in the main
 * graph. A doc the tree left as indexed, one the tree cannot yield (unless the
 * tree deleted it), and a section without a stored text hash keep their verdict.
 */
import type { CollectionGraphHandle } from "../../../adapters/duckdb/pool.js";
import type { DocBrokenReferenceGroup, DocSectionTargetStamp } from "../../../contracts/types/codegraph-storage.js";
import type { DocSection, DocSectionSplitter } from "../../../contracts/types/doc-section-splitter.js";
import { docSectionTargets } from "../../../domains/trajectory/codegraph/doc-references/index.js";
import { fileContentHash } from "../../../primitives/ids/index.js";

type DocSectionIdentity = Pick<DocSectionTargetStamp, "docRelPath" | "headingPath" | "sectionOrdinal">;

/** A section of one doc: its (headingPath, ordinal) identity in a doc. */
export const sectionKeyOf = (row: DocSectionIdentity): string =>
  `${row.docRelPath}\u0000${JSON.stringify(row.headingPath)}\u0000${row.sectionOrdinal}`;

/** The slice of the tree view the edit check reads. */
export interface TreeDocFiles {
  deletedPaths: ReadonlySet<string>;
  readFile: (relPath: string) => Promise<string | undefined>;
}

type TreeEditGraphDb = Pick<CollectionGraphHandle["graphDb"], "storedDocReferenceFiles" | "storedDocSectionStamps">;

interface TreeDocSection {
  headingPath: readonly string[];
  sectionOrdinal: number;
  sectionTextHash: string;
  text: string;
}

/** How the tree holds one doc against the index. */
type TreeDocState =
  | { kind: "asIndexed" }
  | { kind: "deleted" }
  | { kind: "edited"; sections: readonly TreeDocSection[]; indexedTextHashes: ReadonlyMap<string, string> };

/** Rows kept, and how many the tree's edits took out. */
export interface TreeEditedDocRows<Row> {
  rows: Row[];
  pendingEdited: number;
}

/** Where a section's broken mentions stand: its text, or for a declared binding the declaration. */
function mentionTextOf(section: DocSection | undefined): string {
  const binding = section?.codeBinding;
  return binding === undefined ? (section?.text ?? "") : [...binding.targets, ...binding.invalid].join("\n");
}

export class TreeEditedDocSections {
  private storedDocHashes: Promise<ReadonlyMap<string, string>> | undefined;
  private readonly docStates = new Map<string, Promise<TreeDocState>>();

  private constructor(
    private readonly tree: TreeDocFiles,
    private readonly splitter: DocSectionSplitter,
    private readonly graphDb: TreeEditGraphDb,
  ) {}

  /** The edit check over a tree; undefined without a splitter. */
  static over(
    tree: TreeDocFiles,
    splitter: DocSectionSplitter | undefined,
    graphDb: TreeEditGraphDb,
  ): TreeEditedDocSections | undefined {
    return splitter === undefined ? undefined : new TreeEditedDocSections(tree, splitter, graphDb);
  }

  /** Dirty rows whose section the tree left as indexed. */
  async keepDirty<Row extends DocSectionIdentity>(dirty: readonly Row[]): Promise<TreeEditedDocRows<Row>> {
    const rows: Row[] = [];
    for (const row of dirty) if (!this.editedSection(row, await this.stateOf(row.docRelPath))) rows.push(row);
    return { rows, pendingEdited: dirty.length - rows.length };
  }

  /** Broken groups without the mentions the tree's edits removed; a group left empty is dropped. */
  async keepBroken(groups: readonly DocBrokenReferenceGroup[]): Promise<TreeEditedDocRows<DocBrokenReferenceGroup>> {
    let pendingEdited = 0;
    const rows: DocBrokenReferenceGroup[] = [];
    for (const group of groups) {
      const state = await this.stateOf(group.docRelPath);
      const references = group.references.filter((reference) => !this.editedMention(reference, state));
      pendingEdited += group.references.length - references.length;
      if (references.length > 0) {
        rows.push(references.length === group.references.length ? group : { ...group, references });
      }
    }
    return { rows, pendingEdited };
  }

  private editedSection(row: DocSectionIdentity, state: TreeDocState): boolean {
    if (state.kind !== "edited") return state.kind === "deleted";
    const indexed = state.indexedTextHashes.get(sectionKeyOf(row));
    if (indexed === undefined) return false;
    const heading = JSON.stringify(row.headingPath);
    const inTree = state.sections.find(
      (s) => s.sectionOrdinal === row.sectionOrdinal && JSON.stringify(s.headingPath) === heading,
    );
    return inTree?.sectionTextHash !== indexed;
  }

  private editedMention(reference: DocBrokenReferenceGroup["references"][number], state: TreeDocState): boolean {
    if (state.kind !== "edited") return state.kind === "deleted";
    const heading = JSON.stringify(reference.headingPath);
    return !state.sections.some((s) => JSON.stringify(s.headingPath) === heading && s.text.includes(reference.mention));
  }

  private async stateOf(docRelPath: string): Promise<TreeDocState> {
    let state = this.docStates.get(docRelPath);
    if (state === undefined) {
      state = this.readState(docRelPath);
      this.docStates.set(docRelPath, state);
    }
    return state;
  }

  private async readState(docRelPath: string): Promise<TreeDocState> {
    if (this.tree.deletedPaths.has(docRelPath)) return { kind: "deleted" };
    const text = await this.tree.readFile(docRelPath);
    this.storedDocHashes ??= this.graphDb
      .storedDocReferenceFiles()
      .then((files) => new Map(files.map((file) => [file.relPath, file.contentHash])));
    // The hash a doc's sections were extracted from: equal → nothing to re-split.
    if (text === undefined || fileContentHash(text) === (await this.storedDocHashes).get(docRelPath)) {
      return { kind: "asIndexed" };
    }
    const split = await this.splitter.split(docRelPath, text);
    // The identity and text hash the index stamps a section with.
    const targets = docSectionTargets(
      split.map((section) => ({ section, edges: [] })),
      () => false,
    );
    const sections = targets.map((target, at) => ({ ...target, text: mentionTextOf(split[at]) }));
    const stamps = await this.graphDb.storedDocSectionStamps([docRelPath]);
    const indexedTextHashes = new Map(stamps.map((stamp) => [sectionKeyOf(stamp), stamp.sectionTextHash]));
    return { kind: "edited", sections, indexedTextHashes };
  }
}
