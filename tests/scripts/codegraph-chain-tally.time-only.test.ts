import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  describeRustcDriverWarm,
  describeRustSignatures,
  formatKindStatsBlock,
  formatTimingBlock,
  parseArgs,
  run,
  scoredExtensionsFor,
  type ChainTallyTiming,
  type TallySite,
} from "../../scripts/codegraph-chain-tally.js";
import {
  buildCorpusExclusionFilter,
  buildSymbolDefs,
  collectSourceFiles,
  extractFile,
} from "../../scripts/ts-codegraph-typechecker-oracle.js";
import { collectDependencyManifestSources } from "../../src/core/adapters/filesystem/dependency-manifests.js";
import type { FileExtraction } from "../../src/core/contracts/types/codegraph.js";
import { DefaultSymbolIdComposer, LanguageFactory } from "../../src/core/domains/language/index.js";
import { collectSchemaColumnSources } from "../../src/core/domains/trajectory/codegraph/exclusion/index.js";
import { absorbPass1FileState } from "../../src/core/domains/trajectory/codegraph/symbols/extraction-sink.js";
import { CODEGRAPH_LANGUAGES } from "../../src/core/domains/trajectory/codegraph/symbols/provider.js";
import type { ReceiverKind } from "../../src/core/domains/trajectory/codegraph/symbols/receiver-kind.js";
import { CallEdgeResolutionRunner } from "../../src/core/domains/trajectory/codegraph/symbols/resolution-runner.js";
import {
  CodegraphRunState,
  emptyReceiverKindTally,
  languageKindTally,
  type ReceiverKindTally,
} from "../../src/core/domains/trajectory/codegraph/symbols/run-state.js";
import { InMemoryGlobalSymbolTable } from "../../src/core/domains/trajectory/codegraph/symbols/symbol-table.js";

/**
 * The scored set is inverted out of the engine's own extension→language map
 * rather than hand-listed per leg. `.tsx` is the reason: a hand-list that
 * forgets it scores half a TypeScript corpus and still reports a wall as if it
 * had walked all of it (bd E6.0a).
 */
describe("scoredExtensionsFor", () => {
  it("gives TypeScript both grammars and the ESM/CJS module extensions (bd 1y13c)", () => {
    expect([...scoredExtensionsFor("typescript")].sort()).toEqual([".cts", ".mts", ".ts", ".tsx"]);
  });

  it("gives Ruby its .rb/.rake extensions and Python its single extension", () => {
    expect(scoredExtensionsFor("ruby")).toEqual([".rb", ".rake"]);
    expect(scoredExtensionsFor("python")).toEqual([".py"]);
  });

  it("agrees with the hand-written CHAINS entries it replaces", () => {
    expect(scoredExtensionsFor("python")).toEqual([".py"]);
    expect(scoredExtensionsFor("java")).toEqual([".java"]);
  });

  it("keeps the JavaScript grammars out of the TypeScript leg, as the registry does", () => {
    expect([...scoredExtensionsFor("javascript")].sort()).toContain(".jsx");
    expect(scoredExtensionsFor("typescript")).not.toContain(".js");
  });

  it("throws rather than scoring nothing for an unwalked language", () => {
    expect(() => scoredExtensionsFor("cobol")).toThrow(/cobol/);
  });
});

describe("parseArgs --rustc-driver (bd s3i8m T8)", () => {
  it("is off by default, with no budget overrides", () => {
    const opts = parseArgs([]);
    expect(opts.rustcDriver).toBe(false);
    expect(opts.rustcDriverTimeoutSec).toBeUndefined();
    expect(opts.rustcDriverMaxRssMb).toBeUndefined();
  });

  it("turns on when named and reads the budget overrides", () => {
    const opts = parseArgs([
      "--lang",
      "rust",
      "--rustc-driver",
      "--rustc-driver-timeout-sec",
      "600",
      "--rustc-driver-max-rss-mb",
      "4096",
    ]);
    expect(opts.rustcDriver).toBe(true);
    expect(opts.rustcDriverTimeoutSec).toBe(600);
    expect(opts.rustcDriverMaxRssMb).toBe(4096);
  });
});

describe("parseArgs --rustc-driver-cargo-args", () => {
  it("is undefined by default", () => {
    expect(parseArgs([]).rustcDriverCargoArgs).toBeUndefined();
  });

  it("reads the value verbatim alongside --rustc-driver", () => {
    const opts = parseArgs(["--rustc-driver", "--rustc-driver-cargo-args", "-p ripgrep --lib"]);
    expect(opts.rustcDriverCargoArgs).toBe("-p ripgrep --lib");
  });

  it("is a usage error without --rustc-driver", () => {
    expect(() => parseArgs(["--rustc-driver-cargo-args", "--lib"])).toThrow(/requires --rustc-driver/);
  });

  it("is a usage error with an empty value", () => {
    expect(() => parseArgs(["--rustc-driver", "--rustc-driver-cargo-args"])).toThrow(/non-empty/);
  });
});

describe("describeRustcDriverWarm (bd s3i8m T8)", () => {
  it("prints the warm time, the runner status, units and failed crates on one line", () => {
    expect(describeRustcDriverWarm({ warmMs: 12_345, status: "partial", units: 40, failed: 2 })).toBe(
      "RUSTC-DRIVER warm 12.35s · partial · units 40 · failed 2",
    );
  });

  it("records the cargo arguments the driver ran with", () => {
    expect(describeRustcDriverWarm({ warmMs: 1000, status: "ok", units: 3, failed: 0, cargoArgs: "--lib" })).toBe(
      'RUSTC-DRIVER warm 1.00s · ok · units 3 · failed 0 · cargo-args "--lib"',
    );
  });

  it("says not acquired when the source never answered", () => {
    expect(describeRustcDriverWarm({ warmMs: 0, status: "not acquired", units: 0, failed: 0 })).toBe(
      "RUSTC-DRIVER warm 0.00s · not acquired · units 0 · failed 0",
    );
  });

  it("appends the in-project rows no table symbol maps when the pass counted them (RESIDUAL R2)", () => {
    expect(describeRustcDriverWarm({ warmMs: 1000, status: "ok", units: 3, failed: 0, inProjectUnmapped: 7 })).toBe(
      "RUSTC-DRIVER warm 1.00s · ok · units 3 · failed 0 · inProjectUnmapped 7",
    );
  });

  it("appends the driver-proven local and indirect callee sites when the pass counted them (RESIDUAL R4)", () => {
    expect(
      describeRustcDriverWarm({
        warmMs: 1000,
        status: "ok",
        units: 3,
        failed: 0,
        inProjectUnmapped: 0,
        localCallee: 12,
      }),
    ).toBe("RUSTC-DRIVER warm 1.00s · ok · units 3 · failed 0 · inProjectUnmapped 0 · localCallee 12");
  });

  it("appends the macro-generated definition sites and the unmapped project ones (format 4)", () => {
    expect(
      describeRustcDriverWarm({
        warmMs: 1000,
        status: "ok",
        units: 3,
        failed: 0,
        inProjectUnmapped: 2,
        localCallee: 0,
        generated: 40,
        generatedUnmapped: 3,
      }),
    ).toBe(
      "RUSTC-DRIVER warm 1.00s · ok · units 3 · failed 0 · inProjectUnmapped 2 · localCallee 0 · generated 40 · generatedUnmapped 3",
    );
  });
});

describe("parseArgs timing flags", () => {
  it("makes --time-only imply --timing, since the numbers are its whole point", () => {
    const opts = parseArgs(["--time-only"]);
    expect(opts.timeOnly).toBe(true);
    expect(opts.timing).toBe(true);
  });

  it("keeps --timing usable on its own, so a --defer run can also be timed", () => {
    const opts = parseArgs(["--defer", "globalShortName", "--timing"]);
    expect(opts.timeOnly).toBe(false);
    expect(opts.timing).toBe(true);
  });

  it("leaves both off by default, so the existing python/java runs are unchanged", () => {
    const opts = parseArgs(["--lang", "python"]);
    expect(opts.timeOnly).toBe(false);
    expect(opts.timing).toBe(false);
  });

  it("reads --ts-checker=off as the kill switch and defaults it on", () => {
    expect(parseArgs(["--ts-checker=off"]).tsChecker).toBe(false);
    expect(parseArgs([]).tsChecker).toBe(true);
  });
});

/**
 * The normalized columns are the verdict E6.0b takes, so their arithmetic is
 * gated here rather than eyeballed off a run: a per-1k divisor applied to the
 * wrong unit turns a 2× regression into a pass.
 */
describe("formatTimingBlock", () => {
  const timing: ChainTallyTiming = {
    pass1Ms: 4_000,
    pass2Ms: 6_000,
    totalMs: 10_000,
    peakRssMb: 800,
    loc: 200_000,
  };

  it("normalizes per 1k sites, per 10k LOC and per 1k files off one 10 s run", () => {
    const lines = formatTimingBlock(timing, { files: 2_000, sites: 20_000, timeOnly: false }).join("\n");
    // 10 s / 20k sites = 0.500 s per 1k sites, and its inverse, 2000 sites/s.
    expect(lines).toContain("0.500 s/1k sites");
    expect(lines).toContain("2000 sites/s");
    // 10 s / 200k LOC = 0.500 s per 10k LOC; 800 MB / 2k files = 400 MB per 1k.
    expect(lines).toContain("0.500 s/10k LOC");
    expect(lines).toContain("400 MB/1k files");
  });

  it("reports seconds and MB, not the ms and bytes it is fed", () => {
    const lines = formatTimingBlock(timing, { files: 2_000, sites: 20_000, timeOnly: false }).join("\n");
    expect(lines).toContain("pass1 4.00s · pass2 6.00s · total 10.00s · peak RSS 800 MB");
    expect(lines).toContain("2000 scored files · 20000 sites · 200000 LOC");
  });

  it("says the drift check did not run, so a --time-only block never reads as verified", () => {
    const quiet = formatTimingBlock(timing, { files: 2_000, sites: 20_000, timeOnly: false }).join("\n");
    expect(quiet).not.toContain("--time-only");
    const timed = formatTimingBlock(timing, { files: 2_000, sites: 20_000, timeOnly: true }).join("\n");
    expect(timed).toContain("chain-drift check NOT run");
  });

  it("prints no division by zero for a corpus with no scored file", () => {
    const empty: ChainTallyTiming = { pass1Ms: 12, pass2Ms: 0, totalMs: 12, peakRssMb: 90, loc: 0 };
    const lines = formatTimingBlock(empty, { files: 0, sites: 0, timeOnly: true }).join("\n");
    expect(lines).not.toMatch(/NaN|Infinity/);
  });
});

/**
 * bd tea-rags-mcp-qodqg — a kind whose every site is `noInProjectDef` has an
 * empty denominator. It rendered `1.000 0/0`, the same column a kind that
 * resolved everything reads; the owner decision is a non-numeric marker with
 * the counters kept, for both the per-kind rows and TOTAL.
 */
describe("formatKindStatsBlock — empty denominator", () => {
  it("renders an all-noInProjectDef kind and an empty TOTAL as the marker, not 1.000", () => {
    const stats = emptyReceiverKindTally();
    stats.index = { ...stats.index, attempted: 6, noInProjectDef: 6 };
    const lines = formatKindStatsBlock(stats, undefined);
    const indexRow = lines.find((l) => l.trimStart().startsWith("index "));
    const totalRow = lines.find((l) => l.trimStart().startsWith("TOTAL"));
    expect(indexRow).toContain("—  0/0");
    expect(indexRow).not.toContain("1.000");
    expect(totalRow).toContain("—  0/0");
    expect(totalRow).not.toContain("1.000");
  });

  it("keeps a numeric rate for a kind that scored something, even at 0", () => {
    const stats = emptyReceiverKindTally();
    stats.index = { ...stats.index, attempted: 3 };
    const lines = formatKindStatsBlock(stats, undefined).join("\n");
    expect(lines).toContain("0.000 0/3");
    expect(lines).not.toContain("—");
  });
});

/**
 * What production books for `lang` over `corpus`: its method edges and its
 * per-kind counters. The provider's pass-1 seam and pass-2 runner — the
 * extraction sink's `absorbPass1FileState` per walked file, `seal` at the
 * barrier, `CallEdgeResolutionRunner#resolve` per file of `lang`.
 */
