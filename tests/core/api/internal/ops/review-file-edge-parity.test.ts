/**
 * A review draws the file edges an index run draws (bd tea-rags-mcp-d9z2r): each
 * case indexes the base tree for real, edits it, reviews the diff against the
 * stored rows, and compares with a fresh index of the edited tree.
 */

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it, vi } from "vitest";

import { DuckDbGraphClient } from "../../../../../src/core/adapters/duckdb/client.js";
import { readManifestFiles } from "../../../../../src/core/adapters/filesystem/dependency-manifests.js";
import { readReviewChangeEdges } from "../../../../../src/core/api/internal/ops/review-sections/architecture-section.js";
import {
  isCodegraphPath,
  readIndexedSymbolRows,
  withFileEdgePass1Rows,
} from "../../../../../src/core/api/internal/ops/review-symbol-table.js";
import {
  collectSymbols,
  DefaultSymbolIdComposer,
  LanguageFactory,
} from "../../../../../src/core/domains/language/index.js";
import { runMigrations } from "../../../../../src/core/domains/maintenance/migration/database/runner.js";
import {
  CodegraphEnrichmentProvider,
  InMemoryGlobalSymbolTable,
} from "../../../../../src/core/domains/trajectory/codegraph/symbols/index.js";

const MIGRATIONS = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../../../src/core/domains/maintenance/migration/database/migrations",
);

type Tree = Record<string, string>;
/** A path set to `null` is deleted by the change. */
type Change = Record<string, string | null>;

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const newFactory = async (): Promise<LanguageFactory> =>
  LanguageFactory.preloaded({ manifestFilesReader: readManifestFiles });
/** One process: every review and index run of this file resolves through it unless a case makes its own. */
const sharedFactory = await newFactory();

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  cleanups.push(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

function write(root: string, change: Change): void {
  for (const [relPath, text] of Object.entries(change)) {
    const absolute = join(root, relPath);
    if (text === null) {
      rmSync(absolute);
      continue;
    }
    mkdirSync(dirname(absolute), { recursive: true });
    writeFileSync(absolute, text);
  }
}

function git(root: string, ...args: string[]): string {
  return execFileSync("git", ["-c", "user.name=fixture", "-c", "user.email=fixture@example.com", ...args], {
    cwd: root,
    encoding: "utf8",
  }).trim();
}

async function indexTree(root: string, tree: Tree): Promise<DuckDbGraphClient> {
  const client = new DuckDbGraphClient({ path: join(tempDir("review-parity-db-"), "g.duckdb") });
  await client.init();
  cleanups.push(async () => client.close());
  await runMigrations(client, MIGRATIONS);
  const provider = new CodegraphEnrichmentProvider({
    graphDb: client,
    symbolTable: new InMemoryGlobalSymbolTable(),
    languageFactory: await newFactory(),
    composer: new DefaultSymbolIdComposer(),
    collectSymbols,
  });
  await provider.streamFileBatch(root, Object.keys(tree).filter(isCodegraphPath));
  await provider.finalizeSignals(root);
  return client;
}

async function indexedTargets(client: DuckDbGraphClient, source: string): Promise<string[]> {
  const rows = await client.queryAll<{ source_rel_path: string; target_rel_path: string }>(
    "SELECT source_rel_path, target_rel_path FROM cg_symbols_edges_file",
  );
  return rows
    .filter((row) => row.source_rel_path === source)
    .map((row) => row.target_rel_path)
    .sort();
}

interface ReviewedTree {
  root: string;
  baseIndex: DuckDbGraphClient;
  mergeBase: string;
}

async function indexedBase(base: Tree): Promise<ReviewedTree> {
  const root = tempDir("review-parity-");
  write(root, base);
  git(root, "init", "-q");
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "base");
  return { root, mergeBase: git(root, "rev-parse", "HEAD"), baseIndex: await indexTree(root, base) };
}

async function review(reviewed: ReviewedTree, changed: readonly string[], languageFactory = sharedFactory) {
  const deleted = new Set(git(reviewed.root, "ls-files", "--deleted").split("\n"));
  const rows = await withFileEdgePass1Rows(
    await readIndexedSymbolRows(reviewed.baseIndex),
    reviewed.baseIndex,
    changed,
  );
  return readReviewChangeEdges(
    {
      workTree: reviewed.root,
      mergeBase: reviewed.mergeBase,
      files: changed.filter((relPath) => isCodegraphPath(relPath) && !deleted.has(relPath)),
      touchedFiles: new Set(changed),
    },
    { languageFactory, collectSymbols, composer: new DefaultSymbolIdComposer() },
    rows,
  );
}

