import type {
  CodegraphDocReferenceStore,
  DirtyDocSectionRow,
  DocBrokenReferenceGroup,
  DocBrokenReferenceRow,
  DocDriftPageFilter,
  DocReferenceEdgeRow,
  DocReferenceFileRow,
  DocReferenceFileWrite,
  DocReferenceMeta,
  DocReferencePage,
  DocReferenceSummary,
  DocResolutionKeyRow,
  DocSectionAcknowledgement,
  DocSectionLocator,
  DocSectionTargetStamp,
  DocTargetHashRow,
  DocTargetSnapshot,
  UncitedDocTargetDeletion,
  UnlinkedDocRow,
} from "../../../../contracts/types/codegraph.js";
import type { DaemonOpCaller } from "../op-channel.js";

/** `CodegraphDocReferenceStore` over the daemon socket (bd tea-rags-mcp-kv08a). */
export class DaemonDocReferenceStoreProxy implements CodegraphDocReferenceStore {
  constructor(private readonly ops: DaemonOpCaller) {}

  async replaceDocReferenceFiles(writes: readonly DocReferenceFileWrite[]): Promise<void> {
    await this.ops.call("replaceDocReferenceFiles", { writes: [...writes] });
  }

  async deleteDocReferenceFiles(relPaths: readonly string[]): Promise<void> {
    await this.ops.call("deleteDocReferenceFiles", { relPaths: [...relPaths] });
  }

  async storedDocReferenceFiles(): Promise<DocReferenceFileRow[]> {
    return (await this.ops.call("storedDocReferenceFiles", {})) as DocReferenceFileRow[];
  }

  async storedDocResolutionKeys(kind?: string): Promise<DocResolutionKeyRow[]> {
    return (await this.ops.call(
      "storedDocResolutionKeys",
      kind === undefined ? {} : { kind },
    )) as DocResolutionKeyRow[];
  }

  async readDocReferenceMeta(): Promise<DocReferenceMeta | undefined> {
    // An absent meta row crosses the wire as null; the contract says undefined.
    return ((await this.ops.call("readDocReferenceMeta", {})) as DocReferenceMeta | null) ?? undefined;
  }

  async writeDocReferenceMeta(meta: DocReferenceMeta): Promise<void> {
    await this.ops.call("writeDocReferenceMeta", { meta });
  }

  async docReferencesToSymbols(
    symbolIds: readonly string[],
    limit: number,
  ): Promise<DocReferencePage<DocReferenceEdgeRow>> {
    return (await this.ops.call("docReferencesToSymbols", {
      symbolIds: [...symbolIds],
      limit,
    })) as DocReferencePage<DocReferenceEdgeRow>;
  }

  async docReferencesToFiles(
    relPaths: readonly string[],
    limit: number,
  ): Promise<DocReferencePage<DocReferenceEdgeRow>> {
    return (await this.ops.call("docReferencesToFiles", {
      relPaths: [...relPaths],
      limit,
    })) as DocReferencePage<DocReferenceEdgeRow>;
  }

  async docReferencesMentioning(mentions: readonly string[]): Promise<DocReferenceEdgeRow[]> {
    return (await this.ops.call("docReferencesMentioning", { mentions: [...mentions] })) as DocReferenceEdgeRow[];
  }

  async docBrokenReferences(filter: {
    docRelPaths?: readonly string[];
    limit: number;
  }): Promise<DocReferencePage<DocBrokenReferenceRow>> {
    return (await this.ops.call("docBrokenReferences", {
      ...(filter.docRelPaths ? { docRelPaths: [...filter.docRelPaths] } : {}),
      limit: filter.limit,
    })) as DocReferencePage<DocBrokenReferenceRow>;
  }

  async docReferenceEdgesOf(filter: {
    docRelPaths: readonly string[];
    limit: number;
  }): Promise<DocReferencePage<DocReferenceEdgeRow>> {
    return (await this.ops.call("docReferenceEdgesOf", {
      docRelPaths: [...filter.docRelPaths],
      limit: filter.limit,
    })) as DocReferencePage<DocReferenceEdgeRow>;
  }