async function productionRun(
  corpus: string,
  lang: string,
): Promise<{
  answers: string[];
  /** Every method edge WITH its source, so a callee-sourced join edge is told apart. */
  sourcedAnswers: string[];
  kinds: Record<ReceiverKind, ReceiverKindTally>;
}> {
  const factory = await LanguageFactory.preloaded({ repoRoot: corpus });
  const composer = new DefaultSymbolIdComposer();
  const state = new CodegraphRunState(collectSchemaColumnSources(factory), collectDependencyManifestSources(factory));
  state.bindProjectRoot(corpus);
  state.loadDeclaredDependencies(corpus);
  state.loadSchemaSnapshots(corpus);
  const table = new InMemoryGlobalSymbolTable();
  const selection = await collectSourceFiles(
    corpus,
    corpus,
    await buildCorpusExclusionFilter(corpus, factory),
    Object.keys(CODEGRAPH_LANGUAGES),
  );
  const extractions: FileExtraction[] = [];
  for (const relPath of selection.kept) {
    const extraction = extractFile(corpus, relPath, composer, factory, state.declaredDependencies);
    if (extraction === null) continue;
    absorbPass1FileState(state, table, extraction, buildSymbolDefs(extraction), "own");
    extractions.push(extraction);
  }
  await state.seal(async () => table);
  const runner = new CallEdgeResolutionRunner(factory, state);
  runner.prepareResolvePass();
  const answers: string[] = [];
  const sourcedAnswers: string[] = [];
  for (const extraction of extractions) {
    if (extraction.language !== lang) continue;
    for (const edge of runner.resolve(extraction, table).methodEdges) {
      answers.push(`${extraction.relPath} ${edge.callExpression} -> ${edge.targetRelPath}#${edge.targetSymbolId}`);
      sourcedAnswers.push(
        `${extraction.relPath} ${edge.callExpression} ${edge.sourceSymbolId} -> ${edge.targetRelPath}#${edge.targetSymbolId}`,
      );
    }
  }
  return {
    answers: answers.sort(),
    sourcedAnswers: sourcedAnswers.sort(),
    kinds: languageKindTally(state.stats, lang),
  };
}

/**
 * bd tea-rags-mcp-pkfi7 — the harness must resolve a polyglot corpus exactly as
 * the production runner does. Production partitions the run-global class-name
 * maps, the return-type maps and the CHA hierarchy by language FAMILY (bd
 * nbf8q / qea83); a harness that merges them into one record lets a TypeScript
 * `Error` subclass join a Ruby `Error`'s cone and a Go method `get` type a Ruby
 * `get`, so `--time-only --kind-stats` stops measuring what a live run books.
 *
 * The reference side is the provider's pass-1 seam and pass-2 runner: the
 * extraction sink's `absorbPass1FileState` per walked file, `seal` at the
 * barrier, `CallEdgeResolutionRunner#resolve` per scored file. The harness must
 * agree with it per call site and per receiver-kind counter.
 *
 * `zz/repo.rb` sorts AFTER `pkg/store.go`, so a merged last-write-wins
 * `functionReturnTypes` hands the Go method `get` the Ruby `get`'s `Widget`
 * and the Go leg loses `x.Save()`. The TS / Ruby `Error` pair keeps the
 * hierarchy partition under the same parity assertion.
 */
describe("codegraph-chain-tally polyglot parity with the production runner (pkfi7)", () => {
  let corpus: string;

  function write(relPath: string, content: string): void {
    const absolute = join(corpus, relPath);
    mkdirSync(dirname(absolute), { recursive: true });
    writeFileSync(absolute, content, "utf8");
  }

  beforeAll(() => {
    corpus = mkdtempSync(join(tmpdir(), "chain-tally-polyglot-"));
    write(
      "web/errors.ts",
      'export class AppError extends Error {\n  describe(): string {\n    return "app";\n  }\n}\n',
    );
    write(
      "app/errors.rb",
      [
        "class NotFound < Error",
        "  def describe",
        '    "nf"',
        "  end",
        "end",
        "",
        "class Handler",
        "  # @param err [Error]",
        "  def handle(err)",
        "    err.describe",
        "  end",
        "end",
        "",
      ].join("\n"),
    );
    write(
      "zz/repo.rb",
      [
        "class Widget",
        "  def spin",
        "    1",
        "  end",
        "end",
        "",
        "class Repo",
        "  # @return [Widget]",
        "  def get",
        "    Widget.new",
        "  end",
        "",
        "  def run",
        "    w = get",
        "    w.spin",
        "  end",
        "end",
        "",
      ].join("\n"),
    );
    write(
      "pkg/store.go",
      [
        "package pkg",
        "",
        "type Record struct{}",
        "",
        "func (r *Record) Save() {}",
        "",
        "type Store struct{}",
        "",
        "func (s *Store) get() *Record { return &Record{} }",
        "",
        "func (s *Store) use() {",
        "\tx := s.get()",
        "\tx.Save()",
        "}",
        "",
      ].join("\n"),
    );
  });

  afterAll(() => {
    rmSync(corpus, { recursive: true, force: true });
  });

  it.each(["ruby", "go", "typescript"])(
    "books the same %s edges and receiver-kind counters as the production runner",
    async (lang) => {
      const harness = await run(corpus, lang, null, Number.MAX_SAFE_INTEGER, true, true, {
        timeOnly: true,
        kindStats: true,
      });
      const reference = await productionRun(corpus, lang);

      expect(harness.fanSites).toBe(0);
      const answers = harness.rows
        .filter((row) => row.runnerAnswer !== null)
        .map(
          (row) =>
            `${row.relPath} ${row.callText} -> ${row.runnerAnswer?.targetRelPath}#${row.runnerAnswer?.targetSymbolId}`,
        )
        .sort();
      expect(answers).toEqual(reference.answers);
      expect(harness.kindStats).toEqual(reference.kinds);
    },
    60_000,
  );
});

/**
 * bd tea-rags-mcp-m99j1.2.3 — `onSite` hands a per-site probe the context
 * production resolved each call against. The rows keep the answer but never the
 * `ctx`, so an evidence probe had no way to read the symbol table a verdict was
 * reached on. One observation per scored site, carrying that site's own verdict.
 */
describe("codegraph-chain-tally onSite observer (m99j1.2.3)", () => {
  let corpus: string;

  function write(relPath: string, content: string): void {
    const absolute = join(corpus, relPath);
    mkdirSync(dirname(absolute), { recursive: true });
    writeFileSync(absolute, content, "utf8");
  }

  beforeAll(() => {
    corpus = mkdtempSync(join(tmpdir(), "chain-tally-onsite-"));
    write(
      "app/repo.rb",
      [
        "class Widget",
        "  def spin",
        "    1",
        "  end",
        "end",
        "",
        "class Repo",
        "  def run",
        "    w = Widget.new",
        "    w.spin",
        "    spin",
        "  end",
        "end",
        "",
      ].join("\n"),
    );
  });

  afterAll(() => {
    rmSync(corpus, { recursive: true, force: true });
  });

  it("observes every scored site once, with the call's place, its context and the verdict production reached", async () => {
    const observed: TallySite[] = [];
    const harness = await run(corpus, "ruby", null, Number.MAX_SAFE_INTEGER, true, true, {
      timeOnly: true,
      onSite: (site) => {
        observed.push(site);
      },
    });
    expect(harness.rows.length).toBeGreaterThan(0);
    expect(observed.map((site) => `${site.relPath}:${site.call.startLine} ${site.call.callText}`)).toEqual(
      harness.rows.map((row) => `${row.relPath}:${row.startLine} ${row.callText}`),
    );
    const spin = observed.find((site) => site.call.callText === "w.spin");
    expect(spin?.ctx.symbolTable.lookupByShortName("spin").map((def) => def.symbolId)).toContain("Widget#spin");
    expect(spin?.verdict.edges.map((edge) => edge.targetSymbolId)).toEqual(["Widget#spin"]);
  }, 60_000);
});

/**
 * bd tea-rags-mcp-m99j1.2.1 — production types a parameter from its callers
 * before pass-2 resolves a single edge (`runCallerParamPass`, bd
 * tea-rags-mcp-2m83f.44). The harness resolved without it, so every number it
 * reported sat below what an index holds. `callerParams: true` runs the pass the
 * way production does: the scored files as a spill, observed through the
 * runner's own `observeCallerArgs`.
 */
describe("codegraph-chain-tally callerParams (m99j1.2.1)", () => {
  let corpus: string;

  function write(relPath: string, content: string): void {
    const absolute = join(corpus, relPath);
    mkdirSync(dirname(absolute), { recursive: true });
    writeFileSync(absolute, content, "utf8");
  }

  beforeAll(() => {
    corpus = mkdtempSync(join(tmpdir(), "chain-tally-caller-params-"));
    write(
      "app/maker.rb",
      [
        "class Maker",
        "  # `item` is typed by nothing here: only its one caller passes a Widget.",
        "  def polish(item)",
        "    item.spin",
        "  end",
        "",
        "  def go",
        "    polish(Widget.new)",
        "  end",
        "end",
        "",
      ].join("\n"),
    );
    write("app/widget.rb", ["class Widget", "  def spin", "    1", "  end", "end", ""].join("\n"));
    write("app/other.rb", ["class Other", "  def spin", "    2", "  end", "end", ""].join("\n"));
  });

  afterAll(() => {
    rmSync(corpus, { recursive: true, force: true });
  });

  const spinEdges = async (callerParams: boolean): Promise<{ kind: string; target: string | null }[]> => {
    const harness = await run(corpus, "ruby", null, Number.MAX_SAFE_INTEGER, true, true, {
      timeOnly: true,
      callerParams,
    });
    const row = harness.rows.find((candidate) => candidate.callText === "item.spin");
    // An exact edge carries no `edgeKind`; the dump renders it as `exact`.
    return (row?.runnerEdges ?? []).map((edge) => ({ kind: edge.edgeKind ?? "exact", target: edge.targetSymbolId }));
  };

  it("without the pass the untyped parameter fans `item.spin` out to both namesakes", async () => {
    expect(await spinEdges(false)).toEqual([
      { kind: "dynamic", target: "Other#spin" },
      { kind: "dynamic", target: "Widget#spin" },
    ]);
  }, 60_000);

  it("with the pass the caller's argument types the parameter: one exact edge to Widget#spin", async () => {
    expect(await spinEdges(true)).toEqual([{ kind: "exact", target: "Widget#spin" }]);
  }, 60_000);
});

/**
 * bd tea-rags-mcp-k7l81 — a constructor's KEYWORD argument typed nothing: `.new` is
 * a member the run defines nowhere, so the observer skipped the site before its
 * resolved target (`Const#initialize`) could be read; and the `@ivar = <param>`
 * copy was joined only against the barrier's positional fold. With the pass the
 * caller's argument types `initialize`'s parameter, the parameter types the ivar,
 * the ivar types the relation, and `build` on the relation is the framework's.
 */
describe("codegraph-chain-tally callerParams through a constructor (k7l81)", () => {
  let corpus: string;

  function write(relPath: string, content: string): void {
    const absolute = join(corpus, relPath);
    mkdirSync(dirname(absolute), { recursive: true });
    writeFileSync(absolute, content, "utf8");
  }

  beforeAll(() => {
    corpus = mkdtempSync(join(tmpdir(), "chain-tally-constructor-params-"));
    write(
      "app/account.rb",
      ["class Account < ApplicationRecord", '  has_many :aliases, class_name: "Alias"', "end", ""].join("\n"),
    );
    write("app/alias.rb", ["class Alias < ApplicationRecord", "end", ""].join("\n"));
    write("app/exporter.rb", ["class Exporter", "  def build", "  end", "end", ""].join("\n"));
    write(
      "app/service.rb",
      [
        "class Service",
        "  def initialize(account:)",
        "    @account = account",
        "  end",
        "",
        "  def call",
        "    @account.aliases.build",
        "  end",
        "end",
        "",
      ].join("\n"),
    );
    write(
      "app/caller.rb",
      ["class Starter", "  def go", "    Service.new(account: Account.new).call", "  end", "end", ""].join("\n"),
    );
  });

  afterAll(() => {
    rmSync(corpus, { recursive: true, force: true });
  });

  const buildEdges = async (callerParams: boolean): Promise<(string | null)[]> => {
    const harness = await run(corpus, "ruby", null, Number.MAX_SAFE_INTEGER, true, true, {
      timeOnly: true,
      callerParams,
    });
    const row = harness.rows.find((candidate) => candidate.callText === "@account.aliases.build");
    return (row?.runnerEdges ?? []).map((edge) => edge.targetSymbolId);
  };

  it("without the pass the untyped ivar fans `build` out to the namesake", async () => {
    expect(await buildEdges(false)).toEqual(["Exporter#build"]);
  }, 60_000);

  it("with the pass the constructor argument types the ivar: `build` on the relation reaches nothing", async () => {
    expect(await buildEdges(true)).toEqual([]);
  }, 60_000);
});