async function reviewedTargets(
  reviewed: ReviewedTree,
  changed: readonly string[],
  source: string,
  languageFactory = sharedFactory,
): Promise<string[]> {
  const { overlay } = await review(reviewed, changed, languageFactory);
  expect(overlay.unsupported()).toEqual([]);
  return overlay
    .edgesFrom(source)
    .map((edge) => edge.targetRelPath)
    .sort();
}

interface ParityCase {
  name: string;
  base: Tree;
  change: Change;
  source: string;
  targets: string[];
}

const JAVA_APP = "app/App.java";
const JAVA_FOO = "package com.a;\npublic class Foo {}\n";
const javaApp = (...imports: string[]): string =>
  `package com.app;\n${imports.map((name) => `import ${name};\n`).join("")}public class App {}\n`;
const KOTLIN_APP = "app/App.kt";
const kotlinApp = (...imports: string[]): string =>
  `package com.app\n${imports.map((name) => `import ${name}\n`).join("")}class App\n`;
const RUST: Tree = {
  "Cargo.toml": '[package]\nname = "demo"\n',
  "src/lib.rs": "mod inner;\nmod flags;\nmod user;\npub use inner::Thing;\n",
  "src/inner.rs": "pub struct Thing;\n",
  "src/flags/mod.rs": "mod bits;\npub use self::bits::*;\n",
  "src/flags/bits.rs": "make_flags! { Flags }\nimpl Flags { pub fn none() {} }\n",
  "src/user.rs": "pub fn run() {}\n",
};
const GO: Tree = {
  "go.mod": "module example.com/demo\n",
  "store/a_custom.go": "//go:build custom\n\npackage store\n\nfunc Open() {}\n",
  "store/b_default.go": "//go:build !custom\n\npackage store\n\nfunc Open() {}\n",
  "main.go": "package main\n\nfunc main() {}\n",
};
const goMain = (module: string, member: string): string =>
  `package main\n\nimport "${module}/store"\n\nfunc main() { store.${member}() }\n`;
const PYTHON: Tree = {
  "pkg/__init__.py": "from .impl import Thing\n",
  "pkg/impl.py": "class Thing:\n    pass\n",
  "app.py": "x = 1\n",
};

const RUBY: Tree = {
  "app/models/base_record.rb": "class BaseRecord\n  def self.find; end\nend\n",
  "app/models/user.rb": "class User < BaseRecord\nend\n",
  "app/services/greet.rb": "class Greet\nend\n",
};
const RUBY_GREET = "app/services/greet.rb";
const JAVASCRIPT: Tree = {
  "package.json": '{ "name": "root", "workspaces": ["packages/*"] }',
  "packages/ui/package.json": '{ "name": "@demo/ui", "main": "main.js" }',
  "packages/ui/main.js": "export const ui = 1;\n",
  "app.js": "export const app = 1;\n",
};
const BASH: Tree = { "lib/common.sh": "log() { :; }\n", "run.sh": "echo hi\n" };

