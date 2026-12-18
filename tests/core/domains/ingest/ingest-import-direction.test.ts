/**
 * Import-direction pins for the ingest domain (bd tea-rags-mcp-g7w8f, item 1,
 * plus the error-component pins of bd tea-rags-mcp-81bfm decision (c)).
 *
 * The ingest root is the stable sink of the domain: pipeline, sync, operations
 * and infra import the error vocabulary, so the root may not import back into
 * any of them. Each assertion below pins one edge group that used to close the
 * ingest knot. `import type` counts: the architecture detector judges type
 * edges too.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";

import { describe, expect, it } from "vitest";

const ROOT = join(import.meta.dirname, "../../../../");
const INGEST_DIR = join(ROOT, "src/core/domains/ingest");
const PIPELINE_DIR = join(INGEST_DIR, "pipeline");
const PIPELINE_INFRA_DIR = join(PIPELINE_DIR, "infra");
const ENRICHMENT_DIR = join(PIPELINE_DIR, "enrichment");
const SYNC_DIR = join(INGEST_DIR, "sync");
const OPERATIONS_DIR = join(INGEST_DIR, "operations");
const INFRA_DIR = join(INGEST_DIR, "infra");
const ERRORS_DIR = join(INGEST_DIR, "errors");
const ERRORS_BARREL = join(ERRORS_DIR, "index.ts");

function tsFilesUnder(dir: string, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const abs = join(dir, entry);
    if (statSync(abs).isDirectory()) tsFilesUnder(abs, acc);
    else if (entry.endsWith(".ts")) acc.push(abs);
  }
  return acc;
}

/** Resolved absolute targets of every relative module specifier in a file (static, re-export, dynamic, type). */
function relativeTargets(file: string): string[] {
  const text = readFileSync(file, "utf-8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");
  const targets: string[] = [];
  const pattern = /(?:from\s*|import\s*\(\s*|import\s+)"(\.{1,2}\/[^"]+)"/g;
  for (const match of text.matchAll(pattern)) {
    targets.push(resolve(dirname(file), match[1]).replace(/\.js$/, ".ts"));
  }
  return targets;
}

const rel = (abs: string): string => relative(ROOT, abs);
const isUnder = (abs: string, dir: string): boolean => abs.startsWith(dir + sep);

/** Root-level ingest files other than the `index.ts` facade (facade aggregation is not judged). */
function rootFilesExceptFacade(): string[] {
  return readdirSync(INGEST_DIR)
    .filter((entry) => entry.endsWith(".ts") && entry !== "index.ts")
    .map((entry) => join(INGEST_DIR, entry));
}