/**
 * bd tea-rags-mcp-k7l81, the monolith's shape — the constructor is reached through a service
 * entry that self-instantiates (`self.call(**kwargs)` → `new(**kwargs).call`), never through a
 * `.new(…)` the observer could read. The entry hands its KEYWORD arguments to `initialize` by
 * name; the ivar copied from the parameter follows.
 */
describe("codegraph-chain-tally callerParams through a self-instantiating entry (k7l81)", () => {
  let corpus: string;

  function write(relPath: string, content: string): void {
    const absolute = join(corpus, relPath);
    mkdirSync(dirname(absolute), { recursive: true });
    writeFileSync(absolute, content, "utf8");
  }

  beforeAll(() => {
    corpus = mkdtempSync(join(tmpdir(), "chain-tally-entry-params-"));
    write("app/account.rb", ["class Account < ApplicationRecord", "  has_many :aliases", "end", ""].join("\n"));
    write("app/alias.rb", ["class Alias < ApplicationRecord", "end", ""].join("\n"));
    write("app/exporter.rb", ["class Exporter", "  def build", "  end", "end", ""].join("\n"));
    write(
      "app/service.rb",
      [
        "class Service",
        "  def self.call(**kwargs)",
        "    new(**kwargs).call",
        "  end",
        "",
        "  def initialize(account:)",
        "    @account = account",
        "  end",
        "",
        "  def call",
        "    @account.aliases.build",
        "  end",
        "end",
        "",
      ].join("\n"),
    );
    write(
      "app/caller.rb",
      ["class Starter", "  def go", "    Service.call(account: Account.new)", "  end", "end", ""].join("\n"),
    );
  });

  afterAll(() => {
    rmSync(corpus, { recursive: true, force: true });
  });

  const buildEdges = async (callerParams: boolean): Promise<(string | null)[]> => {
    const harness = await run(corpus, "ruby", null, Number.MAX_SAFE_INTEGER, true, true, {
      timeOnly: true,
      callerParams,
    });
    const row = harness.rows.find((candidate) => candidate.callText === "@account.aliases.build");
    return (row?.runnerEdges ?? []).map((edge) => edge.targetSymbolId);
  };

  it("without the pass the untyped ivar fans `build` out to the namesake", async () => {
    expect(await buildEdges(false)).toEqual(["Exporter#build"]);
  }, 60_000);

  it("with the pass the entry's keyword argument types the ivar: `build` on the relation reaches nothing", async () => {
    expect(await buildEdges(true)).toEqual([]);
  }, 60_000);
});

/**
 * bd tea-rags-mcp-k7l81, the monolith's own shape — a SHARED entry (`KindOfService.call(*args,
 * **kwargs)` → `new(*args, **kwargs).call`) reached on the service's constant, the constructor
 * taking POSITIONAL parameters. The site resolves to the hook (`Type#perform`); the entry's
 * instance template (`KindOfService#call`) names the entry, the constant receiver the class,
 * and a pure splat entry forwards positionals in order.
 */
describe("codegraph-chain-tally callerParams through a shared splat service entry (k7l81)", () => {
  let corpus: string;

  function write(relPath: string, content: string): void {
    const absolute = join(corpus, relPath);
    mkdirSync(dirname(absolute), { recursive: true });
    writeFileSync(absolute, content, "utf8");
  }

  beforeAll(() => {
    corpus = mkdtempSync(join(tmpdir(), "chain-tally-shared-entry-"));
    write(
      "lib/kind_of_service.rb",
      [
        "module KindOfService",
        "  def self.call(*args, **kwargs)",
        "    new(*args, **kwargs).call",
        "  end",
        "",
        "  def call",
        "    perform",
        "  end",
        "",
        "  def perform",
        "    raise NotImplementedError",
        "  end",
        "end",
        "",
      ].join("\n"),
    );
    write("app/account.rb", ["class Account < ApplicationRecord", "  has_many :aliases", "end", ""].join("\n"));
    write("app/alias.rb", ["class Alias < ApplicationRecord", "end", ""].join("\n"));
    write("app/exporter.rb", ["class Exporter", "  def build", "  end", "end", ""].join("\n"));
    write(
      "app/service.rb",
      [
        "class Service",
        "  include KindOfService",
        "",
        "  def initialize(user, account)",
        "    @user = user",
        "    @account = account",
        "  end",
        "",
        "  def perform",
        "    @account.aliases.build",
        "  end",
        "end",
        "",
      ].join("\n"),
    );
    write(
      "app/caller.rb",
      ["class Starter", "  def go", "    Service.call(current_user, Account.new)", "  end", "end", ""].join("\n"),
    );
  });

  afterAll(() => {
    rmSync(corpus, { recursive: true, force: true });
  });

  const buildEdges = async (callerParams: boolean): Promise<(string | null)[]> => {
    const harness = await run(corpus, "ruby", null, Number.MAX_SAFE_INTEGER, true, true, {
      timeOnly: true,
      callerParams,
    });
    const row = harness.rows.find((candidate) => candidate.callText === "@account.aliases.build");
    return (row?.runnerEdges ?? []).map((edge) => edge.targetSymbolId);
  };

  it("without the pass the untyped ivar fans `build` out to the namesake", async () => {
    expect(await buildEdges(false)).toEqual(["Exporter#build"]);
  }, 60_000);

  it("with the pass the entry's positional arguments type the ivar: `build` on the relation reaches nothing", async () => {
    expect(await buildEdges(true)).toEqual([]);
  }, 60_000);
});

/**
 * bd tea-rags-mcp-sbewi — a column and a scope of one name on one model. Mastodon's `mentions`
 * table was unmapped: `Mention` and the maintenance command's nested
 * `Mastodon::CLI::Maintenance::Mention < ApplicationRecord` share the local name, so the
 * inflection stayed silent, no `Mention#silent` reader existed, and `mention.silent` reached the
 * only definition the name had — the scope `Mention.silent`, at confidence 1. Rails reads the
 * inflected name from the top level; the top-level model owns the table.
 */
describe("codegraph-chain-tally schema columns under a nested namesake model (sbewi)", () => {
  let corpus: string;

  function write(relPath: string, content: string): void {
    const absolute = join(corpus, relPath);
    mkdirSync(dirname(absolute), { recursive: true });
    writeFileSync(absolute, content, "utf8");
  }

  beforeAll(() => {
    corpus = mkdtempSync(join(tmpdir(), "chain-tally-nested-namesake-"));
    write(
      "db/schema.rb",
      [
        "ActiveRecord::Schema.define(version: 1) do",
        '  create_table "mentions", force: :cascade do |t|',
        '    t.bigint "account_id", null: false',
        '    t.boolean "silent", default: false, null: false',
        "  end",
        '  create_table "statuses", force: :cascade do |t|',
        "  end",
        "end",
        "",
      ].join("\n"),
    );
    write(
      "app/models/mention.rb",
      [
        "class Mention < ApplicationRecord",
        "  belongs_to :account",
        "  scope :active, -> { where(silent: false) }",
        "  scope :silent, -> { where(silent: true) }",
        "end",
        "",
      ].join("\n"),
    );
    write("app/models/status.rb", ["class Status < ApplicationRecord", "  has_many :mentions", "end", ""].join("\n"));
    // The maintenance command's bare model of the same local name.
    write(
      "lib/cli/maintenance.rb",
      [
        "module Cli",
        "  module Maintenance",
        "    class Mention < ApplicationRecord",
        "    end",
        "  end",
        "end",
        "",
      ].join("\n"),
    );
    write(
      "app/services/post.rb",
      [
        "class Post",
        "  def safeguard(status)",
        "    status.mentions.to_a.any? { |mention| !mention.silent }",
        "    Mention.silent",
        "  end",
        "end",
        "",
      ].join("\n"),
    );
  });

  afterAll(() => {
    rmSync(corpus, { recursive: true, force: true });
  });

  const edgesOf = async (callText: string): Promise<{ kind: string; target: string | null }[]> => {
    const harness = await run(corpus, "ruby", null, Number.MAX_SAFE_INTEGER, true, true, {
      timeOnly: true,
      callerParams: true,
    });
    const row = harness.rows.find((candidate) => candidate.callText === callText);
    return (row?.runnerEdges ?? []).map((edge) => ({ kind: edge.edgeKind ?? "exact", target: edge.targetSymbolId }));
  };

  it("an instance read of the column is the schema reader, not the scope of the same name", async () => {
    expect(await edgesOf("mention.silent")).toEqual([{ kind: "exact", target: "Mention#silent" }]);
  }, 60_000);

  it("the scope stays the callee where the class itself is the receiver", async () => {
    expect(await edgesOf("Mention.silent")).toEqual([{ kind: "exact", target: "Mention.silent" }]);
  }, 60_000);
});

/**
 * bd tea-rags-mcp-82c5q — the monolith's R14 measurement (7512e068a) lost `firm.clients` →
 * `Firm#clients` (four sites) and `firm.site_enabled?` once the pass typed the service's
 * parameter: `firm = @actor.firm` reads its type off the written receiver `@actor`, now typed
 * with the callers' `Actor` — a CONCERN whose own chain declares no `firm`. A typed receiver
 * whose class declares nothing decides "no type" (bd tea-rags-mcp-0qaht.56), and the local lost
 * the type the flat map had given it. A module's members live on its includers: where every
 * includer that declares the member agrees, that is its type. The local is named `office` so
 * no naming convention types it, and `firm` is defined twice, so the flat map stays out.
 */
describe("codegraph-chain-tally callerParams — a written receiver typed with a concern (82c5q)", () => {
  let corpus: string;

  function write(relPath: string, content: string): void {
    const absolute = join(corpus, relPath);
    mkdirSync(dirname(absolute), { recursive: true });
    writeFileSync(absolute, content, "utf8");
  }

  beforeAll(() => {
    corpus = mkdtempSync(join(tmpdir(), "chain-tally-concern-receiver-"));
    write(
      "db/schema.rb",
      [
        "ActiveRecord::Schema.define(version: 1) do",
        '  create_table "firms" do |t|',
        '    t.boolean "site_enabled"',
        "  end",
        '  create_table "clients" do |t|',
        '    t.integer "firm_id"',
        "  end",
        "end",
        "",
      ].join("\n"),
    );
    write("app/models/firm.rb", ["class Firm < ApplicationRecord", "  has_many :clients", "end", ""].join("\n"));
    write("app/models/client.rb", ["class Client < ApplicationRecord", "  belongs_to :firm", "end", ""].join("\n"));
    write("lib/concerns/actor.rb", ["module Actor", "  def actor_identity", "  end", "end", ""].join("\n"));
    // Two definitions of a `firm` reader: the flat map's `firm` may not answer for a known receiver.
    write(
      "app/models/office.rb",
      ["class Office < ApplicationRecord", "  def firm", "    Firm.first", "  end", "end", ""].join("\n"),
    );
    write(
      "app/models/branch.rb",
      ["class Branch < ApplicationRecord", "  def firm", "    nil", "  end", "end", ""].join("\n"),
    );
    write(
      "app/models/user.rb",
      ["class User < ApplicationRecord", "  include Actor", "  belongs_to :firm", "end", ""].join("\n"),
    );
    write(
      "app/models/employee.rb",
      ["class Employee < ApplicationRecord", "  include Actor", "  belongs_to :firm", "end", ""].join("\n"),
    );
    write(
      "app/services/get_available.rb",
      [
        "module Crm",
        "  module Clients",
        "    class GetAvailable",
        "      def initialize(actor)",
        "        @actor = actor",
        "      end",
        "",
        "      def perform",
        "        office = @actor.firm",
        "        office.clients",
        "        office.site_enabled?",
        "      end",
        "    end",
        "  end",
        "end",
        "",
      ].join("\n"),
    );
    write(
      "app/controllers/x_controller.rb",
      [
        "class XController < ActionController::Base",
        "  # @return [Actor]",
        "  def current_actor",
        "    nil",
        "  end",
        "",
        "  def go",
        "    Crm::Clients::GetAvailable.new(current_actor).perform",
        "  end",
        "end",
        "",
      ].join("\n"),
    );
  });

  afterAll(() => {
    rmSync(corpus, { recursive: true, force: true });
  });

  const edgesOf = async (callText: string): Promise<{ kind: string; target: string | null }[]> => {
    const harness = await run(corpus, "ruby", null, Number.MAX_SAFE_INTEGER, true, true, {
      timeOnly: true,
      callerParams: true,
    });
    const row = harness.rows.find((candidate) => candidate.callText === callText);
    return (row?.runnerEdges ?? []).map((edge) => ({ kind: edge.edgeKind ?? "exact", target: edge.targetSymbolId }));
  };

  it("a local read off a concern-typed receiver takes the includers' agreed type", async () => {
    expect(await edgesOf("office.clients")).toEqual([{ kind: "exact", target: "Firm#clients" }]);
  }, 60_000);

  it("and reaches the schema reader through it", async () => {
    expect(await edgesOf("office.site_enabled?")).toEqual([{ kind: "exact", target: "Firm#site_enabled?" }]);
  }, 60_000);
});