const CASES: ParityCase[] = [
  {
    name: "ruby: a constant and a superclass, one of them inheriting",
    base: RUBY,
    change: { [RUBY_GREET]: "class Greet < BaseRecord\n  def call\n    User.find\n  end\nend\n" },
    source: RUBY_GREET,
    targets: ["app/models/base_record.rb", "app/models/user.rb"],
  },
  {
    name: "ruby: a constant nobody defines",
    base: RUBY,
    change: { [RUBY_GREET]: "class Greet\n  def call\n    Nope.find\n  end\nend\n" },
    source: RUBY_GREET,
    targets: [],
  },
  {
    name: "javascript: a workspace package",
    base: JAVASCRIPT,
    change: { "app.js": 'import { ui } from "@demo/ui";\nexport const app = ui;\n' },
    source: "app.js",
    targets: ["packages/ui/main.js"],
  },
  {
    name: "javascript: a package the workspace does not hold",
    base: JAVASCRIPT,
    change: { "app.js": 'import { ui } from "@demo/nope";\nexport const app = ui;\n' },
    source: "app.js",
    targets: [],
  },
  {
    name: "bash: a sourced script",
    base: BASH,
    change: { "run.sh": "source ./lib/common.sh\nlog hi\n" },
    source: "run.sh",
    targets: ["lib/common.sh"],
  },
  {
    name: "bash: a script the project does not hold",
    base: BASH,
    change: { "run.sh": "source ./lib/nope.sh\nlog hi\n" },
    source: "run.sh",
    targets: [],
  },
  {
    name: "java: a declarer its directory does not spell",
    base: { "lib/odd/Foo.java": JAVA_FOO, [JAVA_APP]: javaApp() },
    change: { [JAVA_APP]: javaApp("com.a.Foo") },
    source: JAVA_APP,
    targets: ["lib/odd/Foo.java"],
  },
  {
    name: "java: a name declared in two source roots",
    base: { "one/Foo.java": JAVA_FOO, "two/Foo.java": JAVA_FOO, [JAVA_APP]: javaApp() },
    change: { [JAVA_APP]: javaApp("com.a.Foo") },
    source: JAVA_APP,
    targets: [],
  },
  {
    name: "java: a name nobody declares",
    base: { "lib/odd/Foo.java": JAVA_FOO, [JAVA_APP]: javaApp() },
    change: { [JAVA_APP]: javaApp("com.a.Nope") },
    source: JAVA_APP,
    targets: [],
  },
  {
    name: "java: the declarer the change deletes",
    base: { "lib/odd/Foo.java": JAVA_FOO, [JAVA_APP]: javaApp() },
    change: { "lib/odd/Foo.java": null, [JAVA_APP]: javaApp("com.a.Foo") },
    source: JAVA_APP,
    targets: [],
  },
  {
    name: "java: the package the declarer has after the change, not the stored one",
    base: { "lib/odd/Foo.java": JAVA_FOO, [JAVA_APP]: javaApp() },
    change: { "lib/odd/Foo.java": "package com.b;\npublic class Foo {}\n", [JAVA_APP]: javaApp("com.a.Foo") },
    source: JAVA_APP,
    targets: [],
  },
  {
    name: "kotlin: a declaration in a file of another name",
    base: { "lib/Things.kt": "package com.k\nclass Foo\nfun make() {}\n", [KOTLIN_APP]: kotlinApp() },
    change: { [KOTLIN_APP]: kotlinApp("com.k.Foo", "com.k.make") },
    source: KOTLIN_APP,
    targets: ["lib/Things.kt"],
  },
  {
    name: "kotlin: a name nobody declares",
    base: { "lib/Things.kt": "package com.k\nclass Foo\n", [KOTLIN_APP]: kotlinApp() },
    change: { [KOTLIN_APP]: kotlinApp("com.k.Nope") },
    source: KOTLIN_APP,
    targets: [],
  },
  {
    name: "kotlin: a Java declarer",
    base: { "lib/odd/Foo.java": JAVA_FOO, [KOTLIN_APP]: kotlinApp() },
    change: { [KOTLIN_APP]: kotlinApp("com.a.Foo") },
    source: KOTLIN_APP,
    targets: ["lib/odd/Foo.java"],
  },
  {
    name: "rust: a name re-exported at the crate root",
    base: RUST,
    change: { "src/user.rs": "use crate::Thing;\npub fn run() {}\n" },
    source: "src/user.rs",
    targets: ["src/inner.rs"],
  },
  {
    name: "rust: a macro-made type only its impl shows",
    base: RUST,
    change: { "src/user.rs": "use crate::flags::Flags;\npub fn run() {}\n" },
    source: "src/user.rs",
    targets: ["src/flags/bits.rs"],
  },
  {
    name: "rust: a name nobody declares",
    base: RUST,
    change: { "src/user.rs": "use crate::nowhere::Nope;\npub fn run() {}\n" },
    source: "src/user.rs",
    targets: [],
  },
  {
    name: "go: the twin the default build takes",
    base: GO,
    change: { "main.go": goMain("example.com/demo", "Open") },
    source: "main.go",
    targets: ["store/b_default.go"],
  },
  {
    name: "go: a module the project does not hold",
    base: GO,
    change: { "main.go": goMain("example.com/other", "Open") },
    source: "main.go",
    targets: [],
  },
  {
    name: "python: the package file an import names, whatever it re-exports",
    base: PYTHON,
    change: { "app.py": "from pkg import Thing\n" },
    source: "app.py",
    targets: ["pkg/__init__.py"],
  },
  {
    name: "python: a package the project does not hold",
    base: PYTHON,
    change: { "app.py": "from other import Thing\n" },
    source: "app.py",
    targets: [],
  },
];

describe("review file edges equal an index run's", () => {
  it.each(CASES)("$name", async ({ base, change, source, targets }) => {
    const reviewed = await indexedBase(base);
    write(reviewed.root, change);
    const inReview = await reviewedTargets(reviewed, Object.keys(change), source);
    const after = Object.fromEntries(Object.entries({ ...base, ...change }).filter(([, text]) => text !== null));
    const inIndex = await indexedTargets(await indexTree(reviewed.root, after as Tree), source);
    expect({ inIndex, inReview }).toEqual({ inIndex: targets, inReview: targets });
  });

  it("the base side reads the base's package declarations", async () => {
    const reviewed = await indexedBase({ "lib/odd/Foo.java": JAVA_FOO, [JAVA_APP]: javaApp("com.a.Foo") });
    write(reviewed.root, {
      "lib/odd/Foo.java": "package com.b;\npublic class Foo {}\n",
      [JAVA_APP]: javaApp("com.b.Foo"),
    });
    const { overlay, readEdgesAtBase } = await review(reviewed, ["lib/odd/Foo.java", JAVA_APP]);
    const atBase = await readEdgesAtBase?.();
    expect(overlay.edgesFrom(JAVA_APP).map((edge) => edge.targetRelPath)).toEqual(["lib/odd/Foo.java"]);
    expect(atBase?.edgesAtBase.edgesFrom(JAVA_APP).map((edge) => edge.targetRelPath)).toEqual(["lib/odd/Foo.java"]);
  });
});