  async docReferenceSummary(): Promise<DocReferenceSummary> {
    return (await this.ops.call("docReferenceSummary", {})) as DocReferenceSummary;
  }

  async storedDocSectionStamps(docRelPaths?: readonly string[]): Promise<DocSectionTargetStamp[]> {
    return (await this.ops.call(
      "storedDocSectionStamps",
      docRelPaths ? { docRelPaths: [...docRelPaths] } : {},
    )) as DocSectionTargetStamp[];
  }

  async replaceDocTargetHashes(rows: readonly DocTargetHashRow[], removedKeys: readonly string[]): Promise<void> {
    await this.ops.call("replaceDocTargetHashes", { rows: [...rows], removedKeys: [...removedKeys] });
  }

  async listDocTargetHashes(keys?: readonly string[]): Promise<DocTargetHashRow[]> {
    return (await this.ops.call("listDocTargetHashes", keys ? { keys: [...keys] } : {})) as DocTargetHashRow[];
  }

  async acknowledgeDocSections(
    sections: readonly DocSectionLocator[],
    targetHashOverrides?: readonly DocTargetHashRow[],
  ): Promise<DocSectionAcknowledgement> {
    return (await this.ops.call("acknowledgeDocSections", {
      sections: [...sections],
      ...(targetHashOverrides && targetHashOverrides.length > 0
        ? { targetHashOverrides: [...targetHashOverrides] }
        : {}),
    })) as DocSectionAcknowledgement;
  }

  // A new op, not a new param on `acknowledgeDocSections` (bd tea-rags-mcp-31pvm):
  // the handshake matches op names only, so an older daemon lacking it is refused
  // instead of silently dropping the snapshots.
  async acknowledgeDocSectionsWithSnapshots(
    sections: readonly DocSectionLocator[],
    targetHashOverrides: readonly DocTargetHashRow[],
    snapshots: readonly DocTargetSnapshot[],
  ): Promise<DocSectionAcknowledgement> {
    return (await this.ops.call("acknowledgeDocSectionsWithSnapshots", {
      sections: [...sections],
      targetHashOverrides: [...targetHashOverrides],
      snapshots: snapshots.map((s) => ({ hash: s.hash, lines: [...s.lines] })),
    })) as DocSectionAcknowledgement;
  }

  async writeDocTargetSnapshots(snapshots: readonly DocTargetSnapshot[]): Promise<void> {
    await this.ops.call("writeDocTargetSnapshots", {
      snapshots: snapshots.map((s) => ({ hash: s.hash, lines: [...s.lines] })),
    });
  }

  async readDocTargetSnapshots(hashes: readonly string[]): Promise<DocTargetSnapshot[]> {
    return (await this.ops.call("readDocTargetSnapshots", { hashes: [...hashes] })) as DocTargetSnapshot[];
  }

  async listDocTargetSnapshotHashes(): Promise<string[]> {
    return (await this.ops.call("listDocTargetSnapshotHashes", {})) as string[];
  }

  async deleteUncitedDocTargets(): Promise<UncitedDocTargetDeletion> {
    return (await this.ops.call("deleteUncitedDocTargets", {})) as UncitedDocTargetDeletion;
  }

  async listDirtyDocSections(filter: DocDriftPageFilter): Promise<DocReferencePage<DirtyDocSectionRow>> {
    return (await this.ops.call("listDirtyDocSections", { filter })) as DocReferencePage<DirtyDocSectionRow>;
  }

  async listStoredBrokenDocReferences(filter: DocDriftPageFilter): Promise<DocReferencePage<DocBrokenReferenceGroup>> {
    return (await this.ops.call("listStoredBrokenDocReferences", {
      filter,
    })) as DocReferencePage<DocBrokenReferenceGroup>;
  }

  async listUnlinkedDocs(filter: DocDriftPageFilter): Promise<DocReferencePage<UnlinkedDocRow>> {
    return (await this.ops.call("listUnlinkedDocs", { filter })) as DocReferencePage<UnlinkedDocRow>;
  }
}