/**
 * bd tea-rags-mcp-ikvmh — the same measurement lost `tax_return.preparation_state` →
 * `TaxPreparation::TaxReturn#preparation_state` once the caller pass typed the parameter: the
 * pass spells the class as the callers' association did (`TaxReturn`, bare), the helper is a
 * COMPACT `class TaxPreparation::Reminders::…` — one scope segment naming three levels — and
 * the typed walk's constant lookup takes that segment for one level and finds no class. The
 * naming convention, reading the nearest namespace one level per NAME, had answered before the
 * pass typed the receiver; the typed walk reads it the same way now.
 */
describe("codegraph-chain-tally callerParams — a caller-typed bare name under a compact scope (ikvmh)", () => {
  let corpus: string;

  function write(relPath: string, content: string): void {
    const absolute = join(corpus, relPath);
    mkdirSync(dirname(absolute), { recursive: true });
    writeFileSync(absolute, content, "utf8");
  }

  beforeAll(() => {
    corpus = mkdtempSync(join(tmpdir(), "chain-tally-bare-name-"));
    write(
      "db/schema.rb",
      [
        "ActiveRecord::Schema.define(version: 1) do",
        '  create_table "tax_returns" do |t|',
        '    t.string "preparation_state"',
        "  end",
        '  create_table "organizers" do |t|',
        '    t.integer "tax_return_id"',
        "  end",
        "end",
        "",
      ].join("\n"),
    );
    // A `tax_return.rb` elsewhere keeps the Zeitwerk fallback from placing the bare name.
    write("app/lib/tax_return.rb", ["module Reporting", "  class TaxReturn", "  end", "end", ""].join("\n"));
    write(
      "app/models/tax_preparation/tax_return.rb",
      [
        "module TaxPreparation",
        "  class TaxReturn < ApplicationRecord",
        "    attribute :preparation_state, String.to_type",
        "  end",
        "end",
        "",
      ].join("\n"),
    );
    write(
      "app/models/tax_preparation/organizer.rb",
      [
        "module TaxPreparation",
        "  class Organizer < ApplicationRecord",
        "    belongs_to :tax_return",
        "  end",
        "end",
        "",
      ].join("\n"),
    );
    write(
      "app/helpers/reminder_helper.rb",
      [
        "class TaxPreparation::Reminders::DocumentSummaryReminderHelper",
        "  def self.show(tax_return:)",
        "    tax_return.preparation_state",
        "  end",
        "end",
        "",
      ].join("\n"),
    );
    write(
      "app/controllers/x_controller.rb",
      [
        "class XController < ActionController::Base",
        "  def go",
        "    organizer = TaxPreparation::Organizer.first",
        "    TaxPreparation::Reminders::DocumentSummaryReminderHelper.show(tax_return: organizer.tax_return)",
        "  end",
        "end",
        "",
      ].join("\n"),
    );
  });

  afterAll(() => {
    rmSync(corpus, { recursive: true, force: true });
  });

  const edgesOf = async (callText: string): Promise<{ kind: string; target: string | null }[]> => {
    const harness = await run(corpus, "ruby", null, Number.MAX_SAFE_INTEGER, true, true, {
      timeOnly: true,
      callerParams: true,
    });
    const row = harness.rows.find((candidate) => candidate.callText === callText);
    return (row?.runnerEdges ?? []).map((edge) => ({ kind: edge.edgeKind ?? "exact", target: edge.targetSymbolId }));
  };

  it("the parameter's bare class is read from the caller's nearest namespace", async () => {
    expect(await edgesOf("tax_return.preparation_state")).toEqual([
      { kind: "exact", target: "TaxPreparation::TaxReturn#preparation_state" },
    ]);
  }, 60_000);
});

/**
 * bd tea-rags-mcp-c6xuu — the three counting paths pkfi7 left the harness
 * short of. Production resolves a dispatch-table site (`CallRef.dispatch`,
 * which the Python dict-table walker emits, bd pbwd) through `resolveDispatch`
 * and counts it in `attempted`; it replays the additive `dispatchArgs` join
 * (the callee edge PLUS the callee-sourced fan); and it counts a constant
 * receiver that lands on a shared self-dispatch entry as `unnarrowedTemplate`.
 * The harness must book all three exactly as the runner does.
 */
describe("codegraph-chain-tally dispatch-table parity with the production runner (c6xuu)", () => {
  let corpus: string;

  function write(relPath: string, content: string): void {
    const absolute = join(corpus, relPath);
    mkdirSync(dirname(absolute), { recursive: true });
    writeFileSync(absolute, content, "utf8");
  }

  beforeAll(() => {
    corpus = mkdtempSync(join(tmpdir(), "chain-tally-dispatch-"));
    write(
      "app/handlers.py",
      [
        "def on_a(x):",
        "    return x",
        "",
        "",
        "def on_b(x):",
        "    return x",
        "",
        "",
        'HANDLERS = {"a": on_a, "b": on_b}',
        "",
        "",
        "def route(kind, x):",
        "    return HANDLERS[kind](x)",
        "",
        "",
        "def route_a(x):",
        '    return HANDLERS["a"](x)',
        "",
        "",
        "def apply(cb, x):",
        "    return cb(x)",
        "",
        "",
        "def run(kind, x):",
        "    return apply(HANDLERS[kind], x)",
        "",
      ].join("\n"),
    );
    write(
      "app/service.rb",
      [
        "class Service",
        "  def self.call(*args)",
        "    new(*args).call",
        "  end",
        "",
        "  def call",
        "    nil",
        "  end",
        "end",
        "",
        "class Report < Service",
        "  def call",
        "    1",
        "  end",
        "end",
        "",
        "class Caller",
        "  def go",
        "    Service.call",
        "  end",
        "end",
        "",
      ].join("\n"),
    );
  });

  afterAll(() => {
    rmSync(corpus, { recursive: true, force: true });
  });

  it.each(["python", "ruby"])(
    "books the same %s edges and receiver-kind counters as the production runner",
    async (lang) => {
      const harness = await run(corpus, lang, null, Number.MAX_SAFE_INTEGER, true, true, {
        timeOnly: true,
        kindStats: true,
      });
      const reference = await productionRun(corpus, lang);

      const answers = harness.rows
        .flatMap((row) =>
          row.runnerEdges.map(
            (edge) =>
              `${row.relPath} ${edge.callExpression} ${edge.sourceSymbolId} -> ${edge.targetRelPath}#${edge.targetSymbolId}`,
          ),
        )
        .sort();
      expect(answers).toEqual(reference.sourcedAnswers);
      expect(harness.kindStats).toEqual(reference.kinds);
    },
    60_000,
  );

  it("exercises every path the fixture exists for", async () => {
    const python = await run(corpus, "python", null, Number.MAX_SAFE_INTEGER, true, true, {
      timeOnly: true,
      kindStats: true,
    });
    // Dispatch-table sites are resolved and counted, never skipped.
    expect(python.dispatchTableSites).toBeGreaterThan(0);
    const tableRows = python.rows.filter((row) => row.dispatchTable);
    expect(tableRows).toHaveLength(python.dispatchTableSites);
    expect(tableRows.every((row) => row.runnerEdges.length > 0)).toBe(true);
    // The additive join: `apply(HANDLERS[kind], x)` books the callee edge AND the
    // callee-sourced fan over the table.
    const join = python.rows.find((row) => row.callText.startsWith("apply("));
    expect(join?.runnerEdges.length).toBeGreaterThan(1);

    const ruby = await productionRun(corpus, "ruby");
    expect(ruby.kinds.constant.unnarrowedTemplate).toBeGreaterThan(0);
  }, 60_000);
});

describe("describeRustSignatures", () => {
  it("names an absent std source and an undefined table — the run measured without signatures", () => {
    const line = describeRustSignatures(
      {
        locate: () => ({ std: undefined, dependencies: [], lockDigest: undefined, missingCrates: ["demo"] }),
        readCached: () => undefined,
        writeCached: () => {},
        sizeCapBytes: 1,
      },
      "/nonexistent/corpus",
    );
    expect(line).toBe("RUST-SIGNATURES table undefined · std absent · deps 0 · missing 1");
  });
});

/**
 * bd tea-rags-mcp-m99j1.2.1 — two ways a parameter stays untyped although its
 * callers say what it holds. Typed callers that disagree now type it as their
 * union (unless any caller is untyped), and a call site resolved through CONE
 * edges feeds its arguments to every arm, as an exact site does to its callee.
 */