describe("project configuration edited between two reviews of one process", () => {
  const jsConfig = (dir: string): string => JSON.stringify({ compilerOptions: { paths: { "@/*": [`./${dir}/*`] } } });
  const twoDirs = (extension: string): Tree => ({
    [`old/m.${extension}`]: "export const m = 1;\n",
    [`new/m.${extension}`]: "export const m = 2;\n",
    [`app.${extension}`]: "export const app = 1;\n",
  });
  interface ConfigurationEditCase {
    name: string;
    base: Tree;
    change: Change;
    edited: Change;
    source: string;
    before: string[];
    after: string[];
  }
  it.each<ConfigurationEditCase>([
    {
      name: "javascript: jsconfig paths",
      base: { "jsconfig.json": jsConfig("old"), ...twoDirs("js") },
      change: { "app.js": 'import { m } from "@/m";\nexport const app = m;\n' },
      edited: { "jsconfig.json": jsConfig("new") },
      source: "app.js",
      before: ["old/m.js"],
      after: ["new/m.js"],
    },
    {
      name: "typescript: tsconfig paths",
      base: { "tsconfig.json": jsConfig("old"), ...twoDirs("ts") },
      change: { "app.ts": 'import { m } from "@/m";\nexport const app = m;\n' },
      edited: { "tsconfig.json": jsConfig("new") },
      source: "app.ts",
      before: ["old/m.ts"],
      after: ["new/m.ts"],
    },
    {
      name: "go: the module path",
      base: GO,
      change: { "main.go": goMain("example.com/renamed", "Open") },
      edited: { "go.mod": "module example.com/renamed\n" },
      source: "main.go",
      before: [],
      after: ["store/b_default.go"],
    },
    {
      name: "rust: the crate name",
      base: { ...RUST, "src/main.rs": "fn main() {}\n" },
      change: { "src/main.rs": "use renamed::Thing;\nfn main() {}\n" },
      edited: { "Cargo.toml": '[package]\nname = "renamed"\n' },
      source: "src/main.rs",
      before: [],
      after: ["src/inner.rs"],
    },
  ])("$name", async ({ base, change, edited, source, before, after }) => {
    const reviewed = await indexedBase(base);
    write(reviewed.root, change);
    const factory = await newFactory();
    expect(await reviewedTargets(reviewed, [source], source, factory)).toEqual(before);
    write(reviewed.root, edited);
    expect(await reviewedTargets(reviewed, [source, ...Object.keys(edited)], source, factory)).toEqual(after);
  });

  it("is read once per review, not once per file", async () => {
    const base = { ...GO, "other.go": "package main\n" };
    const reviewed = await indexedBase(base);
    write(reviewed.root, { "main.go": goMain("example.com/demo", "Open"), "other.go": "package main\n\nvar x = 1\n" });
    const manifestFilesReader = vi.fn(readManifestFiles);
    const factory = await LanguageFactory.preloaded({ manifestFilesReader });
    await review(reviewed, ["main.go", "other.go"], factory);
    expect(manifestFilesReader).toHaveBeenCalledTimes(1);
  });
});

describe("withFileEdgePass1Rows", () => {
  const indexedSymbols = { rows: { definitions: [], files: ["a.java"] } };

  it("reads both JVM languages for a diff in one of them", async () => {
    const listPass1Aggregates = vi.fn(async () => []);
    await withFileEdgePass1Rows(indexedSymbols, { listPass1Aggregates }, ["src/A.java", "README.md"]);
    expect(listPass1Aggregates).toHaveBeenCalledTimes(1);
    expect(listPass1Aggregates).toHaveBeenCalledWith({ kind: "languages", languages: ["java", "kotlin"] });
  });

  it("reads nothing for a diff whose languages need no stored rows", async () => {
    const listPass1Aggregates = vi.fn(async () => []);
    const read = await withFileEdgePass1Rows(indexedSymbols, { listPass1Aggregates }, ["a.ts", "b.rb", "c.sh", "d.md"]);
    expect(listPass1Aggregates).not.toHaveBeenCalled();
    expect(read).toBe(indexedSymbols);
  });

  it("says why when the rows cannot be read", async () => {
    const listPass1Aggregates = vi.fn(async () => Promise.reject(new Error("database is gone")));
    const read = await withFileEdgePass1Rows(indexedSymbols, { listPass1Aggregates }, ["a.go"]);
    expect(read).toEqual({ unavailable: expect.stringContaining("database is gone") });
  });
});
