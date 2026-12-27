/**
 * JavaScript import statement → file edge, end to end over the language facade
 * (bd tea-rags-mcp-js2s9): source text through the walker, the persisted
 * extraction shape (a JSON round trip, what the worker and the spill keep), and
 * `resolveFileEdges`. Project configuration arrives through the injected
 * manifest reader, never from disk.
 */
import { posix } from "node:path";

import Parser from "tree-sitter";
import JsLang from "tree-sitter-javascript";
import { describe, expect, it, vi } from "vitest";

import type { CallContext, FileExtraction } from "../../../../../../src/core/contracts/types/codegraph.js";
import type { ManifestFilesReader } from "../../../../../../src/core/contracts/types/language.js";
import { LanguageFactory } from "../../../../../../src/core/domains/language/factory.js";
import {
  extractFromJavascriptFile,
  JavaScriptLanguage,
} from "../../../../../../src/core/domains/language/javascript/index.js";
import { InMemoryGlobalSymbolTable } from "../../../../../../src/core/domains/trajectory/codegraph/symbols/symbol-table.js";

const ROOT = "/nonexistent/js2s9-root";

/** Repo-relative path → content; an object is a JSON file. */
type ProjectFiles = Record<string, string | object>;

function readerOf(project: ProjectFiles): ManifestFilesReader {
  return (_root, matches) =>
    Object.entries(project)
      .filter(([path]) => matches(posix.basename(path)))
      .map(([path, content]) => ({
        relDir: posix.dirname(path) === "." ? "" : posix.dirname(path),
        fileName: posix.basename(path),
        content: typeof content === "string" ? content : JSON.stringify(content),
      }));
}

function extract(relPath: string, code: string): FileExtraction {
  const parser = new Parser();
  parser.setLanguage(JsLang);
  const extraction = extractFromJavascriptFile({
    tree: parser.parse(code),
    code,
    relPath,
    language: "javascript",
    chunks: [],
  });
  return JSON.parse(JSON.stringify(extraction)) as FileExtraction;
}

function contextOf(project: ProjectFiles, extraction: FileExtraction): CallContext {
  const symbolTable = new InMemoryGlobalSymbolTable();
  symbolTable.hydrateFiles(Object.keys(project));
  return {
    callerFile: extraction.relPath,
    callerScope: [],
    imports: extraction.imports,
    symbolTable,
    projectRoot: ROOT,
  };
}

function edgesOf(project: ProjectFiles, fromFile: string, code: string) {
  const files = { ...project, [fromFile]: code };
  const extraction = extract(fromFile, code);
  const { resolver } = new JavaScriptLanguage(undefined, readerOf(files));
  return resolver.resolveFileEdges?.(extraction, contextOf(files, extraction), []) ?? [];
}

/** The `target` files `specifier` reaches from `fromFile`, checking each edge keeps its import text. */
function targetsOf(project: ProjectFiles, fromFile: string, specifier: string): string[] {
  const edges = edgesOf(project, fromFile, `import x from "${specifier}";\n`);
  for (const edge of edges) expect(edge.importText).toBe(specifier);
  return edges.map((edge) => edge.targetRelPath);
}