describe("codegraph-chain-tally callerParams — unions and cone-edge callers (m99j1.2.1)", () => {
  let corpus: string;

  function write(relPath: string, content: string): void {
    const absolute = join(corpus, relPath);
    mkdirSync(dirname(absolute), { recursive: true });
    writeFileSync(absolute, content, "utf8");
  }

  beforeAll(() => {
    corpus = mkdtempSync(join(tmpdir(), "chain-tally-caller-unions-"));
    // `keys` is a Ruby core member: on an untyped receiver the name match
    // declines it, so only a typed receiver reaches these defs.
    write(
      "app/kinds.rb",
      [
        "class Widget",
        "  def keys",
        "    1",
        "  end",
        "",
        "  def report(item)",
        "    item.keys",
        "  end",
        "end",
        "",
      ].join("\n"),
    );
    write(
      "app/other.rb",
      [
        "class Other",
        "  def keys",
        "    2",
        "  end",
        "",
        "  def report(item)",
        "    item.keys",
        "  end",
        "end",
        "",
      ].join("\n"),
    );
    write(
      "app/polish.rb",
      [
        "class Polish",
        "  # `item` is typed by nothing here: one caller passes a Widget, one an Other.",
        "  def polish(item)",
        "    item.keys",
        "  end",
        "end",
        "",
      ].join("\n"),
    );
    write(
      "app/callers.rb",
      [
        "class A",
        "  def go",
        "    Polish.new.polish(Widget.new)",
        "  end",
        "end",
        "",
        "class B",
        "  def go",
        "    Polish.new.polish(Other.new)",
        "  end",
        "end",
        "",
      ].join("\n"),
    );
    write(
      "app/use.rb",
      [
        "class Use",
        "  # @param item [Widget, Other]",
        "  def run(item)",
        "    item.report(Widget.new)",
        "  end",
        "end",
        "",
      ].join("\n"),
    );
  });

  afterAll(() => {
    rmSync(corpus, { recursive: true, force: true });
  });

  /** The edges of the one `item.keys` site written in `relPath`. */
  const edgesOf = async (
    relPath: string,
    callerParams: boolean,
  ): Promise<{ kind: string; target: string | null }[]> => {
    const harness = await run(corpus, "ruby", null, Number.MAX_SAFE_INTEGER, true, true, {
      timeOnly: true,
      callerParams,
    });
    const row = harness.rows.find((candidate) => candidate.relPath === relPath && candidate.callText === "item.keys");
    return (row?.runnerEdges ?? []).map((edge) => ({ kind: edge.edgeKind ?? "exact", target: edge.targetSymbolId }));
  };

  it("callers passing different classes type the parameter as their union, which dispatches as a cone", async () => {
    expect(await edgesOf("app/polish.rb", false)).toEqual([]);
    expect(await edgesOf("app/polish.rb", true)).toEqual([
      { kind: "cone", target: "Widget#keys" },
      { kind: "cone", target: "Other#keys" },
    ]);
  }, 60_000);

  it("a call resolved through cone edges feeds its arguments to every arm", async () => {
    // `item.report(Widget.new)` reaches Widget#report and Other#report as cone
    // edges; each arm's `item` is then the Widget every caller passes.
    expect(await edgesOf("app/kinds.rb", false)).toEqual([]);
    expect(await edgesOf("app/other.rb", false)).toEqual([]);
    expect(await edgesOf("app/kinds.rb", true)).toEqual([{ kind: "exact", target: "Widget#keys" }]);
    expect(await edgesOf("app/other.rb", true)).toEqual([{ kind: "exact", target: "Widget#keys" }]);
  }, 60_000);

  // Found by the codex validation of 2026-12-01: the cone site above contributes
  // one observation per arm, and the pass counted observations — 4 for 3 sites.
  it("counts call SITES observed, not (site, arm) pairs", async () => {
    const harness = await run(corpus, "ruby", null, Number.MAX_SAFE_INTEGER, true, true, {
      timeOnly: true,
      callerParams: true,
    });
    // Three sites pass an argument to a callee that takes one: the two polish
    // callers, and item.report(Widget.new) — one site, two arms.
    expect(harness.callerParamTyping?.observedSites).toBe(3);
  }, 60_000);
});

/** A shared service entry avoids a direct .new barrier fact masking the caller fold (58rsl). */
describe("codegraph-chain-tally — union constructor evidence and fields (58rsl)", () => {
  let corpus: string;
  let harness: Awaited<ReturnType<typeof run>>;
  let field: unknown;
  let singleField: unknown;
  beforeAll(async () => {
    corpus = mkdtempSync(join(tmpdir(), "chain-tally-union-field-"));
    const write = (relPath: string, source: string) => {
      const target = join(corpus, relPath);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, source);
    };
    write(
      "lib/service_entry.rb",
      `module ServiceEntry
  def self.call(*args, **kwargs)
    new(*args, **kwargs).call
  end
  def call
    perform
  end
  def perform
    raise NotImplementedError
  end
end
`,
    );
    write(
      "lib/actor.rb",
      `module Actor
  def type
    self.class.name
  end
end
`,
    );
    write("app/models/owner.rb", "class Owner < ApplicationRecord\n  include Actor\nend\n");
    write("app/models/other.rb", "class Other\n  def type\n    nil\n  end\nend\n");
    write("app/models/link.rb", "class Link < ApplicationRecord\n  belongs_to :owner, class_name: '::Owner'\nend\n");
    write(
      "app/reader.rb",
      `class Reader
  include ServiceEntry
  def initialize(actor)
    @actor = actor
  end
  def perform
    @actor.type
  end
end
`,
    );
    write(
      "app/starter.rb",
      `class Starter
  # @return [Actor]
  def current_actor
    nil
  end
  def go
    Reader.call(current_actor)
    Reader.call(Owner.new)
  end
end
`,
    );
    write("lib/system.rb", "class System\n  include Actor\n  def id\n    nil\n  end\nend\n");
    write(
      "app/id_reader.rb",
      `class IdReader
  include ServiceEntry
  def initialize(actor)
    @actor = actor
  end
  def perform
    @actor.id
  end
end
`,
    );
    write(
      "app/id_starter.rb",
      `class IdStarter
  # @return [Actor]
  def current_actor
    nil
  end
  # @return [System]
  def system_actor
    nil
  end
  def go
    IdReader.call(current_actor)
    IdReader.call(system_actor)
  end
end
`,
    );
    harness = await run(corpus, "ruby", null, Number.MAX_SAFE_INTEGER, true, true, {
      timeOnly: true,
      callerParams: true,
      onSite: ({ relPath, call, ctx }) => {
        if (relPath === "app/reader.rb" && call.callText === "@actor.type") {
          singleField = ctx.classFieldTypes?.Reader?.["@actor"];
          field = ctx.classFieldUnionTypes?.Reader?.["@actor"];
        }
      },
    });
  }, 60_000);
  afterAll(() => {
    rmSync(corpus, { recursive: true, force: true });
  });

  it("retains raw Actor and Owner votes and their agreed union", () => {
    expect(harness.callerParamEvidence?.["Reader#initialize"]?.actor).toEqual({
      types: [
        { form: "instance", name: "Actor" },
        { form: "instance", name: "Owner" },
      ],
      agreed: {
        form: "union",
        members: [
          { form: "instance", name: "Actor" },
          { form: "instance", name: "Owner" },
        ],
      },
      typedCallers: 2,
      untypedCallers: 0,
    });
  });
  it("carries every agreed arm into the ivar without a string encoding", () => {
    expect(singleField).toBeUndefined();
    expect(field).toEqual({
      form: "union",
      members: [
        { form: "instance", name: "Actor" },
        { form: "instance", name: "Owner" },
      ],
    });
  });
  it("retains the System-only member through a union without ancestry reduction", () => {
    expect(harness.callerParamEvidence?.["IdReader#initialize"]?.actor).toMatchObject({
      types: [
        { form: "instance", name: "Actor" },
        { form: "instance", name: "System" },
      ],
      agreed: {
        form: "union",
        members: [
          { form: "instance", name: "Actor" },
          { form: "instance", name: "System" },
        ],
      },
      typedCallers: 2,
      untypedCallers: 0,
    });
    const row = harness.rows.find((r) => r.relPath === "app/id_reader.rb" && r.callText === "@actor.id");
    expect(
      row?.runnerEdges.map((edge) => ({
        target: edge.targetSymbolId,
        kind: edge.edgeKind,
        confidence: edge.confidence,
      })),
    ).toEqual([{ target: "System#id", kind: "cone", confidence: 0.5 }]);
  });
  it("retains the module's declared member", () => {
    const row = harness.rows.find((r) => r.callText === "@actor.type");
    expect(
      row?.runnerEdges.map((edge) => ({
        target: edge.targetSymbolId,
        kind: edge.edgeKind,
        confidence: edge.confidence,
      })),
    ).toEqual([{ target: "Actor#type", kind: "exact", confidence: 1 }]);
  });
});

/** Incomplete caller evidence can agree after removing covered votes (58rsl). */
describe("codegraph-chain-tally — redundant votes beside an untyped caller (58rsl)", () => {
  let corpus: string;
  let harness: Awaited<ReturnType<typeof run>>;
  const fields: Record<string, unknown> = {};
  beforeAll(async () => {
    corpus = mkdtempSync(join(tmpdir(), "chain-tally-redundant-votes-"));
    const write = (relPath: string, source: string) => {
      const target = join(corpus, relPath);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, source);
    };
    write(
      "lib/service_entry.rb",
      `module ServiceEntry
  def self.call(*args, **kwargs)
    new(*args, **kwargs).call
  end
  def call
    perform
  end
  def perform
    raise NotImplementedError
  end
end
`,
    );
    write("lib/actor.rb", "module Actor\n  def client?\n    false\n  end\nend\n");
    write("app/models/owner.rb", "class Owner\n  include Actor\nend\n");
    write("app/models/employee.rb", "class Employee\n  include Actor\nend\n");
    write("app/models/outsider.rb", "class Outsider\n  def client?\n    false\n  end\nend\n");
    write("app/models/base.rb", "class Base\n  def client?\n    false\n  end\nend\n");
    write("app/models/child.rb", "class Child < Base\nend\n");
    write("app/models/extend_only.rb", "class ExtendOnly\n  extend Actor\nend\n");
    for (const owner of ["Reader", "UnrelatedReader", "SubclassReader", "ExtendReader"]) {
      write(
        `app/${owner.toLowerCase()}.rb`,
        `class ${owner}
  include ServiceEntry
  def initialize(actor)
    @actor = actor
  end
  def perform
    @actor.client?
  end
end
`,
      );
    }
    write(
      "app/starter.rb",
      `class Starter
  # @return [Actor]
  def current_actor
    nil
  end
  # @return [Base]
  def base_actor
    nil
  end
  def go
    Reader.call(current_actor)
    Reader.call(Owner.new)
    Reader.call(Employee.new)
    Reader.call(unknown_value)
    UnrelatedReader.call(current_actor)
    UnrelatedReader.call(Outsider.new)
    UnrelatedReader.call(unknown_value)
    SubclassReader.call(base_actor)
    SubclassReader.call(Child.new)
    SubclassReader.call(unknown_value)
    ExtendReader.call(current_actor)
    ExtendReader.call(ExtendOnly.new)
    ExtendReader.call(unknown_value)
  end
end
`,
    );
    harness = await run(corpus, "ruby", null, Number.MAX_SAFE_INTEGER, true, true, {
      timeOnly: true,
      callerParams: true,
      onSite: ({ call, ctx }) => {
        if (call.callText !== "@actor.client?") return;
        const owner = ctx.callerScope.join("::");
        fields[owner] = ctx.classFieldTypes?.[owner]?.["@actor"];
      },
    });
  }, 60_000);
  afterAll(() => {
    rmSync(corpus, { recursive: true, force: true });
  });

  it("keeps raw Actor/Owner/Employee votes but agrees Actor and types the field beside one untyped caller", () => {
    expect(harness.callerParamEvidence?.["Reader#initialize"]?.actor).toEqual({
      types: [
        { form: "instance", name: "Actor" },
        { form: "instance", name: "Owner" },
        { form: "instance", name: "Employee" },
      ],
      typedCallers: 3,
      untypedCallers: 1,
      agreed: { form: "instance", name: "Actor" },
    });
    expect(fields.Reader).toBe("Actor");
  });
  it("resolves the predicate exactly to Actor rather than a namesake fan", () => {
    const row = harness.rows.find((r) => r.relPath === "app/reader.rb" && r.callText === "@actor.client?");
    expect(
      row?.runnerEdges.map((edge) => [edge.targetSymbolId, edge.edgeKind ?? "exact", edge.confidence ?? 1]),
    ).toEqual([["Actor#client?", "exact", 1]]);
  });
  it("a superclass vote covers the subclass vote with an untyped caller", () => {
    expect(harness.callerParamEvidence?.["SubclassReader#initialize"]?.actor?.agreed).toEqual({
      form: "instance",
      name: "Base",
    });
    expect(fields.SubclassReader).toBe("Base");
  });
  it("two unrelated votes with an untyped caller stay unagreed", () => {
    expect(harness.callerParamEvidence?.["UnrelatedReader#initialize"]?.actor).toMatchObject({
      typedCallers: 2,
      untypedCallers: 1,
    });
    expect(harness.callerParamEvidence?.["UnrelatedReader#initialize"]?.actor?.agreed).toBeUndefined();
    expect(fields.UnrelatedReader).toBeUndefined();
  });
  it("a module does not cover a class that only extends it", () => {
    expect(harness.callerParamEvidence?.["ExtendReader#initialize"]?.actor).toMatchObject({
      typedCallers: 2,
      untypedCallers: 1,
    });
    expect(harness.callerParamEvidence?.["ExtendReader#initialize"]?.actor?.agreed).toBeUndefined();
    expect(fields.ExtendReader).toBeUndefined();
  });
});

