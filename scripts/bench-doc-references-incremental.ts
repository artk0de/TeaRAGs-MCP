/**
 * Micro-benchmark for bd tea-rags-mcp-2ni6t: the doc-reference hook's full
 * rebuild against a one-symbol incremental, on a synthetic corpus — 800
 * markdown docs, 400 code files, 4000 symbols — through the production
 * markdown splitter and a real (scratch) DuckDB file. Touches no registered
 * project and no `~/.tea-rags` state.
 *
 * Usage:
 *   npx tsx scripts/bench-doc-references-incremental.ts [--docs 800] [--reps 3]
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { DuckDbGraphClient } from "../src/core/adapters/duckdb/client.js";
import { MarkdownDocSectionSplitter } from "../src/core/api/internal/ops/markdown-doc-section-splitter.js";
import type { CodegraphCollectionCompletionContext } from "../src/core/contracts/types/codegraph-collection-completion.js";
import type { SymbolDefinition } from "../src/core/contracts/types/codegraph.js";
import { DATABASE_MIGRATIONS } from "../src/core/domains/maintenance/migration/database/migrations/index.js";
import { runMigrations } from "../src/core/domains/maintenance/migration/database/runner.js";
import { DocReferenceBuilder } from "../src/core/domains/trajectory/codegraph/doc-references/index.js";

const arg = (name: string, fallback: number): number => {
  const at = process.argv.indexOf(`--${name}`);
  return at >= 0 ? Number(process.argv[at + 1]) : fallback;
};
const DOCS = arg("docs", 800);
const REPS = arg("reps", 3);
const CODE_FILES = Math.round(DOCS / 2);
const SYMBOLS_PER_FILE = 10;

const codePath = (i: number): string => `src/mod${i % 20}/file${i}.ts`;
const className = (i: number): string => `Service${i}`;

/** Method `m` spans lines `m*10..m*10+5`; the class spans the whole file (bd tea-rags-mcp-ltqx3 body hashes). */
const CLASS_END_LINE = SYMBOLS_PER_FILE * 10 + 6;
function codeText(f: number, editedVersion = 0): string {
  const lines = Array.from({ length: CLASS_END_LINE }, (_, i) => `  // filler ${i + 1}`);
  lines[0] = `export class ${className(f)} {`;
  for (let m = 1; m < SYMBOLS_PER_FILE; m++) {
    lines[m * 10 - 1] = `  method${m}() {`;
    lines[m * 10] = `    return ${m === 1 ? editedVersion : 0};`;
    lines[m * 10 + 4] = "  }";
  }
  lines[CLASS_END_LINE - 1] = "}";
  return lines.join("\n");
}

function corpus(): {
  symbols: SymbolDefinition[];
  hashes: Map<string, string>;
  docs: Map<string, string>;
  code: Map<string, string>;
} {
  const symbols: SymbolDefinition[] = [];
  const hashes = new Map<string, string>();
  const code = new Map<string, string>();
  for (let f = 0; f < CODE_FILES; f++) {
    const relPath = codePath(f);
    hashes.set(relPath, `code${f}`);
    code.set(relPath, codeText(f));
    symbols.push({
      symbolId: className(f),
      fqName: className(f),
      shortName: className(f),
      relPath,
      scope: [],
      startLine: 1,
      endLine: CLASS_END_LINE,
    });
    for (let m = 1; m < SYMBOLS_PER_FILE; m++) {
      const symbolId = `${className(f)}#method${m}`;
      symbols.push({
        symbolId,
        fqName: symbolId,
        shortName: `method${m}`,
        relPath,
        scope: [],
        startLine: m * 10,
        endLine: m * 10 + 5,
      });
    }
  }
  const docs = new Map<string, string>();
  for (let d = 0; d < DOCS; d++) {
    const relPath = `docs/area${d % 25}/page${d}.md`;
    const a = d % CODE_FILES;
    const b = (d * 7 + 3) % CODE_FILES;
    const sections: string[] = [`# Page ${d}`, "", "Intro prose about the module and how it fits together.", ""];
    for (let s = 0; s < 6; s++) {
      sections.push(
        `## Section ${s}`,
        "",
        `Calls \`${className(a)}#method${s + 1}\` and \`${className(b)}\`; the bare \`method${s + 2}\` too.`,
        `See [code](../../${codePath(a)}) and [abbr](mod${b % 20}/file${b}.ts) and [gone](../../src/missing${d}.ts).`,
        `Mentions \`Unique${d}\` and the \`helper${d}\` it calls.`,
        "",
      );
    }
    docs.set(relPath, sections.join("\n"));
    hashes.set(relPath, `doc${d}`);
  }
  return { symbols, hashes, docs, code };
}