describe("JavaScript re-exports", () => {
  const project = { "src/m.js": "" };

  it.each([
    [`export * from "./m";`, { reexportedExportNames: ["*"] }],
    [`export * as ns from "./m";`, { reexportedExportNames: ["*"], reexportedExportBindings: { ns: "*" } }],
    [`export { a as b } from "./m";`, { reexportedExportNames: ["a"], reexportedExportBindings: { b: "a" } }],
    [`export { a, default } from "./m.js";`, { reexportedExportNames: ["a", "default"] }],
  ])("%s gives one edge with the names it forwards", (code, names) => {
    const importText = code.includes("./m.js") ? "./m.js" : "./m";
    expect(edgesOf(project, "src/index.js", code)).toEqual([{ targetRelPath: "src/m.js", importText, ...names }]);
  });

  it("export {} from gives the edge of a re-export that forwards nothing", () => {
    expect(edgesOf(project, "src/index.js", `export {} from "./m";`)).toEqual([
      { targetRelPath: "src/m.js", importText: "./m", reexportedExportNames: [] },
    ]);
  });

  it("gives no edge for an export without a source, a missing file or a package", () => {
    const code = `const a = 1;\nexport { a };\nexport default "./m";\nexport * from "./gone";\nexport * from "lodash";\n`;
    expect(edgesOf(project, "src/index.js", code)).toEqual([]);
  });

  it("binds no local name: a call on a receiver spelled like the source keeps its answer", () => {
    const { resolver } = new JavaScriptLanguage();
    const call = { callText: "m.run()", receiver: "m", member: "run", startLine: 2 };
    const answer = (code: string) => {
      const extraction = extract("src/index.js", code);
      const ctx = contextOf(project, extraction);
      return [resolver.resolve(call, ctx), resolver.targetsExternalImport?.(call, ctx)];
    };
    expect(answer(`export * from "./m";\nm.run();`)).toEqual([null, false]);
    expect(answer(`export * from "m";\nm.run();`)).toEqual([null, false]);
    expect(answer(`export {} from "./m";\nm.run();`)).toEqual([null, false]);
    expect(answer(`export {} from "m";\nm.run();`)).toEqual([null, false]);
    expect(answer(`import m from "./m";\nm.run();`)[0]).toEqual({ targetRelPath: "src/m.js", targetSymbolId: null });
  });

  it("does not narrow a dispatch table by a re-export or by a path alias", () => {
    const { resolver } = new JavaScriptLanguage(
      undefined,
      readerOf({ "jsconfig.json": { compilerOptions: { paths: { "@/*": ["./src/*"] } } } }),
    );
    const files = { "src/a.js": "", "src/b.js": "" };
    const call = {
      callText: "T[k]()",
      receiver: null,
      member: "T",
      startLine: 1,
      dispatch: { table: "T", field: null, key: null },
    };
    const kindsFor = (code: string) => {
      const extraction = extract("src/index.js", code);
      const ctx = contextOf(files, extraction);
      ctx.symbolTable.upsertFile("src/a.js", [
        { symbolId: "run", fqName: "run", shortName: "run", relPath: "src/a.js", scope: [] },
      ]);
      ctx.dispatchTables = {
        T: ["src/a.js", "src/b.js"].map((relPath) => ({ relPath, table: { entries: { k: "run" } } })),
      };
      const outcome = resolver.resolveDispatch(call, ctx);
      return outcome.kind === "edges" ? outcome.edges.length : -1;
    };
    expect(kindsFor(`import { T } from "./a";`)).toBe(1);
    expect(kindsFor(`export { T } from "./a";`)).toBe(0);
    expect(kindsFor(`import { T } from "@/a";`)).toBe(0);
  });
});