describe("rooted association literals and canonical caller declarations (F1h)", () => {
  let corpus: string;
  let harness: Awaited<ReturnType<typeof run>>;
  let returns: Record<string, unknown> = {};
  const typeSnapshots: unknown[] = [];
  const edgesAt = (file: string, text: string) =>
    harness.rows
      .filter((row) => row.relPath === file && row.callText === text)
      .flatMap((row) =>
        row.runnerEdges.map((edge) => [edge.targetSymbolId, edge.edgeKind ?? "exact", edge.confidence ?? 1]),
      );
  beforeAll(async () => {
    corpus = mkdtempSync(join(tmpdir(), "f1h-rooted-associations-"));
    const write = (path: string, code: string) => {
      const full = join(corpus, path);
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, code);
    };
    write(
      "lib/service_entry.rb",
      `module ServiceEntry
  def self.call(*args, **kwargs)
    new(*args, **kwargs).call
  end
  def call
    perform
  end
end
`,
    );
    write("app/models/firm.rb", "class Firm\n  def license_type; :full; end\nend\n");
    write("app/models/user.rb", "class User\n  def active?; true; end\nend\n");
    write("app/models/other.rb", "class Other\n  def license_type; :other; end\n  def present?; false; end\nend\n");
    write("app/models/another.rb", "class Another\n  def present?; false; end\nend\n");
    write(
      "app/models/producer.rb",
      `class Producer < ApplicationRecord
  belongs_to :firm, class_name: '::Firm'
  belongs_to :user, class_name: '::User'
  belongs_to :bare_firm, class_name: 'Firm'
  has_many :firms, class_name: '::Firm'
  has_and_belongs_to_many :users, class_name: '::User'
  has_one :profile, class_name: '::Firm'
end
`,
    );
    write(
      "app/models/crm/import.rb",
      "class Crm::Import < ApplicationRecord\n  belongs_to :firm, class_name: '::Firm'\nend\n",
    );
    write("app/models/crm/contact_import.rb", "class Crm::ContactImport < Crm::Import\nend\n");
    write("app/models/hub.rb", "class Hub\n  def ping; :root; end\nend\n");
    write("app/models/nested/hub.rb", "class Nested::Hub\n  def ping; :nested; end\nend\n");
    write("app/models/nested/firm.rb", "class Nested::Firm\n  def license_type; :nested; end\nend\n");
    write("app/models/nested/missing.rb", "class Nested::Missing\n  def ping; :missing; end\nend\n");
    write(
      "app/models/nested/reader.rb",
      `class Nested::Reader < ApplicationRecord
  belongs_to :hub, class_name: '::Hub'
  belongs_to :missing, class_name: '::Missing'
  has_many :missing_many, class_name: '::Missing'
  belongs_to :relative_firm, class_name: 'Firm'
  def check
    hub.ping
    missing.ping
  end
end
`,
    );
    write(
      "app/models/broken.rb",
      'class Broken < ApplicationRecord\n  belongs_to :hub, class_name: "::Hub#{suffix}"\nend\n',
    );
    for (const [owner, param, call] of [
      ["Reader", "firm", "@firm.license_type"],
      ["UserReader", "user", "@user.active?\n    @user.present?"],
      ["MixedReader", "firm", "@firm.license_type"],
    ]) {
      write(
        `app/${owner.toLowerCase()}.rb`,
        `class ${owner}
  include ServiceEntry
  def initialize(${param})
    @${param} = ${param}
  end
  def perform
    ${call}
  end
end
`,
      );
    }
    write(
      "app/seeds.rb",
      `class Seeds
  def perform
    Reader.call(Firm.new)
    Reader.call(Firm.new)
    Reader.call(Firm.new)
    Reader.call(Producer.first.firm)
    Reader.call(unknown)
    UserReader.call(User.new)
    UserReader.call(User.new)
    UserReader.call(User.new)
    UserReader.call(User.new)
    UserReader.call(Producer.first.user)
    UserReader.call(unknown)
    MixedReader.call(Producer.first.firm)
    MixedReader.call(Nested::Reader.first.relative_firm)
    MixedReader.call(unknown)
    Nested::Reader.first.relative_firm.license_type
    item = Crm::ContactImport.new
    item.firm.license_type
    producer = Producer.new
    producer.bare_firm.license_type
  end
end
`,
    );
    harness = await run(corpus, "ruby", null, Number.MAX_SAFE_INTEGER, true, true, {
      timeOnly: true,
      callerParams: true,
      onSite: ({ ctx }) => {
        returns = ctx.structuredReturnTypes ?? {};
        typeSnapshots.push({
          returns: ctx.structuredReturnTypes,
          flat: ctx.functionReturnTypes,
          fields: ctx.classFieldTypes,
          unions: ctx.classFieldUnionTypes,
          ivars: ctx.ivarTypes,
          associations: ctx.associationTypes,
          bindings: ctx.localBindings,
        });
      },
    });
  }, 60_000);
  afterAll(() => {
    rmSync(corpus, { recursive: true, force: true });
  });

  it("A1: a compact owner publishes its rooted association and a subclass inherits its final edge", () => {
    expect(returns["Crm::Import#firm"]).toEqual({ form: "instance", name: "Firm" });
    expect(edgesAt("app/seeds.rb", "item.firm.license_type")).toEqual([["Firm#license_type", "exact", 1]]);
  });
  it("A2: rooted collection macros preserve their element type and has_one stays singular", () => {
    expect(returns["Producer#firms"]).toEqual({ form: "container", element: { form: "instance", name: "Firm" } });
    expect(returns["Producer#users"]).toEqual({ form: "container", element: { form: "instance", name: "User" } });
    expect(returns["Producer#profile"]).toEqual({ form: "instance", name: "Firm" });
  });
  it("A3: an interpolated rooted class_name supplies no type or model reference", () => {
    expect(returns["Broken#hub"]).toBeUndefined();
    expect(
      harness.rows
        .filter((row) => row.relPath === "app/models/broken.rb" && row.callText.includes("class_name"))
        .flatMap((row) => row.runnerEdges),
    ).toEqual([]);
  });
  it("A4: a rooted macro emits its model-constant-ref edge", () => {
    expect(
      harness.rows
        .filter(
          (row) =>
            row.relPath === "app/models/producer.rb" && row.callText === "belongs_to :firm, class_name: '::Firm'",
        )
        .flatMap((row) =>
          row.runnerEdges.map((edge) => [edge.targetRelPath, edge.edgeKind ?? "exact", edge.confidence ?? 1]),
        ),
    ).toContainEqual(["app/models/firm.rb", "exact", 1]);
  });
  it("A5: the bare class_name control retains its final exact edge", () => {
    expect(returns["Producer#bare_firm"]).toEqual({ form: "instance", name: "Firm" });
    expect(edgesAt("app/seeds.rb", "producer.bare_firm.license_type")).toEqual([["Firm#license_type", "exact", 1]]);
  });
  it("B1/B3: absent root declarations publish neither singular nor collection facts or model edges", () => {
    expect(returns["Nested::Reader#missing"]).toBeUndefined();
    expect(returns["Nested::Reader#missing_many"]).toBeUndefined();
    expect(
      harness.rows
        .filter((row) => row.relPath === "app/models/nested/reader.rb" && row.callText.includes("'::Missing'"))
        .flatMap((row) => row.runnerEdges),
    ).toEqual([]);
  });
  it("B2: the rooted association inside Nested reaches the root Hub, despite its nested namesake", () => {
    expect(edgesAt("app/models/nested/reader.rb", "hub.ping")).toEqual([["Hub#ping", "exact", 1]]);
  });
  it("C1: Firm and rooted Firm produce one vote with four typed callers and one untyped caller", () => {
    expect(harness.callerParamEvidence?.["Reader#initialize"]?.firm).toEqual({
      types: [{ form: "instance", name: "Firm" }],
      agreed: { form: "instance", name: "Firm" },
      typedCallers: 4,
      untypedCallers: 1,
    });
    expect(edgesAt("app/reader.rb", "@firm.license_type")).toEqual([["Firm#license_type", "exact", 1]]);
  });
  it("C2: User and rooted User agree with five typed callers and leave no wrong present candidate", () => {
    expect(harness.callerParamEvidence?.["UserReader#initialize"]?.user).toEqual({
      types: [{ form: "instance", name: "User" }],
      agreed: { form: "instance", name: "User" },
      typedCallers: 5,
      untypedCallers: 1,
    });
    expect(edgesAt("app/userreader.rb", "@user.active?")).toEqual([["User#active?", "exact", 1]]);
    expect(edgesAt("app/userreader.rb", "@user.present?")).toEqual([]);
  });
  it("C3: rooted Firm and a relative reference to Nested::Firm remain different declarations", () => {
    const evidence = harness.callerParamEvidence?.["MixedReader#initialize"]?.firm;
    expect(evidence?.types).toEqual(
      expect.arrayContaining([
        { form: "instance", name: "Firm" },
        { form: "instance", name: "Nested::Firm" },
      ]),
    );
    expect(evidence?.agreed).toBeUndefined();
    expect(returns["Nested::Reader#relative_firm"]).toEqual({ form: "instance", name: "Nested::Firm" });
    expect(edgesAt("app/seeds.rb", "Nested::Reader.first.relative_firm.license_type")).toEqual([
      ["Nested::Firm#license_type", "exact", 1],
    ]);
  });
  it("C4: every observed run-state type channel publishes names without a leading root marker", () => {
    const rooted: string[] = [];
    const visit = (value: unknown): void => {
      if (typeof value === "string" && value.startsWith("::")) rooted.push(value);
      else if (Array.isArray(value)) value.forEach(visit);
      else if (value !== null && typeof value === "object") Object.values(value).forEach(visit);
    };
    typeSnapshots.forEach(visit);
    visit(harness.callerParamEvidence);
    expect(rooted).toEqual([]);
  });
});

describe("rooted association literal final receiver flows (M12 M27 M47)", () => {
  let corpus: string;
  let rows: Awaited<ReturnType<typeof run>>["rows"];
  beforeAll(async () => {
    corpus = mkdtempSync(join(tmpdir(), "f1h-rooted-real-sites-"));
    const write = (path: string, code: string) => {
      const full = join(corpus, path);
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, code);
    };
    write(
      "lib/service_entry.rb",
      `module ServiceEntry
  def self.call(*args, **kwargs); new(*args, **kwargs).call; end
  def call; perform; end
end
`,
    );
    write("app/models/firm.rb", "class Firm\n  def site_enabled?; true; end\n  def clients; []; end\nend\n");
    write("app/models/other.rb", "class Other\n  def site_enabled?; false; end\n  def clients; []; end\nend\n");
    write(
      "app/models/nested/firm.rb",
      "class Nested::Firm\n  def site_enabled?; false; end\n  def clients; []; end\nend\n",
    );
    for (const [path, owner] of [
      ["growth_billing/custom_domain", "GrowthBilling::CustomDomain"],
      ["crm/import", "Crm::Import"],
      ["workflow/pipeline", "Workflow::Pipeline"],
    ]) {
      write(
        `app/models/${path}.rb`,
        `class ${owner} < ApplicationRecord\n  belongs_to :firm, class_name: '::Firm'\nend\n`,
      );
    }
    write("app/models/crm/contact_import.rb", "class Crm::ContactImport < Crm::Import\nend\n");
    write(
      "app/helper.rb",
      `module CustomDomainsHelper
  def redirection_works?(custom_domain)
    organization = custom_domain.firm
    organization.site_enabled?
  end
end
`,
    );
    for (const [owner, param] of [
      ["ContactImportProcess", "import"],
      ["StageClientsBatch", "pipeline"],
    ]) {
      write(
        `app/${param}_service.rb`,
        `class ${owner}
  include ServiceEntry
  def initialize(${param}); @${param} = ${param}; end
  def perform
    organization = @${param}.firm
    organization.clients
  end
end
`,
      );
    }
    write(
      "app/entry.rb",
      `class Entry
  include CustomDomainsHelper
  def run
    redirection_works?(GrowthBilling::CustomDomain.new)
    ContactImportProcess.call(Crm::ContactImport.new)
    StageClientsBatch.call(Workflow::Pipeline.new)
  end
end
`,
    );
    ({ rows } = await run(corpus, "ruby", null, Number.MAX_SAFE_INTEGER, true, true, {
      timeOnly: true,
      callerParams: true,
    }));
  }, 60_000);
  afterAll(() => {
    rmSync(corpus, { recursive: true, force: true });
  });
  it.each([
    ["M12", "app/helper.rb", "organization.site_enabled?", "Firm#site_enabled?"],
    ["M27", "app/import_service.rb", "organization.clients", "Firm#clients"],
    ["M47", "app/pipeline_service.rb", "organization.clients", "Firm#clients"],
  ])("%s: a local assigned from the rooted association keeps the final exact edge", (_id, file, call, target) => {
    expect(
      rows
        .filter((row) => row.relPath === file && row.callText === call)
        .flatMap((row) =>
          row.runnerEdges.map((edge) => [edge.targetSymbolId, edge.edgeKind ?? "exact", edge.confidence ?? 1]),
        ),
    ).toEqual([[target, "exact", 1]]);
  });
});

