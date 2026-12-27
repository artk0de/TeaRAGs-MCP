/**
 * Indexes a JVM project written to disk through the codegraph provider (real
 * walkers, facades, resolvers, DuckDB) and reads its file graph back from the
 * store, so a case asserts the persisted edge and not a resolver's answer.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve as resolvePath } from "node:path";

import { DuckDbGraphClient } from "../../../../../src/core/adapters/duckdb/client.js";
import { readManifestFiles } from "../../../../../src/core/adapters/filesystem/dependency-manifests.js";
import { LanguageFactory } from "../../../../../src/core/domains/language/index.js";
import { collectSymbols } from "../../../../../src/core/domains/language/kernel/collect-symbols.js";
import { DefaultSymbolIdComposer } from "../../../../../src/core/domains/language/kernel/symbol-id.js";
import { runMigrations } from "../../../../../src/core/domains/maintenance/migration/database/runner.js";
import { CodegraphEnrichmentProvider } from "../../../../../src/core/domains/trajectory/codegraph/symbols/provider.js";
import { InMemoryGlobalSymbolTable } from "../../../../../src/core/domains/trajectory/codegraph/symbols/symbol-table.js";

const MIGRATIONS_DIR = resolvePath(
  import.meta.dirname,
  "../../../../../src/core/domains/maintenance/migration/database/migrations",
);

const languageFactory = await LanguageFactory.preloaded({ manifestFilesReader: readManifestFiles });

type JvmSources = Readonly<Record<string, string>>;

/**
 * The edges as `source -> target [import text]`, sorted. Each batch is a run of
 * its own over the files it names, against the rows the earlier ones stored.
 */
export async function jvmFileEdgesOf(sources: JvmSources, runs = [Object.keys(sources)]): Promise<string[]> {
  const root = mkdtempSync(join(tmpdir(), "tea-rags-jvm-file-edges-"));
  const client = new DuckDbGraphClient({ path: join(root, "g.duckdb") });
  try {
    for (const [relPath, text] of Object.entries(sources)) {
      mkdirSync(dirname(join(root, relPath)), { recursive: true });
      writeFileSync(join(root, relPath), text);
    }
    await client.init();
    await runMigrations(client, MIGRATIONS_DIR);
    for (const relPaths of runs) {
      const symbolTable = new InMemoryGlobalSymbolTable();
      symbolTable.hydrate(await client.listAllSymbols());
      const provider = new CodegraphEnrichmentProvider({
        graphDb: client,
        symbolTable,
        languageFactory,
        composer: new DefaultSymbolIdComposer(),
        collectSymbols,
      });
      await provider.streamFileBatch(root, relPaths);
      await provider.finalizeSignals(root);
    }
    const graph = await client.readFileDependencyGraph();
    return graph.edges
      .map((edge) => `${edge.sourceRelPath} -> ${edge.targetRelPath} [${edge.importText ?? ""}]`)
      .sort();
  } finally {
    await client.close();
    rmSync(root, { recursive: true, force: true });
  }
}