describe("jsconfig paths and baseUrl", () => {
  const src = { "src/ui/button.js": "", "src/ui/index.jsx": "" };

  it("resolves an alias to a file, a directory index and an explicit extension", () => {
    // JSONC: comments and trailing commas are legal here.
    const project = { ...src, "jsconfig.json": `{ // c\n "compilerOptions": { "paths": { "@/*": ["./src/*",], } } }` };
    expect(targetsOf(project, "app/main.js", "@/ui/button")).toEqual(["src/ui/button.js"]);
    expect(targetsOf(project, "app/main.js", "@/ui/button.js")).toEqual(["src/ui/button.js"]);
    expect(targetsOf(project, "app/main.js", "@/ui")).toEqual(["src/ui/index.jsx"]);
  });

  it("gives no edge for an alias whose file is missing, or a specifier the pattern does not match", () => {
    const project = { ...src, "jsconfig.json": { compilerOptions: { paths: { "@/*": ["./src/*"] } } } };
    expect(targetsOf(project, "app/main.js", "@/ui/gone")).toEqual([]);
    expect(targetsOf(project, "app/main.js", "@/ui/button.css")).toEqual([]);
    expect(targetsOf(project, "app/main.js", "@ui/button")).toEqual([]);
  });

  it("takes the longest matching pattern and its first target a file backs", () => {
    const project = {
      "a/x.js": "",
      "b/x.js": "",
      "jsconfig.json": { compilerOptions: { paths: { "@/*": ["a/*"], "@/deep/*": ["gone/*", "b/*"] }, baseUrl: "." } },
    };
    expect(targetsOf(project, "main.js", "@/deep/x")).toEqual(["b/x.js"]);
  });

  it("keeps the first of two patterns with one prefix, as tsc does", () => {
    const paths = { "@/*": ["a/*"], "@/*.js": ["b/*.js"] };
    const project = { "a/x.js": "", "b/x.js": "", "jsconfig.json": { compilerOptions: { paths } } };
    expect(targetsOf(project, "main.js", "@/x.js")).toEqual(["a/x.js"]);
  });

  it("resolves a bare specifier under baseUrl", () => {
    const project = { ...src, "jsconfig.json": { compilerOptions: { baseUrl: "src" } } };
    expect(targetsOf(project, "app/main.js", "ui/button")).toEqual(["src/ui/button.js"]);
    expect(targetsOf(project, "app/main.js", "ui/gone")).toEqual([]);
  });

  it("gives no baseUrl edge to a directory named like an npm dependency or a Node builtin", () => {
    const project = {
      "utils/index.js": "",
      "path.js": "",
      "packages/a/package.json": { name: "a", dependencies: { utils: "^1.0.0" } },
      "jsconfig.json": { compilerOptions: { baseUrl: ".", paths: { "*": ["./*"] } } },
    };
    expect(targetsOf(project, "packages/a/main.js", "utils")).toEqual([]);
    expect(targetsOf(project, "packages/a/main.js", "path")).toEqual([]);
    expect(targetsOf(project, "other/main.js", "utils")).toEqual(["utils/index.js"]);
  });

  it("reads the nearest config upwards, and no other", () => {
    const project = {
      "src/x.js": "",
      "packages/a/lib/x.js": "",
      "packages/b/x.js": "",
      "jsconfig.json": { compilerOptions: { paths: { "@/*": ["./src/*"] } } },
      "packages/a/jsconfig.json": { compilerOptions: { paths: { "@/*": ["./lib/*"] } } },
      "packages/b/jsconfig.json": {},
    };
    expect(targetsOf(project, "packages/a/deep/main.js", "@/x")).toEqual(["packages/a/lib/x.js"]);
    expect(targetsOf(project, "packages/c/main.js", "@/x")).toEqual(["src/x.js"]);
    expect(targetsOf(project, "packages/b/main.js", "@/x")).toEqual([]);
  });

  it("follows extends to a file of any name, relative to the declaring config", () => {
    const project = {
      "config/lib/x.js": "",
      "lib/x.js": "",
      "config/shared.json": { compilerOptions: { paths: { "@/*": ["./lib/*"] } } },
      "jsconfig.json": { extends: "./config/shared" },
    };
    expect(targetsOf(project, "main.js", "@/x")).toEqual(["config/lib/x.js"]);
    expect(targetsOf({ ...project, "jsconfig.json": { extends: "./config/gone" } }, "main.js", "@/x")).toEqual([]);
  });

  it("follows a tsconfig.json only when it admits JavaScript", () => {
    const paths = { "@/*": ["./src/*"] };
    const project = { "src/x.js": "" };
    const withAllowJs = { ...project, "tsconfig.json": { compilerOptions: { allowJs: true, paths } } };
    expect(targetsOf(withAllowJs, "main.js", "@/x")).toEqual(["src/x.js"]);
    expect(targetsOf({ ...project, "tsconfig.json": { compilerOptions: { paths } } }, "main.js", "@/x")).toEqual([]);
  });

  it("survives a malformed config and one that points outside the repository", () => {
    expect(targetsOf({ ...src, "jsconfig.json": "{ nope" }, "main.js", "@/ui")).toEqual([]);
    const outside = { ...src, "jsconfig.json": { compilerOptions: { baseUrl: "../other" } } };
    expect(targetsOf(outside, "main.js", "ui")).toEqual([]);
  });
});

describe("package.json #imports", () => {
  const files = { "src/db.js": "", "src/lib/fmt.js": "", "src/node.js": "", "src/web.js": "" };
  const project = {
    ...files,
    "package.json": {
      name: "app",
      dependencies: { pg: "1" },
      imports: {
        "#db": "./src/db.js",
        "#lib/*": "./src/lib/*.js",
        "#lib/private/*": null,
        "#cond": { types: "./src/web.js", node: { import: "./src/node.js" }, default: "pg" },
        "#both": { node: "./src/node.js", default: "./src/web.js" },
        "#ext": "./src/db",
        "#dep": "pg",
        "#out": "../db.js",
      },
    },
  };

  it.each([
    ["#db", ["src/db.js"]],
    ["#lib/fmt", ["src/lib/fmt.js"]],
    ["#cond", ["src/node.js"]],
  ])("%s resolves through a string, a pattern or a condition", (specifier, expected) => {
    expect(targetsOf(project, "src/deep/main.js", specifier)).toEqual(expected);
  });

  it.each(["#missing", "#lib/private/fmt", "#lib/gone", "#both", "#ext", "#dep", "#out"])(
    "%s names no single project file",
    (specifier) => {
      expect(targetsOf(project, "src/deep/main.js", specifier)).toEqual([]);
    },
  );

  it("decides equal prefixes by the longer key", () => {
    const imports = { "#m/*": "./src/*", "#m/*.js": "./src/lib/*.js" };
    const tied = { ...files, "src/fmt.js": "", "package.json": { imports } };
    expect(targetsOf(tied, "main.js", "#m/fmt.js")).toEqual(["src/lib/fmt.js"]);
  });

  it("asks the nearest package.json only", () => {
    const nested = { ...project, "src/deep/package.json": { type: "module" } };
    expect(targetsOf(nested, "src/deep/main.js", "#db")).toEqual([]);
  });
});

