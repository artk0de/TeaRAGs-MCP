/**
 * Offline replay gate for the member surface (bd tea-rags-mcp-bwilt.2.8): over
 * a fixture git history, the tree-sitter oracle (member set, member headers,
 * residual text, comments excluded) against the surface hash, counted into a
 * confusion matrix per type kind, with the old body hash beside it.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  oracleSurfaceOf,
  replayDocSurface,
  typeKeysOfTree,
  type DocSurfaceReplayReport,
} from "../../scripts/doc-surface-replay.js";
import { LanguageFactory } from "../../src/core/domains/language/index.js";
import { collectSymbols } from "../../src/core/domains/language/kernel/collect-symbols.js";
import { DefaultSymbolIdComposer } from "../../src/core/domains/language/kernel/symbol-id.js";

const TMP_BASE = realpathSync(tmpdir());

const deps = {
  languageFactory: await LanguageFactory.preloaded(),
  collectSymbols,
  composer: new DefaultSymbolIdComposer(),
};

function gitIn(cwd: string, args: string[]): string {
  if (!resolve(cwd).startsWith(TMP_BASE + sep)) {
    throw new Error(`doc-surface-replay.test: refusing git "${args[0]}" in non-temp cwd: ${cwd}`);
  }
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "t@example.com",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "t@example.com",
    },
  });
}

function commit(dir: string, text: string, message: string): void {
  writeFileSync(join(dir, "src", "svc.ts"), text);
  gitIn(dir, ["add", "-A"]);
  gitIn(dir, ["commit", "-q", "-m", message]);
}

const version = (fooSignature: string, fooBody: string, shapeExtra: string, comment: string): string =>
  [
    "export class Svc {",
    `  ${comment}`,
    `  ${fooSignature} {`,
    `    ${fooBody}`,
    "  }",
    "}",
    "",
    "export interface Shape {",
    "  a: string;",
    ...(shapeExtra === "" ? [] : [`  ${shapeExtra}`]),
    "}",
    "",
  ].join("\n");

describe("replayDocSurface", () => {
  let repo: string;
  let report: DocSurfaceReplayReport;

  beforeAll(() => {
    repo = mkdtempSync(join(TMP_BASE, "doc-surface-replay-"));
    gitIn(repo, ["init", "-q"]);
    mkdirSync(join(repo, "src"));
    commit(repo, version("foo(a: string): void", "return;", "", "// note"), "seed");
    // 1 → 2: body-only edit — the body hash moves, the surface and the oracle do not.
    commit(repo, version("foo(a: string): void", "console.log(a);", "", "// note"), "body");
    // 2 → 3: signature edit — oracle and surface both see it on Svc.
    commit(repo, version("foo(a: number): void", "console.log(a);", "", "// note"), "signature");
    // 3 → 4: a property added to Shape — oracle and surface see it on Shape.
    commit(repo, version("foo(a: number): void", "console.log(a);", "b: number;", "// note"), "property");
    // 4 → 5: a comment between members — the surface moves, the oracle excludes comments.
    commit(repo, version("foo(a: number): void", "console.log(a);", "b: number;", "// renamed note"), "comment");
    report = replayDocSurface({
      repoRoot: repo,
      keys: [
        { relPath: "src/svc.ts", symbolId: "Svc" },
        { relPath: "src/svc.ts", symbolId: "Shape" },
      ],
      commits: 50,
      deps,
    });
  });

  afterAll(() => {
    rmSync(repo, { recursive: true, force: true });
  });

  it("counts the class confusion matrix over consecutive file versions", () => {
    expect(report.byKind.class).toMatchObject({
      pairs: 4,
      oracleAndSurface: 1,
      oracleOnly: 0,
      surfaceOnly: 1,
      neither: 2,
      bodyMoved: 3,
      bodyMovedSurfaceStill: 1,
    });
  });

  it("counts the interface confusion matrix", () => {
    expect(report.byKind.interface).toMatchObject({
      pairs: 4,
      oracleAndSurface: 1,
      oracleOnly: 0,
      surfaceOnly: 0,
      neither: 3,
      bodyMoved: 1,
      bodyMovedSurfaceStill: 0,
    });
  });

  it("reports recall 1 and precision over the oracle positives, with no misses", () => {
    expect(report.totals.recall).toBe(1);
    expect(report.totals.precision).toBeCloseTo(2 / 3);
    expect(report.misses).toEqual([]);
  });
});

describe("oracleSurfaceOf", () => {
  const relPath = "src/svc.ts";
  const oracle = (text: string, symbolId: string): string[] | undefined =>
    oracleSurfaceOf(deps, relPath, text, symbolId)?.lines;

  it("keeps a body edit out and a header edit in", () => {
    const base = "class A {\n  f(x: number) {\n    return 1;\n  }\n}\n";
    const body = "class A {\n  f(x: number) {\n    return 2;\n  }\n}\n";
    const header = "class A {\n  f(x: string) {\n    return 1;\n  }\n}\n";
    expect(oracle(body, "A")).toEqual(oracle(base, "A"));
    expect(oracle(header, "A")).not.toEqual(oracle(base, "A"));
  });

  it("strips an arrow-function field body but keeps its parameters", () => {
    const base = "class A {\n  h = (a: number) => a + 1;\n}\n";
    expect(oracle("class A {\n  h = (a: number) => a + 2;\n}\n", "A")).toEqual(oracle(base, "A"));
    expect(oracle("class A {\n  h = (a: string) => a + 1;\n}\n", "A")).not.toEqual(oracle(base, "A"));
  });

  it("sees a member added or removed", () => {
    const base = "class A {\n  f() {}\n}\n";
    expect(oracle("class A {\n  f() {}\n  g() {}\n}\n", "A")).not.toEqual(oracle(base, "A"));
  });

  it("answers undefined for a symbol with no type-kind definition", () => {
    expect(oracle("function f() {}\n", "f")).toBeUndefined();
  });
});

describe("oracleSurfaceOf — an empty Ruby body has no body field", () => {
  const rubyOracle = (text: string): string[] | undefined => oracleSurfaceOf(deps, "src/svc.rb", text, "Svc")?.lines;

  it("ignores `class Base; end` against `class Base` + newline + `end`", () => {
    const inline = "class Svc\n  class Base; end\n  def keep(a)\n    a\n  end\nend\n";
    const multiline = "class Svc\n  class Base\n  end\n  def keep(a)\n    a\n  end\nend\n";
    expect(rubyOracle(multiline)).toEqual(rubyOracle(inline));
  });

  it("ignores `def close` + newline + `end` against `def close; end`", () => {
    const multiline = "class Svc\n  def close\n  end\nend\n";
    const inline = "class Svc\n  def close; end\nend\n";
    expect(rubyOracle(inline)).toEqual(rubyOracle(multiline));
  });

  it("ignores an empty method gaining a body line", () => {
    const empty = "class Svc\n  def title\n  end\nend\n";
    const filled = "class Svc\n  def title\n    @title\n  end\nend\n";
    expect(rubyOracle(filled)).toEqual(rubyOracle(empty));
  });

  it("sees a parameter added to an empty method", () => {
    const base = "class Svc\n  def close; end\nend\n";
    const changed = "class Svc\n  def close(x); end\nend\n";
    expect(rubyOracle(changed)).not.toEqual(rubyOracle(base));
  });

  it("sees a new empty method added to the class", () => {
    const base = "class Svc\n  def close; end\nend\n";
    const added = "class Svc\n  def close; end\n  def extra; end\nend\n";
    expect(rubyOracle(added)).not.toEqual(rubyOracle(base));
  });
});

describe("typeKeysOfTree", () => {
  it("lists every type-kind definition of the tracked code files", () => {
    const repo = mkdtempSync(join(TMP_BASE, "doc-surface-keys-"));
    try {
      gitIn(repo, ["init", "-q"]);
      mkdirSync(join(repo, "src"));
      writeFileSync(
        join(repo, "src", "a.ts"),
        "export class A {}\nexport function f() {}\nexport interface I {\n  a: 1;\n}\n",
      );
      writeFileSync(join(repo, "README.md"), "# readme\n");
      gitIn(repo, ["add", "-A"]);
      gitIn(repo, ["commit", "-q", "-m", "seed"]);
      expect(typeKeysOfTree(repo, deps).map((key) => key.symbolId)).toEqual(["A", "I"]);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });
});

describe("doc-surface-replay CLI exit codes", () => {
  const script = resolve(import.meta.dirname, "../../scripts/doc-surface-replay.ts");
  const runCli = (repoPath: string): { status: number | null; stderr: string; stdout: string } => {
    const run = spawnSync("npx", ["tsx", script, "--repo", repoPath, "--json"], { encoding: "utf8" });
    return { status: run.status, stderr: run.stderr, stdout: run.stdout };
  };
  const seedRepo = (prefix: string): string => {
    const dir = mkdtempSync(join(TMP_BASE, prefix));
    gitIn(dir, ["init", "-q"]);
    mkdirSync(join(dir, "src"));
    return dir;
  };
  const cleanup: string[] = [];
  afterAll(() => {
    for (const dir of cleanup) rmSync(dir, { recursive: true, force: true });
  });

  it("exits 2 with a message on a shallow clone", () => {
    const origin = seedRepo("doc-surface-origin-");
    cleanup.push(origin);
    commit(origin, version("foo(a: string): void", "return;", "", "// note"), "seed");
    commit(origin, version("foo(a: number): void", "return;", "", "// note"), "signature");
    const clone = mkdtempSync(join(TMP_BASE, "doc-surface-shallow-"));
    cleanup.push(clone);
    gitIn(clone, ["clone", "-q", "--depth", "1", `file://${origin}`, "."]);
    const run = runCli(clone);
    expect(run.status).toBe(2);
    expect(run.stderr).toContain("is a shallow clone (no history to replay); unshallow it or pick another checkout");
  }, 60_000);

  it("exits 3 with a message when the type files have a single commit", () => {
    const repo = seedRepo("doc-surface-single-");
    cleanup.push(repo);
    commit(repo, version("foo(a: string): void", "return;", "", "// note"), "seed");
    const run = runCli(repo);
    expect(run.status).toBe(3);
    expect(run.stderr).toContain("doc-surface-replay: nothing measured (0 pairs)");
    expect(JSON.parse(run.stdout).totals.pairs).toBe(0);
  }, 60_000);

  it("exits 0 with recall 1 on a fixture with history", () => {
    const repo = seedRepo("doc-surface-ok-");
    cleanup.push(repo);
    commit(repo, version("foo(a: string): void", "return;", "", "// note"), "seed");
    commit(repo, version("foo(a: number): void", "return;", "", "// note"), "signature");
    commit(repo, version("foo(a: number): void", "return;", "b: number;", "// note"), "property");
    const run = runCli(repo);
    expect(run.status).toBe(0);
    expect(JSON.parse(run.stdout).totals.recall).toBe(1);
  }, 60_000);
});