async function main(): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "bench-doc-references-"));
  try {
    const { symbols, hashes, docs, code } = corpus();
    const db = new DuckDbGraphClient({ path: join(dir, "g.duckdb") });
    await db.init();
    await runMigrations(db, DATABASE_MIGRATIONS);
    let current = symbols;
    const graphDb = new Proxy(db, {
      get(target, property, receiver) {
        if (property === "listAllSymbols") return async () => current;
        const value: unknown = Reflect.get(target, property, receiver);
        return typeof value === "function" ? (value as (...a: unknown[]) => unknown).bind(target) : value;
      },
    }) as unknown as CodegraphCollectionCompletionContext["graphDb"];
    const builder = new DocReferenceBuilder({
      splitter: new MarkdownDocSectionSplitter({ maxChunkSize: 2500 }),
      readProjectFile: (_root, relPath) => docs.get(relPath) ?? code.get(relPath),
    });
    const run = async (label: string): Promise<void> => {
      const t0 = performance.now();
      const outcome = await builder.onCollectionComplete({
        projectRoot: "/bench",
        graphDb,
        fileContentHashes: hashes,
        runCoversCorpus: true,
      });
      const ms = performance.now() - t0;
      const rebuilt = outcome.status === "built" ? outcome.docsRebuilt : 0;
      const full = outcome.status === "built" ? outcome.fullRebuild : false;
      console.log(
        `${label.padEnd(44)} ${ms.toFixed(0).padStart(6)} ms  status=${outcome.status} full=${full} rebuilt=${rebuilt}`,
      );
    };

    console.log(`corpus: ${DOCS} docs, ${CODE_FILES} code files, ${symbols.length} symbols`);
    for (let rep = 0; rep < REPS; rep++) {
      // Revision guard forces the full path: drop the meta row.
      await db.queryAll("DELETE FROM cg_doc_meta");
      await run(`full rebuild (rep ${rep})`);
      const extra: SymbolDefinition = {
        symbolId: `Unique${rep * 13}`,
        fqName: `Unique${rep * 13}`,
        shortName: `Unique${rep * 13}`,
        relPath: codePath(rep),
        scope: [],
        startLine: 99,
      };
      current = [...symbols, extra];
      await run(`+1 symbol one doc mentions (rep ${rep})`);
      current = [
        ...current,
        { ...extra, symbolId: `Unrelated${rep}`, fqName: `Unrelated${rep}`, shortName: `Unrelated${rep}` },
      ];
      await run(`+1 symbol no doc mentions (rep ${rep})`);
      await run(`nothing moved (rep ${rep})`);
      current = symbols;
      await run(`symbols restored (rep ${rep})`);
      // bd tea-rags-mcp-ltqx3: one cited method's body edited — target hashes move, no doc re-extracts.
      const edited = codePath(rep);
      code.set(edited, codeText(rep, rep + 1));
      hashes.set(edited, `code${rep}-edit${rep}`);
      await run(`body edit of one cited method (rep ${rep})`);
      const dirty = await db.listDirtyDocSections({ excludeGlobs: [], limit: 1, offset: 0 });
      console.log(`  dirty sections after the edit: ${dirty.total}`);
      await run(`nothing moved after the edit (rep ${rep})`);
    }
    await db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

await main();