describe("workspace packages", () => {
  const root = { "package.json": { private: true, workspaces: ["packages/*", "!packages/legacy"] } };
  const importer = "packages/a/main.js";
  const member = (manifest: object, files: string[], dir = "packages/b"): ProjectFiles => ({
    ...root,
    [`${dir}/package.json`]: { name: "@acme/b", ...manifest },
    ...Object.fromEntries(files.map((file) => [`${dir}/${file}`, ""])),
  });

  it.each([
    ["exports string", { exports: "./src/index.js" }, "@acme/b", "src/index.js"],
    [
      "exports conditions",
      { exports: { ".": { import: "./dist/i.mjs", src: "./src/index.js" } } },
      "@acme/b",
      "src/index.js",
    ],
    ["exports subpath", { exports: { "./math": "./src/math.js" } }, "@acme/b/math", "src/math.js"],
    ["exports pattern", { exports: { "./*": "./src/*.js" } }, "@acme/b/math", "src/math.js"],
    ["exports array", { exports: ["./dist/i.js", "./src/index.js"] }, "@acme/b", "src/index.js"],
    ["module before main", { main: "main.js", module: "src/index.js" }, "@acme/b", "src/index.js"],
    ["extensionless main", { main: "./src" }, "@acme/b", "src/index.js"],
    ["index", {}, "@acme/b", "index.js"],
    ["path without exports", { main: "main.js" }, "@acme/b/src/math", "src/math.js"],
  ])("resolves through %s", (_name, manifest, specifier, expected) => {
    const project = member(manifest, ["index.js", "main.js", "src/index.js", "src/math.js"]);
    expect(targetsOf(project, importer, specifier)).toEqual([`packages/b/${expected}`]);
  });

  it.each([
    ["main in an unbuilt dist", { main: "dist/index.js" }, "@acme/b"],
    [
      "exports in an unbuilt dist",
      { exports: { ".": { import: "./dist/i.mjs", require: "./dist/i.cjs" } } },
      "@acme/b",
    ],
    ["a subpath exports does not list", { exports: "./src/index.js" }, "@acme/b/src/math"],
    ["conditions naming two files", { exports: { import: "./index.js", require: "./main.js" } }, "@acme/b"],
    ["types alone", { exports: { types: "./index.js" } }, "@acme/b"],
    ["module beside unbuilt exports", { exports: "./dist/i.js", module: "./src/index.js" }, "@acme/b"],
    [
      "main beside exports without the package entry",
      { exports: { "./math": "./src/math.js" }, main: "main.js" },
      "@acme/b",
    ],
    ["another package of the scope", {}, "@acme/bb"],
    ["the scope alone", {}, "@acme"],
  ])("gives no edge for %s", (_name, manifest, specifier) => {
    const project = member(manifest, ["index.js", "main.js", "src/index.js", "src/math.js"]);
    expect(targetsOf(project, importer, specifier)).toEqual([]);
  });

  it("gives no edge to a package outside the workspace globs, or under a negated one", () => {
    expect(targetsOf(member({}, ["index.js"], "packages/legacy"), importer, "@acme/b")).toEqual([]);
    expect(targetsOf(member({}, ["index.js"], "fixtures/b"), importer, "@acme/b")).toEqual([]);
    const noWorkspace = { ...member({}, ["index.js"]), "package.json": { name: "app" } };
    expect(targetsOf(noWorkspace, importer, "@acme/b")).toEqual([]);
  });

  it("gives no edge when two members carry the name, or the importer aliases it to the registry", () => {
    const twice = { ...member({}, ["index.js"]), ...member({}, ["index.js"], "packages/c") };
    expect(targetsOf(twice, importer, "@acme/b")).toEqual([]);
    const aliased = {
      ...member({}, ["index.js"]),
      "packages/a/package.json": { name: "a", dependencies: { "@acme/b": "npm:@other/b@1" } },
    };
    expect(targetsOf(aliased, importer, "@acme/b")).toEqual([]);
  });

  const withRange = (range: string | undefined, version: string | undefined): ProjectFiles => ({
    ...member(version === undefined ? {} : { version }, ["index.js"]),
    "packages/a/package.json": { name: "a", ...(range === undefined ? {} : { dependencies: { "@acme/b": range } }) },
  });

  it.each([
    [undefined, "2.0.0"],
    [undefined, undefined],
    ["workspace:*", undefined],
    ["workspace:^", "2.0.0"],
    ["workspace:^1.0.0", "1.4.0"],
    ["*", undefined],
    ["*", "2.0.0-beta.1"],
    ["", "2.0.0"],
    ["x", "2.0.0"],
    ["1.2.3", "1.2.3"],
    ["=v1.2.3", "1.2.3+build.5"],
    ["1.2.x", "1.2.9"],
    ["1", "1.9.0"],
    ["^1.0.0", "1.9.9"],
    ["^0.2.3", "0.2.9"],
    ["^0.0.3", "0.0.3"],
    ["^0.0", "0.0.9"],
    ["~1.2.3", "1.2.9"],
    ["~1", "1.9.0"],
    [">=1.0.0 <3", "2.5.0"],
    [">= 1.0.0", "1.0.0"],
    ["> 1.2", "1.3.0"],
    ["<=1.2", "1.2.9"],
    ["^1.0.0 || ^2.0.0", "2.1.0"],
    ["^5.0.0-next.3", "5.0.0-next.10"],
    ["^5.0.0-next.3", "5.1.0"],
  ])("follows the range %s to the member at version %s", (range, version) => {
    expect(targetsOf(withRange(range, version), importer, "@acme/b")).toEqual(["packages/b/index.js"]);
  });

  it.each([
    ["^1.0.0", "2.0.0"],
    ["^1.0.0", undefined],
    ["^1.0.0", "next"],
    ["^0.2.3", "0.3.0"],
    ["^0.0.3", "0.0.4"],
    ["~1.2.3", "1.3.0"],
    ["1.2.3", "1.2.4"],
    ["1.2.x", "1.3.0"],
    ["1", "2.0.0"],
    [">=1.0.0 <2", "2.0.0"],
    ["> 1.2", "1.2.9"],
    ["<=1.2", "1.3.0"],
    [">*", "1.0.0"],
    ["^1.0.0 || ^2.0.0", "3.0.0"],
    ["^1.0.0", "1.1.0-beta.1"],
    ["^5.0.0-next.3", "5.0.0-next.2"],
    ["^5.0.0-next.3", "5.1.0-next.4"],
    ["1.0.0 - 2.0.0", "1.5.0"],
    ["^1.0.0 || next", "1.0.0"],
    ["latest", "1.0.0"],
    ["link:../b", "1.0.0"],
    ["file:../b", "1.0.0"],
    ["file:./b-1.0.0.tgz", "1.0.0"],
    ["catalog:", "1.0.0"],
    ["acme/b#v1.0.0", "1.0.0"],
    ["github:acme/b", "1.0.0"],
    ["git+ssh://git@example.com/acme/b.git", "1.0.0"],
    ["https://example.com/b-1.0.0.tgz", "1.0.0"],
    ["npm:@acme/b@1.0.0", "1.0.0"],
    ["workspace:@acme/other@*", "1.0.0"],
  ])("does not follow the range %s to the member at version %s", (range, version) => {
    expect(targetsOf(withRange(range, version), importer, "@acme/b")).toEqual([]);
  });

  it("looks past a package.json that only marks the module type", () => {
    const marked = { ...member({}, ["index.js"]), "packages/a/esm/package.json": { type: "module" } };
    expect(targetsOf(marked, "packages/a/esm/main.js", "@acme/b")).toEqual(["packages/b/index.js"]);
    // Dependencies of its own make it a package with its own install, named or not.
    const installed = {
      ...member({}, ["index.js"]),
      "packages/a/esm/package.json": { type: "module", devDependencies: { left: "1.0.0" } },
    };
    expect(targetsOf(installed, "packages/a/esm/main.js", "@acme/b")).toEqual([]);
  });

  it("gives no edge from a package that is not in the workspace", () => {
    const project = { ...member({}, ["index.js"]), "fixtures/app/package.json": { name: "app" } };
    expect(targetsOf(project, "fixtures/app/src/main.js", "@acme/b")).toEqual([]);
    expect(targetsOf(project, "fixtures/main.js", "@acme/b")).toEqual(["packages/b/index.js"]);
    const legacy = { ...member({}, ["index.js"]), "packages/legacy/package.json": { name: "legacy" } };
    expect(targetsOf(legacy, "packages/legacy/main.js", "@acme/b")).toEqual([]);
    // A member needs no name to import another one, and two may share a name.
    const unnamed = { ...member({}, ["index.js"]), "packages/a/package.json": { private: true } };
    expect(targetsOf(unnamed, importer, "@acme/b")).toEqual(["packages/b/index.js"]);
  });

  it.each([
    ["the longer key", { "./*": "./lib/*", "./*.js": "./src/*.js" }, "@acme/b/x.js", ["packages/b/src/x.js"]],
    [
      "the longer key declared first",
      { "./*.js": "./src/*.js", "./*": "./lib/*" },
      "@acme/b/x.js",
      ["packages/b/src/x.js"],
    ],
    ["the longer key when it is null", { "./*": "./src/*", "./*.internal.js": null }, "@acme/b/x.internal.js", []],
    [
      "the shorter key where the longer does not match",
      { "./*": "./src/*", "./*.internal.js": null },
      "@acme/b/x.js",
      ["packages/b/src/x.js"],
    ],
    [
      "the key with the extension",
      { "./*": "./src/*.js", "./*.js": "./src/*.js" },
      "@acme/b/x.js",
      ["packages/b/src/x.js"],
    ],
  ])("decides equal prefixes in exports by %s", (_name, exports, specifier, expected) => {
    const project = member({ exports }, ["lib/x.js", "src/x.js", "src/x.internal.js"]);
    expect(targetsOf(project, importer, specifier)).toEqual(expected);
  });

  it("reads yarn's object form and pnpm-workspace.yaml", () => {
    const yarn = { ...member({}, ["index.js"]), "package.json": { workspaces: { packages: ["./packages/*/"] } } };
    expect(targetsOf(yarn, importer, "@acme/b")).toEqual(["packages/b/index.js"]);
    const pnpm = {
      ...member({}, ["index.js"]),
      "package.json": { name: "root" },
      "pnpm-workspace.yaml": "packages:\n  - 'packages/**'\n  - '!**/legacy'\n",
    };
    expect(targetsOf(pnpm, importer, "@acme/b")).toEqual(["packages/b/index.js"]);
    expect(targetsOf({ ...pnpm, "pnpm-workspace.yaml": ": [" }, importer, "@acme/b")).toEqual([]);
  });
});