describe("receiver guards narrow only a contained union arm (55cz9)", () => {
  let corpus: string;
  let rows: Awaited<ReturnType<typeof run>>["rows"];
  const edges = (owner: string, ordinal = 0) =>
    rows
      .filter((row) => row.relPath === `app/${owner}.rb` && row.callText === "@actor.assignments")
      .at(ordinal)
      ?.runnerEdges.map((edge) => [edge.targetSymbolId, edge.edgeKind ?? "exact", edge.confidence ?? 1]);
  beforeAll(async () => {
    corpus = mkdtempSync(join(tmpdir(), "f1h-receiver-guards-"));
    const write = (path: string, code: string) => {
      const full = join(corpus, path);
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, code);
    };
    write(
      "lib/service_entry.rb",
      `module ServiceEntry
  def self.call(*args, **kwargs); new(*args, **kwargs).call; end
  def call; perform; end
end
`,
    );
    for (const owner of ["Owner", "Employee", "Outsider"]) {
      write(`app/models/${owner.toLowerCase()}.rb`, `class ${owner}\n  def assignments; []; end\nend\n`);
    }
    write("app/models/supervisor.rb", "class Supervisor < Owner\n  def assignments; []; end\nend\n");
    write("app/models/nested/employee.rb", "module Nested; class Employee; def assignments; []; end; end; end\n");
    const bodies: Record<string, string> = {
      "Nested::CompactReader": "return [] unless @actor.is_a?(Employee)\n    @actor.assignments",
      Guarded: "return [] unless @actor.is_a?(Employee)\n    @actor.assignments",
      SuperclassReader: "return [] unless @actor.is_a?(Owner)\n    @actor.assignments",
      LoopReader:
        "return [] unless @actor.is_a?(Employee)\n    while pending?\n      @actor.assignments\n      @actor = next_actor\n    end",
      ForReader: "return [] unless @actor.is_a?(Employee)\n    for @actor in people\n      @actor.assignments\n    end",
      Uncontained: "return [] unless @actor.is_a?(Outsider)\n    @actor.assignments",
      OtherReceiver: "return [] unless @other.is_a?(Employee)\n    @actor.assignments",
      Positive: "if @actor.is_a?(Employee)\n      @actor.assignments\n    end\n    @actor.assignments",
      ElseReader: "if @actor.is_a?(Employee)\n      nil\n    else\n      @actor.assignments\n    end",
      Reassigned: "return [] unless @actor.is_a?(Employee)\n    @actor = Owner.new\n    @actor.assignments",
    };
    for (const [owner, body] of Object.entries(bodies)) {
      write(
        `app/${owner.toLowerCase()}.rb`,
        `class ${owner}
  include ServiceEntry
  def initialize(actor)
    @actor = actor
  end
  def perform
    ${body}
  end
end
`,
      );
    }
    write(
      "app/local_reader.rb",
      `class LocalReader
  def perform(actor)
    return unless actor.is_a?(Employee)
    actor.assignments
  end
end
`,
    );
    write(
      "app/seeds.rb",
      `class Seeds\n  def perform\n${Object.keys(bodies)
        .flatMap((owner) => [`    ${owner}.call(Owner.new)`, `    ${owner}.call(Employee.new)`])
        .join(
          "\n",
        )}\n    SuperclassReader.call(Supervisor.new)\n    LocalReader.new.perform(Owner.new)\n    LocalReader.new.perform(Employee.new)\n  end\nend\n`,
    );
    ({ rows } = await run(corpus, "ruby", null, Number.MAX_SAFE_INTEGER, true, true, {
      timeOnly: true,
      callerParams: true,
    }));
  }, 60_000);
  afterAll(() => {
    rmSync(corpus, { recursive: true, force: true });
  });
  it("a superclass guard keeps a contained subclass override", () => {
    expect(edges("superclassreader")).toEqual(
      expect.arrayContaining([
        ["Owner#assignments", "cone", 0.5],
        ["Supervisor#assignments", "cone", 0.5],
      ]),
    );
    expect(edges("superclassreader")).toHaveLength(2);
  });
  it.each(["loopreader", "forreader"])("a guard outside %s does not survive repeated receiver writes", (owner) => {
    expect(edges(owner)).toEqual(
      expect.arrayContaining([
        ["Owner#assignments", "cone", 0.5],
        ["Employee#assignments", "cone", 0.5],
      ]),
    );
    expect(edges(owner)).toHaveLength(2);
  });
  it("a compact owner does not open its containing namespace for a guard", () => {
    expect(edges("nested::compactreader")).toEqual([["Employee#assignments", "exact", 1]]);
  });
  it("G1: return unless is_a? leaves Employee#assignments alone, never Owner#assignments", () => {
    expect(edges("guarded")).toEqual([["Employee#assignments", "exact", 1]]);
  });
  it("G1 block form: the positive if body sees Employee alone", () => {
    expect(edges("positive")).toEqual([["Employee#assignments", "exact", 1]]);
  });
  it("G2: a guard naming a type outside the union does not narrow", () => {
    expect(edges("uncontained")).toEqual(
      expect.arrayContaining([
        ["Owner#assignments", "cone", 0.5],
        ["Employee#assignments", "cone", 0.5],
      ]),
    );
    expect(edges("uncontained")).toHaveLength(2);
  });
  it("G3: a guard on another receiver does not narrow actor", () => {
    expect(edges("otherreceiver")).toEqual(
      expect.arrayContaining([
        ["Owner#assignments", "cone", 0.5],
        ["Employee#assignments", "cone", 0.5],
      ]),
    );
    expect(edges("otherreceiver")).toHaveLength(2);
  });
  it("the positive guard does not escape its block or enter its else branch", () => {
    for (const found of [edges("positive", 1), edges("elsereader")]) {
      expect(found).toEqual(
        expect.arrayContaining([
          ["Owner#assignments", "cone", 0.5],
          ["Employee#assignments", "cone", 0.5],
        ]),
      );
      expect(found).toHaveLength(2);
    }
  });
  it("a reassignment invalidates an earlier receiver guard", () => {
    expect(edges("reassigned")).toEqual([["Owner#assignments", "exact", 1]]);
  });
  it("a local parameter union obeys the same early-return guard", () => {
    expect(
      rows
        .find((row) => row.relPath === "app/local_reader.rb" && row.callText === "actor.assignments")
        ?.runnerEdges.map((edge) => [edge.targetSymbolId, edge.edgeKind ?? "exact", edge.confidence ?? 1]),
    ).toEqual([["Employee#assignments", "exact", 1]]);
  });
});

describe("explicit association scope does not rewrite inferred model stubs (nlgnr)", () => {
  it("keeps the exact user chain beside a namespaced maintenance stub", async () => {
    const corpus = mkdtempSync(join(tmpdir(), "f1h-maintenance-stub-"));
    try {
      writeFileSync(
        join(corpus, "fixture.rb"),
        `class User
  def setting_default_privacy; :public; end
end
class Other
  def setting_default_privacy; :other; end
end
class Account < ApplicationRecord
  has_one :user
end
module Maintenance
  class User < ApplicationRecord; end
  class Account < ApplicationRecord
    has_one :user
  end
end
class CredentialsController
  def update
    @account.user.setting_default_privacy
  end
end
`,
      );
      const result = await run(corpus, "ruby", null, Number.MAX_SAFE_INTEGER, true, true, {
        timeOnly: true,
        callerParams: true,
      });
      expect(
        result.rows
          .filter((row) => row.callText === "@account.user.setting_default_privacy")
          .flatMap((row) =>
            row.runnerEdges.map((edge) => [edge.targetSymbolId, edge.edgeKind ?? "exact", edge.confidence ?? 1]),
          ),
      ).toEqual([["User#setting_default_privacy", "exact", 1]]);
    } finally {
      rmSync(corpus, { recursive: true, force: true });
    }
  });
});

describe("guard invalidation follows Ruby execution order (55cz9)", () => {
  it.each([
    ["for target after loop", "for @actor in people; end\n    @actor.assignments", false],
    ["modifier condition before body", "@actor.assignments if (@actor = next_actor)", false],
    ["another receiver for target", "for @other in people; end\n    @actor.assignments", true],
  ])("%s invalidates an earlier is_a? guard", async (_name, body, narrowed) => {
    const corpus = mkdtempSync(join(tmpdir(), "f1h-guard-write-"));
    try {
      writeFileSync(
        join(corpus, "fixture.rb"),
        `class Owner; def assignments; []; end; end
class Employee; def assignments; []; end; end
class Reader
  def initialize(actor); @actor = actor; end
  def run
    return unless @actor.is_a?(Employee)
    ${body}
  end
end
class Seeds
  def run
    Reader.new(Owner.new)
    Reader.new(Employee.new)
  end
end
`,
      );
      const result = await run(corpus, "ruby", null, Number.MAX_SAFE_INTEGER, true, true, {
        timeOnly: true,
        callerParams: true,
      });
      const edges = result.rows
        .filter((row) => row.callText === "@actor.assignments")
        .flatMap((row) =>
          row.runnerEdges.map((edge) => [edge.targetSymbolId, edge.edgeKind ?? "exact", edge.confidence ?? 1]),
        );
      if (narrowed) expect(edges).toEqual([["Employee#assignments", "exact", 1]]);
      else {
        expect(edges).toEqual(
          expect.arrayContaining([
            ["Owner#assignments", "cone", 0.5],
            ["Employee#assignments", "cone", 0.5],
          ]),
        );
        expect(edges).toHaveLength(2);
      }
    } finally {
      rmSync(corpus, { recursive: true, force: true });
    }
  });
});

it("a modifier body guard does not narrow its earlier condition (55cz9)", async () => {
  const corpus = mkdtempSync(join(tmpdir(), "f1h-guard-condition-"));
  try {
    writeFileSync(
      join(corpus, "fixture.rb"),
      `class Owner; def assignments; []; end; end
class Employee; def assignments; []; end; end
class Reader
  def initialize(actor); @actor = actor; end
  def run
    return unless @actor.is_a?(Employee) if @actor.assignments
  end
end
class Seeds
  def run
    Reader.new(Owner.new)
    Reader.new(Employee.new)
  end
end
`,
    );
    const result = await run(corpus, "ruby", null, Number.MAX_SAFE_INTEGER, true, true, {
      timeOnly: true,
      callerParams: true,
    });
    const edges = result.rows
      .filter((row) => row.callText === "@actor.assignments")
      .flatMap((row) =>
        row.runnerEdges.map((edge) => [edge.targetSymbolId, edge.edgeKind ?? "exact", edge.confidence ?? 1]),
      );
    expect(edges).toEqual(
      expect.arrayContaining([
        ["Owner#assignments", "cone", 0.5],
        ["Employee#assignments", "cone", 0.5],
      ]),
    );
    expect(edges).toHaveLength(2);
  } finally {
    rmSync(corpus, { recursive: true, force: true });
  }
});

