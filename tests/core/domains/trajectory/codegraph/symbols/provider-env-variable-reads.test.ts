/**
 * Write wiring of `cg_env_variable_reads` (bd tea-rags-mcp-rgogz): BOTH
 * node-write entry points — the incremental sink `write` and the cross-pass
 * `acceptExtraction` eager buffer — carry a file's env reads through the node
 * flush, and a re-walked file that reads none clears its rows.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { buildTestCodegraphDeps } from "../__helpers__/language-factory.js";
import { fixturePhysicalCollectionName } from "../../../../__helpers__/collection-identity.js";
import { DuckDbGraphClient } from "../../../../../../src/core/adapters/duckdb/client.js";
import type { EnvVariableReadFact, FileExtraction } from "../../../../../../src/core/contracts/types/codegraph.js";
import { collectSymbols } from "../../../../../../src/core/domains/language/kernel/collect-symbols.js";
import { DefaultSymbolIdComposer } from "../../../../../../src/core/domains/language/kernel/symbol-id.js";
import { DATABASE_MIGRATIONS } from "../../../../../../src/core/domains/maintenance/migration/database/migrations/index.js";
import { runMigrations } from "../../../../../../src/core/domains/maintenance/migration/database/runner.js";
import { CodegraphEnrichmentProvider } from "../../../../../../src/core/domains/trajectory/codegraph/symbols/provider.js";
import { InMemoryGlobalSymbolTable } from "../../../../../../src/core/domains/trajectory/codegraph/symbols/symbol-table.js";

const portRead: EnvVariableReadFact = {
  name: "APP_PORT",
  isAlias: false,
  line: 2,
  symbolId: "port",
  expression: "process.env.APP_PORT ?? 80",
};

function extractionOf(envVariableReads?: readonly EnvVariableReadFact[]): FileExtraction {
  return {
    relPath: "src/port.ts",
    language: "typescript",
    imports: [],
    fileScope: [],
    chunks: [{ symbolId: "port", scope: [], calls: [], startLine: 1, endLine: 3 }],
    ...(envVariableReads === undefined ? {} : { envVariableReads }),
  };
}

describe("env variable read wiring", () => {
  let dir: string;
  let client: DuckDbGraphClient;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "cg-env-reads-"));
    client = new DuckDbGraphClient({ path: join(dir, "g.duckdb") });
    await client.init();
    await runMigrations(client, DATABASE_MIGRATIONS);
  });

  afterEach(async () => {
    await client.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const makeProvider = (): CodegraphEnrichmentProvider =>
    new CodegraphEnrichmentProvider({
      graphDb: client,
      symbolTable: new InMemoryGlobalSymbolTable(),
      ...buildTestCodegraphDeps(),
      composer: new DefaultSymbolIdComposer(),
      collectSymbols,
    });

  it("the incremental sink writes a file's reads and clears them when a re-walk finds none", async () => {
    const provider = makeProvider();
    const walk = async (extraction: FileExtraction): Promise<void> => {
      const sink = provider.asExtractionSink();
      await sink.write(extraction);
      await sink.finish();
    };

    await walk(extractionOf([portRead]));
    expect(await client.listEnvVariableReads()).toEqual([{ relPath: "src/port.ts", ...portRead }]);

    await walk(extractionOf());
    expect(await client.listEnvVariableReads()).toEqual([]);
    expect(await client.getEnvVariableReadCoverage()).toEqual({ trackedFiles: 1, coveredFiles: 1 });
  });

  it("the cross-pass accept writes them too, and covers the tracked file", async () => {
    const provider = makeProvider();
    const collectionName = fixturePhysicalCollectionName("code_env_reads_v1");
    const extraction = extractionOf([portRead]);

    provider.beginExtractionRun(collectionName);
    provider.acceptExtraction(extraction, { collectionName });
    await provider.streamFileBatch(dir, [extraction.relPath], { crossPass: true, collectionName });
    await provider.finalizeSignals(dir, { crossPass: true, paths: [extraction.relPath], collectionName });

    expect(await client.listEnvVariableReads()).toEqual([{ relPath: "src/port.ts", ...portRead }]);
    expect(await client.getEnvVariableReadCoverage()).toEqual({ trackedFiles: 1, coveredFiles: 1 });
  });
});
