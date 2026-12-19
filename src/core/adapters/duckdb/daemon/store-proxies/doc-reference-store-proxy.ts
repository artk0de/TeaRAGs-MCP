import type {
  CodegraphDocReferenceStore,
  DocBrokenReferenceRow,
  DocReferenceEdgeRow,
  DocReferenceFileRow,
  DocReferenceFileWrite,
  DocReferenceMeta,
  DocReferencePage,
  DocReferenceSummary,
  DocResolutionKeyRow,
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

  async storedDocResolutionKeys(): Promise<DocResolutionKeyRow[]> {
    return (await this.ops.call("storedDocResolutionKeys", {})) as DocResolutionKeyRow[];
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
}