describe("inferred parameter bounds do not invent subtype votes (58rsl)", () => {
  const source = `module Family
  def predicate; true; end
end
class First
  include Family
  def label; :first; end
end
class Second
  include Family
  def label; :second; end
end
class Unique
  include Family
  def wrapper; []; end
end
class Empty; end
class Feed
  # @return [Family]
  def broad; nil; end
  def seeds
    inferred(broad)
    unique(broad)
    common(broad)
    declared(broad)
    union(First.new)
    union(Second.new)
    union_miss(broad)
    union_miss(Empty.new)
  end
  def inferred(actor); actor.label; end
  def unique(actor); actor.wrapper; end
  def common(actor); actor.predicate; end
  # @param actor [Family]
  def declared(actor); actor.label; end
  def union(actor); actor.label; end
  def union_miss(actor); actor.label; end
end
`;
  it.each([
    ["an inferred union miss does not invent descendant arms", "def union_miss", []],
    [
      "an inferred module bound retains all possible includer declarations",
      "def inferred",
      [
        ["First#label", "cone", 0.5],
        ["Second#label", "cone", 0.5],
      ],
    ],
    ["a unique instance wrapper survives the inferred bound", "def unique", [["Unique#wrapper", "cone", 1]]],
    ["a common declared member remains exact", "def common", [["Family#predicate", "exact", 1]]],
    [
      "an explicit YARD bound retains its polymorphic cone",
      "def declared",
      [
        ["First#label", "cone", 0.5],
        ["Second#label", "cone", 0.5],
      ],
    ],
    [
      "an observed union retains both explicit arms",
      "def union",
      [
        ["First#label", "cone", 0.5],
        ["Second#label", "cone", 0.5],
      ],
    ],
  ])("%s", async (_name, marker, expected) => {
    const corpus = mkdtempSync(join(tmpdir(), "f1h-inferred-bound-"));
    try {
      writeFileSync(join(corpus, "fixture.rb"), source);
      const result = await run(corpus, "ruby", null, Number.MAX_SAFE_INTEGER, true, true, {
        timeOnly: true,
        callerParams: true,
      });
      const line = source.split("\n").findIndex((text) => text.includes(marker)) + 1;
      const rows = result.rows.filter((row) => row.startLine === line && row.callText.startsWith("actor."));
      expect(rows).toHaveLength(1);
      expect(
        rows.flatMap((row) =>
          row.runnerEdges.map((edge) => [edge.targetSymbolId, edge.edgeKind ?? "exact", edge.confidence ?? 1]),
        ),
      ).toEqual(expected);
      if ((expected as unknown[]).length === 0) expect(rows[0].runnerAnswer).toBeNull();
    } finally {
      rmSync(corpus, { recursive: true, force: true });
    }
  });
});

// F2 / bd tea-rags-mcp-7xxqd: the class memoized reader's constructor is external.
describe("codegraph-chain-tally external class reader assignment (7xxqd)", () => {
  let corpus: string;
  beforeAll(() => {
    corpus = mkdtempSync(join(tmpdir(), "chain-tally-external-reader-"));
    writeFileSync(
      join(corpus, "reader.rb"),
      `
module Region
  class Adapter
    class << self
      def reader
        @reader ||= load_reader
      end
      def reset_reader!
        @reader = nil
      end
      private
      def load_reader
        return nil unless configured?
        Vendor::Database.new(path)
      rescue StandardError
        nil
      end
    end
    def lookup(address)
      reader = self.class.reader
      return nil unless reader
      reader.get(address)
    end
  end
end
class Extractor
  def get(address); address; end
end
class Gateway
  def self.get(address); address; end
end
class UnknownConsumer
  def lookup(reader, address)
    reader.get(address)
  end
end
`,
    );
  });
  afterAll(() => {
    rmSync(corpus, { recursive: true, force: true });
  });

  it("self.class.reader through a resettable memoized constructor has no in-project get edge", async () => {
    const harness = await run(corpus, "ruby", null, Number.MAX_SAFE_INTEGER, true, true, {
      timeOnly: true,
      callerParams: true,
    });
    const rows = harness.rows.filter((row) => row.callText === "reader.get(address)");
    expect(rows).toHaveLength(2);
    expect(rows[0].runnerEdges).toEqual([]);
    expect(
      rows[1].runnerEdges?.map((edge) => ({
        kind: edge.edgeKind,
        target: edge.targetSymbolId,
        confidence: edge.confidence,
      })),
    ).toEqual([
      { kind: "dynamic", target: "Extractor#get", confidence: 0.25 },
      { kind: "dynamic", target: "Gateway.get", confidence: 0.25 },
    ]);
  }, 60_000);
});

describe("codegraph-chain-tally singleton reader boundaries (7xxqd)", () => {
  it.each([
    ["project constructor", "", true],
    ["non-nil reassignment", "def replace; @reader = arbitrary; end", false],
    ["duplicate sibling", "def load_reader; arbitrary; end", false],
  ] as const)(
    "keeps %s reachable",
    async (_name, extra, declared) => {
      const corpus = mkdtempSync(join(tmpdir(), "chain-tally-reader-boundary-"));
      try {
        writeFileSync(
          join(corpus, "fixture.rb"),
          `
class Adapter
  class << self
    def reader; @reader ||= load_reader; end
    def load_reader; Vendor::Database.new; end
    ${extra}
  end
  def lookup(address)
    reader = self.class.reader
    reader.get(address)
  end
end
${declared ? "class Vendor::Database; def get(address); address; end; end" : "class Extractor; def get(address); address; end; end"}
class Gateway; def self.get(address); address; end; end
`,
        );
        const harness = await run(corpus, "ruby", null, Number.MAX_SAFE_INTEGER, true, true, {
          timeOnly: true,
          callerParams: true,
        });
        const row = harness.rows.find((candidate) => candidate.callText === "reader.get(address)");
        expect(row).toBeDefined();
        const edges = row!.runnerEdges.map((edge) => ({
          kind: edge.edgeKind ?? "exact",
          target: edge.targetSymbolId,
          confidence: edge.confidence ?? 1,
        }));
        expect(edges).toEqual(
          declared
            ? [{ kind: "exact", target: "Vendor::Database#get", confidence: 1 }]
            : [
                { kind: "dynamic", target: "Extractor#get", confidence: 0.25 },
                { kind: "dynamic", target: "Gateway.get", confidence: 0.25 },
              ],
        );
      } finally {
        rmSync(corpus, { recursive: true, force: true });
      }
    },
    60_000,
  );
});

describe("declared bare receiver families retain inherited instance readers (yeaf0)", () => {
  it.each([
    [
      "planned payment reminder",
      "reminder = planned_payment.reminder",
      "reminder.finished?",
      "Readers::ReminderBase#finished?",
    ],
    [
      "subscription contract data",
      "subscription = Interface.firm_subscription.data",
      "subscription&.purchased_licenses_count",
      "Readers::DataBase#purchased_licenses_count",
    ],
    [
      "token access reader",
      "token = Interface.create_token_session",
      "token.access_token",
      "Readers::TokenBase#access_token",
    ],
    [
      "token refresh reader",
      "token = Interface.create_token_session",
      "token.refresh_token",
      "Readers::TokenBase#refresh_token",
    ],
    [
      "manual action workflow",
      "async_workflow = manual_automatching_action.async_operation",
      "async_workflow.in_progress?",
      "Readers::AsyncOperation#in_progress?",
    ],
    [
      "suggest action workflow",
      "async_workflow = document_checklist.suggest_items_ai_action.async_operation",
      "async_workflow.in_progress?",
      "Readers::AsyncOperation#in_progress?",
    ],
  ])(
    "%s excludes unrelated and class-side namesakes",
    async (_name, assignment, expression, target) => {
      const corpus = mkdtempSync(join(tmpdir(), "chain-tally-declared-family-"));
      try {
        writeFileSync(
          join(corpus, "fixture.rb"),
          `
module Interface
  # @return [Result]
  def self.firm_subscription; opaque; end
  # @return [Result]
  def self.create_token_session; opaque; end
end
class FlatReaders
  # @return [Reminder]
  def reminder; opaque; end
  # @return [Data]
  def data; opaque; end
  # @return [AsyncOperation]
  def async_operation; opaque; end
end
module Readers
  class ReminderBase
    def finished?; true; end
  end
  class Reminder < ReminderBase; end
  class DataBase
    def purchased_licenses_count; 1; end
  end
  class TokenBase
    def access_token; "a"; end
    def refresh_token; "r"; end
  end
  class Result < TokenBase
    class Data < DataBase; end
    class Nested
      def access_token; "wrong nested owner"; end
    end
    def self.access_token; "class only"; end
    def self.refresh_token; "class only"; end
  end
  class AsyncOperation
    def in_progress?; true; end
    def self.in_progress?; false; end
  end
end
class Noise
  def finished?; false; end
  def purchased_licenses_count; 2; end
  def access_token; "wrong"; end
  def refresh_token; "wrong"; end
  def in_progress?; false; end
end
class Consumer
  def run(planned_payment, manual_automatching_action, document_checklist, unknown)
    ${assignment}
    ${expression}
    unknown.access_token
  end
end
`,
        );
        const harness = await run(corpus, "ruby", null, Number.MAX_SAFE_INTEGER, true, true, {
          timeOnly: true,
          callerParams: true,
        });
        const row = harness.rows.find((candidate) => candidate.callText === expression);
        expect(row).toBeDefined();
        expect(
          row!.runnerEdges.map((edge) => ({
            kind: edge.edgeKind ?? "exact",
            target: edge.targetSymbolId,
            confidence: edge.confidence ?? 1,
          })),
        ).toEqual([{ kind: "dynamic", target, confidence: 1 }]);
        const untyped = harness.rows.find((candidate) => candidate.callText === "unknown.access_token");
        expect(
          untyped!.runnerEdges
            .map((edge) => ({ kind: edge.edgeKind, target: edge.targetSymbolId, confidence: edge.confidence }))
            .sort((a, b) => a.target!.localeCompare(b.target!)),
        ).toEqual(
          [
            "Noise#access_token",
            "Readers::Result.access_token",
            "Readers::Result::Nested#access_token",
            "Readers::TokenBase#access_token",
          ]
            .sort((a, b) => a.localeCompare(b))
            .map((target) => ({ kind: "dynamic", target, confidence: 0.125 })),
        );
      } finally {
        rmSync(corpus, { recursive: true, force: true });
      }
    },
    60_000,
  );
});

describe("persisted closure edges (k6shc follow-up)", () => {
  // `local?` needs more definers than the dynamic fan-out cap (floor 16, p99 of
  // defs per name — the filler keeps p99 at 1), so the site reaches the closure.
  const MODELS = [
    "class Photo\n  def local?; true; end\n  def file; 1; end\nend",
    "class Note\n  def local?; false; end\n  def body; 2; end\nend",
    ...Array.from({ length: 20 }, (_, i) => `class Extra${i}\n  def local?; nil; end\nend`),
    `class Filler\n${Array.from({ length: 200 }, (_, i) => `  def filler_${i}; end`).join("\n")}\nend`,
  ].join("\n");

  async function closureRows(source: string) {
    const corpus = mkdtempSync(join(tmpdir(), "chain-tally-closure-"));
    try {
      writeFileSync(join(corpus, "models.rb"), MODELS);
      writeFileSync(join(corpus, "viewer.rb"), source);
      const harness = await run(corpus, "ruby", null, Number.MAX_SAFE_INTEGER, true, true, {
        timeOnly: true,
        persisted: true,
        edgeDump: true,
      });
      return (harness.edgeDump ?? [])
        .filter((row) => row.edgeKind === "closure")
        .map((row) => ({ line: row.line, callText: row.callText, target: row.targetSymbolId }));
    } finally {
      rmSync(corpus, { recursive: true, force: true });
    }
  }

  function lineOf(source: string, marker: string): number {
    return source.split("\n").findIndex((text) => text.includes(marker)) + 1;
  }

  it("dumps a closure edge at its own site when an earlier method holds the same call text", async () => {
    const source = `class Viewer
  def plain
    object.local? # plain
  end

  def constrained
    object.file
    object.local? # constrained
  end
end
`;
    expect(await closureRows(source)).toEqual([
      { line: lineOf(source, "# constrained"), callText: "object.local?", target: "Photo#local?" },
    ]);
  }, 60_000);

  it("does not narrow a receiver its method type-tests against a class", async () => {
    const source = `class Gate
  def show
    case resource
    when Photo
      resource.file
    when Note
      resource.local?
    end
  end

  def check
    note = object.is_a?(Note)
    object.file
    object.local?
    note
  end

  def control
    object.file
    object.local?
  end
end
`;
    expect(await closureRows(source)).toEqual([
      { line: lineOf(source, "def control") + 2, callText: "object.local?", target: "Photo#local?" },
    ]);
  }, 60_000);
});
