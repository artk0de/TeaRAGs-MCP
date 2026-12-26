/**
 * Go import → file edges (bd tea-rags-mcp-anc5i). A Go import names a package
 * DIRECTORY, so the runner's default (replay the import as a call on its last
 * path segment) found nothing and every Go file read fanIn = fanOut = 0. Each
 * case indexes a project on disk through the codegraph provider (real walker,
 * facade, resolver, DuckDB) and reads the file graph back from the store.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve as resolvePath } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { DuckDbGraphClient } from "../../../../../../src/core/adapters/duckdb/client.js";
import { readManifestFiles } from "../../../../../../src/core/adapters/filesystem/dependency-manifests.js";
import type {
  CallContext,
  FileExtraction,
  SymbolDefinition,
} from "../../../../../../src/core/contracts/types/codegraph.js";
import { LanguageFactory } from "../../../../../../src/core/domains/language/index.js";
import { collectSymbols } from "../../../../../../src/core/domains/language/kernel/collect-symbols.js";
import { DefaultSymbolIdComposer } from "../../../../../../src/core/domains/language/kernel/symbol-id.js";
import { runMigrations } from "../../../../../../src/core/domains/maintenance/migration/database/runner.js";
import { CodegraphEnrichmentProvider } from "../../../../../../src/core/domains/trajectory/codegraph/symbols/provider.js";
import { InMemoryGlobalSymbolTable } from "../../../../../../src/core/domains/trajectory/codegraph/symbols/symbol-table.js";

const MIGRATIONS_DIR = resolvePath(
  import.meta.dirname,
  "../../../../../../src/core/domains/maintenance/migration/database/migrations",
);

const languageFactory = await LanguageFactory.preloaded({ manifestFilesReader: readManifestFiles });

const GO_MOD = "module example.com/shop\n\ngo 1.22\n";

/** The storage package: one declaration per file, so an edge says which use it came from. */
const STORAGE: Readonly<Record<string, string>> = {
  "go.mod": GO_MOD,
  "storage/config.go": "package storage\n\ntype Config struct {\n\tPath string\n}\n",
  "storage/open.go": "package storage\n\nfunc Open(path string) error {\n\treturn nil\n}\n",
  "storage/stats.go": "package storage\n\nfunc Stats() int {\n\treturn 0\n}\n",
};