describe("ingest root never imports into its children", () => {
  it("ingest/errors/ingest-errors.ts imports no file under an ingest child directory (DeletionOutcome is a contract)", () => {
    const errorsFile = join(ERRORS_DIR, "ingest-errors.ts");
    const offenders = relativeTargets(errorsFile)
      .filter((target) => isUnder(target, INGEST_DIR) && dirname(target) !== INGEST_DIR)
      .map((target) => `${rel(errorsFile)} -> ${rel(target)}`);
    expect(offenders).toEqual([]);
  });

  it("no root ingest file except index.ts imports a file under pipeline/, sync/, operations/ or infra/ (IngestDependencies lives in pipeline)", () => {
    const offenders: string[] = [];
    for (const file of rootFilesExceptFacade()) {
      for (const target of relativeTargets(file)) {
        if (isUnder(target, INGEST_DIR) && dirname(target) !== INGEST_DIR) {
          offenders.push(`${rel(file)} -> ${rel(target)}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });
});

describe("pipeline/infra owns the batching and work-item vocabulary", () => {
  it("nothing under pipeline/infra/ imports a file directly in pipeline/ or the ingest root other than errors.ts", () => {
    const allowed = join(INGEST_DIR, "errors.ts");
    const offenders: string[] = [];
    for (const file of tsFilesUnder(PIPELINE_INFRA_DIR)) {
      for (const target of relativeTargets(file)) {
        const dir = dirname(target);
        if ((dir === PIPELINE_DIR || dir === INGEST_DIR) && target !== allowed) {
          offenders.push(`${rel(file)} -> ${rel(target)}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it("nothing under pipeline/enrichment/ imports pipeline/types.ts (ChunkItem comes from pipeline/infra)", () => {
    const pipelineTypes = join(PIPELINE_DIR, "types.ts");
    const offenders: string[] = [];
    for (const file of tsFilesUnder(ENRICHMENT_DIR)) {
      for (const target of relativeTargets(file)) {
        if (target === pipelineTypes) offenders.push(`${rel(file)} -> ${rel(target)}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});

describe("the enrichment executor owns its wire format", () => {
  it("nothing under enrichment/executor/ imports a file elsewhere under enrichment/ (the worker protocol lives in executor/)", () => {
    const executorDir = join(ENRICHMENT_DIR, "executor");
    const offenders: string[] = [];
    for (const file of tsFilesUnder(executorDir)) {
      for (const target of relativeTargets(file)) {
        if (isUnder(target, ENRICHMENT_DIR) && !isUnder(target, executorDir)) {
          offenders.push(`${rel(file)} -> ${rel(target)}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });
});

describe("ingest/errors is a leaf component of the domain (81bfm decision c)", () => {
  it("has ingest/errors populated", () => {
    expect(tsFilesUnder(ERRORS_DIR).length).toBeGreaterThan(0);
  });

  it("no file under ingest/errors/ imports a file directly in the ingest root", () => {
    const offenders: string[] = [];
    for (const file of tsFilesUnder(ERRORS_DIR)) {
      for (const target of relativeTargets(file)) {
        if (dirname(target) === INGEST_DIR) offenders.push(`${rel(file)} -> ${rel(target)}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("ingest children import the error vocabulary only through ingest/errors/index.js", () => {
    const offenders: string[] = [];
    for (const dir of [PIPELINE_DIR, SYNC_DIR, OPERATIONS_DIR, INFRA_DIR]) {
      for (const file of tsFilesUnder(dir)) {
        for (const target of relativeTargets(file)) {
          const hitsRootOrErrorsFile = dirname(target) === INGEST_DIR || isUnder(target, ERRORS_DIR);
          if (hitsRootOrErrorsFile && target !== ERRORS_BARREL) {
            offenders.push(`${rel(file)} -> ${rel(target)}`);
          }
        }
      }
    }
    expect(offenders).toEqual([]);
  });
});

describe("pipeline/infra/debug-log is a self-contained submodule (6oah1 PI1)", () => {
  const DEBUG_LOG_DIR = join(PIPELINE_INFRA_DIR, "debug-log");
  const DEBUG_LOG_FILES = [
    "debug-logger.ts",
    "pipeline-log-sink.ts",
    "debug-log-format.ts",
    "debug-log-dependencies.ts",
    "slow-file-tracker.ts",
    "pipeline-stage-profiler.ts",
    "pipeline-phase-log.ts",
  ];

  it("the debug-log cluster lives under pipeline/infra/debug-log/ behind an index.ts facade", () => {
    expect(existsSync(DEBUG_LOG_DIR)).toBe(true);
    const files = existsSync(DEBUG_LOG_DIR)
      ? readdirSync(DEBUG_LOG_DIR)
          .filter((entry) => entry.endsWith(".ts"))
          .sort()
      : [];
    expect(files).toEqual([...DEBUG_LOG_FILES, "index.ts"].sort());
  });

  it("nothing outside pipeline/infra/debug-log/ imports a deep debug-log file (consumers go through debug-log/index.js)", () => {
    // Deep files count at their post-move home AND flat in pipeline/infra/, so
    // the pin is RED until the cluster actually moves and stays moved.
    const deepFiles = new Set<string>(DEBUG_LOG_FILES.map((name) => join(DEBUG_LOG_DIR, name)));
    for (const name of DEBUG_LOG_FILES) deepFiles.add(join(PIPELINE_INFRA_DIR, name));

    const offenders: string[] = [];
    for (const file of tsFilesUnder(join(ROOT, "src"))) {
      if (isUnder(file, DEBUG_LOG_DIR)) continue;
      for (const target of relativeTargets(file)) {
        if (deepFiles.has(target)) offenders.push(`${rel(file)} -> ${rel(target)}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});

describe("pipeline/infra/worker-dispatch is the worker thread/process dispatch runtime (6oah1 PI1)", () => {
  const WORKER_DISPATCH_DIR = join(PIPELINE_INFRA_DIR, "worker-dispatch");
  const WORKER_DISPATCH_FILES = [
    "pool-defaults.ts",
    "process-transport.ts",
    "thread-transport.ts",
    "worker-debug.ts",
    "worker-dispatch-pool.ts",
    "worker-runtime.ts",
    "worker-transport.ts",
  ];

  it("the dispatch runtime lives under pipeline/infra/worker-dispatch/ behind an index.ts facade", () => {
    expect(existsSync(WORKER_DISPATCH_DIR)).toBe(true);
    const files = existsSync(WORKER_DISPATCH_DIR)
      ? readdirSync(WORKER_DISPATCH_DIR)
          .filter((entry) => entry.endsWith(".ts"))
          .sort()
      : [];
    expect(files).toEqual([...WORKER_DISPATCH_FILES, "index.ts"].sort());
  });

  it("nothing outside pipeline/infra/worker-dispatch/ imports a deep dispatch file (consumers go through worker-dispatch/index.js)", () => {
    // Deep files count at their post-move home AND flat in pipeline/infra/, so
    // the pin is RED until the cluster actually moves and stays moved.
    const deepFiles = new Set<string>(WORKER_DISPATCH_FILES.map((name) => join(WORKER_DISPATCH_DIR, name)));
    for (const name of WORKER_DISPATCH_FILES) deepFiles.add(join(PIPELINE_INFRA_DIR, name));

    const offenders: string[] = [];
    for (const file of tsFilesUnder(join(ROOT, "src"))) {
      if (isUnder(file, WORKER_DISPATCH_DIR)) continue;
      for (const target of relativeTargets(file)) {
        if (deepFiles.has(target)) offenders.push(`${rel(file)} -> ${rel(target)}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("the batching side of pipeline/infra and the dispatch runtime do not import each other", () => {
    const offenders: string[] = [];
    for (const file of tsFilesUnder(PIPELINE_INFRA_DIR)) {
      const inDispatch = isUnder(file, WORKER_DISPATCH_DIR);
      for (const target of relativeTargets(file)) {
        if (!isUnder(target, PIPELINE_INFRA_DIR)) continue;
        if (inDispatch !== isUnder(target, WORKER_DISPATCH_DIR)) offenders.push(`${rel(file)} -> ${rel(target)}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});

describe("pipeline/chunker/language-config is the enrichment-facing language-table leaf (g7w8f-2 G4)", () => {
  const CHUNKER_DIR = join(PIPELINE_DIR, "chunker");
  const LANGUAGE_CONFIG_DIR = join(CHUNKER_DIR, "language-config");
  const LANGUAGE_CONFIG_BARREL = join(LANGUAGE_CONFIG_DIR, "index.ts");

  it("the language-config cluster lives under pipeline/chunker/language-config/ behind an index.ts barrel", () => {
    expect(existsSync(LANGUAGE_CONFIG_BARREL)).toBe(true);
    const files = existsSync(LANGUAGE_CONFIG_DIR)
      ? readdirSync(LANGUAGE_CONFIG_DIR)
          .filter((entry) => entry.endsWith(".ts"))
          .sort()
      : [];
    expect(files).toEqual(["config.ts", "index.ts", "language-detector.ts"]);
  });

  it("nothing under pipeline/enrichment/ imports a chunker file except through chunker/language-config/index.js", () => {
    const offenders: string[] = [];
    for (const file of tsFilesUnder(ENRICHMENT_DIR)) {
      for (const target of relativeTargets(file)) {
        if (isUnder(target, CHUNKER_DIR) && target !== LANGUAGE_CONFIG_BARREL) {
          offenders.push(`${rel(file)} -> ${rel(target)}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });
});

describe("ingest/infra exposes the indexing lock through ports (6oah1 I1)", () => {
  const PORTS_FILE = join(INFRA_DIR, "ports.ts");

  it("ingest/infra/ports.ts exists and declares the CollectionIndexingLock ports", () => {
    expect(existsSync(PORTS_FILE)).toBe(true);
    if (!existsSync(PORTS_FILE)) return;
    const text = readFileSync(PORTS_FILE, "utf-8");
    expect(text).toMatch(/interface CollectionIndexingLockPort\b/);
    expect(text).toMatch(/interface HeldCollectionIndexingLockPort\b/);
  });

  it("ports.ts imports nothing from sibling infra files (vocabulary comes from contracts)", () => {
    expect(existsSync(PORTS_FILE)).toBe(true);
    if (!existsSync(PORTS_FILE)) return;
    const offenders = relativeTargets(PORTS_FILE)
      .filter((target) => isUnder(target, INFRA_DIR))
      .map((target) => `${rel(PORTS_FILE)} -> ${rel(target)}`);
    expect(offenders).toEqual([]);
  });
});
