import type {
  CodegraphEnvVariableStore,
  EnvSampleNameRow,
  EnvVariableReadCoverage,
  EnvVariableReadReplaceEntry,
  StoredEnvVariableRead,
} from "../../../../contracts/types/codegraph.js";
import type { DaemonOpCaller } from "../op-channel.js";

/**
 * `CodegraphEnvVariableStore` over the daemon socket (env variable reads and
 * sample names, bd tea-rags-mcp-rgogz). Readonly arrays are copied into plain
 * arrays — the op params are the wire shape.
 */
export class DaemonEnvVariableStoreProxy implements CodegraphEnvVariableStore {
  constructor(private readonly ops: DaemonOpCaller) {}

  async replaceEnvVariableReadsBulk(entries: readonly EnvVariableReadReplaceEntry[]): Promise<void> {
    await this.ops.call("replaceEnvVariableReadsBulk", { entries: [...entries] });
  }

  async listEnvVariableReads(): Promise<StoredEnvVariableRead[]> {
    return (await this.ops.call("listEnvVariableReads", {})) as StoredEnvVariableRead[];
  }

  async getEnvVariableReadCoverage(): Promise<EnvVariableReadCoverage> {
    return (await this.ops.call("getEnvVariableReadCoverage", {})) as EnvVariableReadCoverage;
  }

  async replaceEnvSampleNames(rows: readonly EnvSampleNameRow[]): Promise<void> {
    await this.ops.call("replaceEnvSampleNames", { rows: [...rows] });
  }

  async listEnvSampleNames(): Promise<EnvSampleNameRow[]> {
    return (await this.ops.call("listEnvSampleNames", {})) as EnvSampleNameRow[];
  }
}