describe("Go import file edges", () => {
  const temporaryDirs: string[] = [];

  afterEach(() => {
    for (const dir of temporaryDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  function temporaryDir(): string {
    const dir = mkdtempSync(join(tmpdir(), "tea-rags-go-file-edges-"));
    temporaryDirs.push(dir);
    return dir;
  }

  async function edgesOf(sources: Readonly<Record<string, string>>): Promise<string[]> {
    const root = temporaryDir();
    for (const [relPath, text] of Object.entries(sources)) {
      mkdirSync(dirname(join(root, relPath)), { recursive: true });
      writeFileSync(join(root, relPath), text);
    }
    const client = new DuckDbGraphClient({ path: join(temporaryDir(), "g.duckdb") });
    await client.init();
    try {
      await runMigrations(client, MIGRATIONS_DIR);
      const provider = new CodegraphEnrichmentProvider({
        graphDb: client,
        symbolTable: new InMemoryGlobalSymbolTable(),
        languageFactory,
        composer: new DefaultSymbolIdComposer(),
        collectSymbols,
      });
      await provider.streamFileBatch(root, Object.keys(sources));
      await provider.finalizeSignals(root);
      const graph = await client.readFileDependencyGraph();
      return graph.edges
        .map((edge) => `${edge.sourceRelPath} -> ${edge.targetRelPath} [${edge.importText ?? ""}]`)
        .sort();
    } finally {
      await client.close();
    }
  }

  const importing = (body: string, spec = '"example.com/shop/storage"', pkg = "app"): string =>
    `package ${pkg}\n\nimport ${spec}\n\n${body}\n`;

  const toStorage = (file: string, source = "app/app.go"): string =>
    `${source} -> storage/${file} [example.com/shop/storage]`;

  it("points a package import at the file declaring the called function, and at no other file", async () => {
    const edges = await edgesOf({
      ...STORAGE,
      "app/app.go": importing('func Run() error {\n\treturn storage.Open("x")\n}'),
    });
    expect(edges).toEqual([toStorage("open.go")]);
  });

  it("gives one edge per used file, each with the import's text", async () => {
    const edges = await edgesOf({
      ...STORAGE,
      "app/app.go": importing(
        "func Run(cfg *storage.Config) int {\n\tstorage.Open(cfg.Path)\n\tstorage.Open(cfg.Path)\n\treturn storage.Stats()\n}",
      ),
    });
    expect(edges).toEqual([toStorage("config.go"), toStorage("open.go"), toStorage("stats.go")]);
  });

  it.each([
    ["a parameter type", "func Run(cfgs []*storage.Config) {}"],
    ["a result type", "func Run() (*storage.Config, error) {\n\treturn nil, nil\n}"],
    ["a struct field type", "type App struct {\n\tcfg storage.Config\n}"],
    ["an embedded type", "type App struct {\n\tstorage.Config\n}"],
    ["a composite literal", 'func Run() {\n\tcfg := &storage.Config{Path: "x"}\n\t_ = cfg\n}'],
    ["a func-valued var's result type", "var load = func() *storage.Config {\n\treturn nil\n}"],
    ["a conversion", "func Run(v any) {\n\tuse(storage.Config(v))\n}\n\nfunc use(v any) {}"],
  ])("follows %s", async (_use, body) => {
    // `aaa.go` is what the unlocated-use rule would answer, so config.go proves the use was located.
    const edges = await edgesOf({
      ...STORAGE,
      "storage/aaa.go": "package storage\n\nfunc Aaa() {}\n",
      "app/app.go": importing(body),
    });
    expect(edges).toEqual([toStorage("config.go")]);
  });

  it.each([
    ["a returned composite literal", "func Run() any {\n\treturn storage.Config{}\n}"],
    ["a literal passed as an argument", "func Run() {\n\tuse(&storage.Config{})\n}\n\nfunc use(v any) {}"],
    ["a type assertion", "func Run(v any) {\n\t_ = v.(storage.Config)\n}"],
    ["a map value type", "var byName map[string]storage.Config"],
    ["a second result", "func Run() (error, *storage.Config) {\n\treturn nil, nil\n}"],
    ["a defined type", "type Settings storage.Config"],
  ])("follows %s", async (_use, body) => {
    const edges = await edgesOf({
      ...STORAGE,
      "storage/aaa.go": "package storage\n\nfunc Aaa() {}\n",
      "app/app.go": importing(body),
    });
    expect(edges).toEqual([toStorage("config.go")]);
  });

  it.each([
    ["a function passed as a value", "func Run() {\n\tuse(storage.Stats)\n}\n\nfunc use(v any) {}"],
    ["a package-level variable's initialiser", "var size = storage.Stats()"],
  ])("follows %s", async (_use, body) => {
    const edges = await edgesOf({ ...STORAGE, "app/app.go": importing(body) });
    expect(edges).toEqual([toStorage("stats.go")]);
  });

  it("adds no representative file when another name of the import is located", async () => {
    const edges = await edgesOf({
      ...STORAGE,
      "storage/zzz.go": "package storage\n\nvar Unlisted = 1\n",
      "app/app.go": importing("func Run() int {\n\treturn storage.Stats() + storage.Unlisted\n}"),
    });
    expect(edges).toEqual([toStorage("stats.go")]);
  });

  it.each([
    ["a generic receiver", "type box[T any] struct{}\n\nfunc (storage *box[T]) Run() {\n\tstorage.Stats()\n}"],
    ["a local constant", "type size int\n\nfunc Run() {\n\tconst storage = size(1)\n\tstorage.Stats()\n}"],
  ])("does not read a call on %s named like the package as a use of it", async (_local, body) => {
    const edges = await edgesOf({ ...STORAGE, "app/app.go": importing(`${body}\n\nvar open = storage.Open`) });
    expect(edges).toEqual([toStorage("open.go")]);
  });

  it("follows an explicit generic instantiation", async () => {
    const edges = await edgesOf({
      ...STORAGE,
      "storage/pair.go": "package storage\n\nfunc Pair[T any](a, b T) {}\n",
      "app/app.go": importing("func Run() {\n\tstorage.Pair[int](1, 2)\n}"),
    });
    expect(edges).toEqual([toStorage("pair.go")]);
  });

  it("resolves an aliased import by its alias", async () => {
    const edges = await edgesOf({
      ...STORAGE,
      "app/app.go": importing("func Run() int {\n\treturn st.Stats()\n}", 'st "example.com/shop/storage"'),
    });
    expect(edges).toEqual([toStorage("stats.go")]);
  });

  it("resolves a package whose name differs from its directory", async () => {
    const edges = await edgesOf({
      "go.mod": GO_MOD,
      "json-iter/a.go": "package jsoniter\n\nfunc Aaa() {}\n",
      "json-iter/encode.go": "package jsoniter\n\nfunc Encode() {}\n",
      "app/app.go": importing("func Run() {\n\tjsoniter.Encode()\n}", '"example.com/shop/json-iter"'),
    });
    expect(edges).toEqual(["app/app.go -> json-iter/encode.go [example.com/shop/json-iter]"]);
  });

  it("does not read a call on a local that shadows the package as a use of it", async () => {
    const edges = await edgesOf({
      ...STORAGE,
      "app/app.go": importing(
        [
          "type box struct{}",
          "",
          "func Run(path string) {",
          "\tstorage.Open(path)",
          "}",
          "",
          "func Shadow(storage box) {",
          "\tstorage.Stats()",
          "}",
        ].join("\n"),
      ),
    });
    expect(edges).toEqual([toStorage("open.go")]);
  });

  it("gives no edge for the standard library or a dependency, even beside a namesake directory", async () => {
    const edges = await edgesOf({
      "go.mod": GO_MOD,
      "encoding/json/json.go": "package json\n\nfunc Marshal() {}\n",
      "app/app.go": importing(
        "func Run() {\n\tjson.Marshal()\n\tgin.New()\n}",
        '(\n\t"encoding/json"\n\t"github.com/gin-gonic/gin"\n)',
      ),
    });
    expect(edges).toEqual([]);
  });

  it("reads the import path as the directory when the project has no go.mod", async () => {
    const edges = await edgesOf({
      "lib/storage/storage.go": "package storage\n\nfunc Open() {}\n",
      "app/app.go": importing("func Run() {\n\tstorage.Open()\n\tfmt.Println()\n}", '(\n\t"fmt"\n\t"lib/storage"\n)'),
    });
    expect(edges).toEqual(["app/app.go -> lib/storage/storage.go [lib/storage]"]);
  });

  it("gives a file no edge to its own package", async () => {
    const edges = await edgesOf({ ...STORAGE, "storage/use.go": 'package storage\n\nfunc Use() {\n\tOpen("x")\n}\n' });
    expect(edges).toEqual([]);
  });

  describe("an import whose uses cannot be located", () => {
    const blank = importing("", '_ "example.com/shop/storage"');

    it("takes the file named after the package", async () => {
      const edges = await edgesOf({
        ...STORAGE,
        "storage/storage.go": "package storage\n\nconst Limit = 1\n",
        "app/app.go": blank,
      });
      expect(edges).toEqual([toStorage("storage.go")]);
    });

    it("takes the first non-test file by name when none is named after the package", async () => {
      const edges = await edgesOf({
        ...STORAGE,
        "storage/a_test.go": "package storage\n\nfunc helper() {}\n",
        "app/app.go": blank,
      });
      expect(edges).toEqual([toStorage("config.go")]);
    });

    it("passes over a file that declares nothing while another declares something", async () => {
      const edges = await edgesOf({
        ...STORAGE,
        "storage/aaa.go": "// Package storage keeps things.\npackage storage\n",
        "app/app.go": blank,
      });
      expect(edges).toEqual([toStorage("config.go")]);
    });

    it("takes a file that declares nothing when no other file declares anything", async () => {
      const edges = await edgesOf({
        "go.mod": GO_MOD,
        "storage/a.go": "// Package storage keeps things.\npackage storage\n",
        "storage/b.go": "package storage\n",
        "app/app.go": blank,
      });
      expect(edges).toEqual([toStorage("a.go")]);
    });

    it("passes over a file the default build excludes", async () => {
      const edges = await edgesOf({
        ...STORAGE,
        "storage/a_gen.go": "//go:build ignore\n\npackage main\n\nfunc main() {}\n",
        "app/app.go": blank,
      });
      expect(edges).toEqual([toStorage("config.go")]);
    });

    it.each([
      ["a dot import", '. "example.com/shop/storage"', "func Run() int {\n\treturn Stats()\n}"],
      [
        "a use of a constant alone, as no resolver channel holds constant declarations",
        '"example.com/shop/storage"',
        "func Run() int {\n\treturn storage.Limit\n}",
      ],
    ])("holds for %s", async (_import, spec, body) => {
      const edges = await edgesOf({
        ...STORAGE,
        "storage/limit.go": "package storage\n\nconst Limit = 1\n",
        "app/app.go": importing(body, spec),
      });
      expect(edges).toEqual([toStorage("config.go")]);
    });

    it("adds nothing when the same package is also imported by name", async () => {
      const edges = await edgesOf({
        ...STORAGE,
        "app/app.go": importing(
          "func Run() int {\n\treturn storage.Stats()\n}",
          '(\n\t_ "example.com/shop/storage"\n\t"example.com/shop/storage"\n)',
        ),
      });
      expect(edges).toEqual([toStorage("stats.go")]);
    });

    it("gives no edge to a package holding only test files", async () => {
      const edges = await edgesOf({
        "go.mod": GO_MOD,
        "storage/storage_test.go": "package storage\n\nfunc helper() {}\n",
        "app/app.go": blank,
      });
      expect(edges).toEqual([]);
    });
  });

  it("never answers with the importing file itself", async () => {
    const edges = await edgesOf({
      "go.mod": GO_MOD,
      "storage/storage.go": importing("func Open() {}", '_ "example.com/shop/storage"', "storage"),
    });
    expect(edges).toEqual([]);
  });

  /**
   * The codegraph walks no `_test.go`, so only a review's table, which holds
   * every touched file, can offer one as a target.
   */
  describe("over a table that holds test files", () => {
    const definition = (symbolId: string, relPath: string): SymbolDefinition => ({
      symbolId,
      fqName: symbolId,
      shortName: symbolId,
      relPath,
      scope: [],
    });

    function edgesUsing(member: string): string[] {
      const symbolTable = new InMemoryGlobalSymbolTable();
      symbolTable.upsertFile("storage/a_test.go", [definition("Fake", "storage/a_test.go")]);
      symbolTable.upsertFile("storage/open.go", [definition("Open", "storage/open.go")]);
      const imports = [{ importText: "storage", startLine: 3 }];
      const calls = [{ callText: `storage.${member}()`, receiver: "storage", member, startLine: 6 }];
      const extraction: FileExtraction = {
        relPath: "app/app.go",
        language: "go",
        imports,
        chunks: [{ symbolId: "Run", scope: [], startLine: 5, endLine: 7, calls }],
        fileScope: [],
        packageQualifiedNames: [`storage.${member}`],
      };
      const { resolver } = languageFactory.create("go");
      const ctx: CallContext = { callerFile: "app/app.go", callerScope: [], imports, symbolTable };
      return (resolver?.resolveFileEdges?.(extraction, ctx, []) ?? []).map((edge) => edge.targetRelPath);
    }

    it("never targets one, neither by declaration nor as the representative", () => {
      expect(edgesUsing("Open")).toEqual(["storage/open.go"]);
      expect(edgesUsing("Fake")).toEqual(["storage/open.go"]);
    });
  });

  describe("build-tag twins", () => {
    const callingCodec = importing("func Run() {\n\tstorage.Codec()\n}");

    it("point at the file the default build compiles", async () => {
      const edges = await edgesOf({
        ...STORAGE,
        "storage/codec_a.go": "//go:build nomsgpack\n\npackage storage\n\nfunc Codec() {}\n",
        "storage/codec_b.go": "//go:build !nomsgpack\n\npackage storage\n\nfunc Codec() {}\n",
        "app/app.go": callingCodec,
      });
      expect(edges).toEqual([toStorage("codec_b.go")]);
    });

    it("stay one edge, to one of the declaring files, when the build decides nothing", async () => {
      const edges = await edgesOf({
        ...STORAGE,
        "storage/codec_x.go": "//go:build tagx\n\npackage storage\n\nfunc Codec() {}\n",
        "storage/codec_y.go": "//go:build tagy\n\npackage storage\n\nfunc Codec() {}\n",
        "app/app.go": callingCodec,
      });
      expect(edges).toEqual([toStorage("codec_x.go")]);
    });
  });
});