describe("the manifest reader", () => {
  it("reaches the JavaScript provider through LanguageFactory and is asked again at every pass start", async () => {
    const reader = vi.fn(readerOf({}));
    const factory = await LanguageFactory.preloaded({
      manifestFilesReader: reader,
      isGrammarPackageInstalled: () => true,
    });
    const { resolver } = factory.create("javascript");
    resolver?.prepareResolvePass?.({ expectedFileCount: 1, projectRoot: ROOT });
    resolver?.prepareResolvePass?.({ expectedFileCount: 1, projectRoot: ROOT });
    expect(reader).toHaveBeenCalledTimes(2);
    expect(reader.mock.calls[0]?.[0]).toBe(ROOT);
  });

  it("follows a manifest changed between two passes", () => {
    const project: ProjectFiles = { "a.js": "", "b.js": "", "package.json": { imports: { "#x": "./a.js" } } };
    const { resolver } = new JavaScriptLanguage(undefined, (root, matches) => readerOf(project)(root, matches));
    const extraction = extract("main.js", `import x from "#x";\n`);
    const targetAfterPassStart = () => {
      resolver.prepareResolvePass?.({ expectedFileCount: 1, projectRoot: ROOT });
      const edges = resolver.resolveFileEdges?.(extraction, contextOf(project, extraction), []) ?? [];
      return edges.map((edge) => edge.targetRelPath);
    };
    expect(targetAfterPassStart()).toEqual(["a.js"]);
    project["package.json"] = { imports: { "#x": "./b.js" } };
    expect(targetAfterPassStart()).toEqual(["b.js"]);
  });

  it("is not needed: without one, bare specifiers stay external and relative ones resolve", () => {
    const extraction = extract("a.js", `import x from "@/m";\nimport y from "./m";\n`);
    const { resolver } = new JavaScriptLanguage();
    const edges = resolver.resolveFileEdges?.(extraction, contextOf({ "m.js": "" }, extraction), []);
    expect(edges?.map((edge) => edge.importText)).toEqual(["./m"]);
  });
});
