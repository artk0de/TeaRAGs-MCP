import { describe, expect, it } from "vitest";

import { languageFactory } from "../__helpers__/language-factory.js";
import type {
  CodegraphPass1FileAggregates,
  FileExtraction,
} from "../../../../../../src/core/contracts/types/codegraph.js";
import {
  buildFileEdgeRunMaps,
  FILE_EDGE_RUN_MAPS_BY_LANGUAGE,
  fileEdgeRowLanguages,
} from "../../../../../../src/core/domains/trajectory/codegraph/symbols/file-edge-run-maps.js";
import { CODEGRAPH_LANGUAGE_BY_EXTENSION } from "../../../../../../src/core/domains/trajectory/codegraph/symbols/index.js";
import {
  resolverInputChannels,
  type ResolverInputs,
} from "../../../../../../src/core/domains/trajectory/codegraph/symbols/resolution-runner.js";
import { InMemoryGlobalSymbolTable } from "../../../../../../src/core/domains/trajectory/codegraph/symbols/symbol-table.js";

/** Every run-global channel an index run puts on a context, the run's identity aside. */
const RUN_GLOBAL_CHANNELS = Object.keys(resolverInputChannels({} as ResolverInputs)).filter(
  (key) => key !== "runScope",
);

/**
 * Read, and not given to a review on purpose, so the two file graphs differ.
 * Ruby asks its call chain for a member named like the import, and through these
 * channels an INHERITED method of that name answers: `require "account"` draws an
 * edge to the superclass that defines `#account`. The index's edge is doubtful, so
 * the review does not copy it (parity case "a require named like an inherited method").
 */
const READ_AND_NOT_FED: Record<string, readonly string[]> = {
  ruby: ["classAncestors", "hierarchy", "selfDispatchTemplates"],
};

/** One caller per language whose import names a project file, so its resolver reads all it can. */
const PROBES: Record<
  string,
  { caller: string; importTexts: string[]; files: string[]; extra?: Partial<FileExtraction> }
> = {
  bash: { caller: "a.sh", importTexts: ["lib.sh"], files: ["lib.sh"] },
  go: {
    caller: "main.go",
    importTexts: ["demo/store"],
    files: ["store/a.go", "store/b.go"],
    extra: { packageQualifiedNames: ["store.Open"] },
  },
  java: { caller: "app/App.java", importTexts: ["com.a.Foo"], files: ["com/a/Foo.java"] },
  javascript: { caller: "a.js", importTexts: ["./b"], files: ["b.js"] },
  kotlin: { caller: "app/App.kt", importTexts: ["com.a.Foo"], files: ["com/a/Foo.kt"] },
  php: { caller: "a.php", importTexts: ["App\\Foo"], files: ["App/Foo.php"] },
  python: { caller: "app.py", importTexts: ["pkg", "pkg.impl"], files: ["pkg/__init__.py", "pkg/impl.py"] },
  ruby: {
    caller: "app/app.rb",
    importTexts: ["zeitwerk:Foo", "lib/foo"],
    files: ["app/models/foo.rb", "lib/foo.rb"],
    extra: { classAncestors: { App: ["Foo"] } },
  },
  rust: { caller: "src/user.rs", importTexts: ["crate::inner::Thing"], files: ["src/lib.rs", "src/inner.rs"] },
  swift: { caller: "a.swift", importTexts: ["Foundation"], files: ["Foundation.swift"] },
  typescript: { caller: "a.ts", importTexts: ["./b"], files: ["b.ts"] },
};

function mapsReadBy(language: string): string[] {
  const { caller, importTexts, files, extra } = PROBES[language];
  const symbolTable = new InMemoryGlobalSymbolTable();
  symbolTable.hydrateFiles([caller, ...files]);
  for (const relPath of files) {
    symbolTable.upsertFile(relPath, [{ symbolId: "Foo", fqName: "Foo", shortName: "Foo", relPath, scope: [] }]);
  }
  const extraction = {
    relPath: caller,
    language,
    imports: importTexts.map((importText, index) => ({ importText, startLine: index + 1 })),
    fileScope: [],
    chunks: [],
    ...extra,
  };
  const read = new Set<string>();
  const context = new Proxy(
    { callerFile: caller, callerScope: [], imports: extraction.imports, symbolTable },
    {
      get: (target, key, receiver) => {
        read.add(String(key));
        return Reflect.get(target, key, receiver) as unknown;
      },
    },
  );
  languageFactory().create(language).resolver?.resolveFileEdges?.(extraction, context, []);
  return RUN_GLOBAL_CHANNELS.filter((channel) => read.has(channel));
}

describe("FILE_EDGE_RUN_MAPS_BY_LANGUAGE", () => {
  const forwarding = [...new Set(Object.values(CODEGRAPH_LANGUAGE_BY_EXTENSION))].filter(
    (language) => languageFactory().create(language).resolver?.resolveFileEdges !== undefined,
  );

  it("has a probe for every facade that forwards resolveFileEdges", () => {
    expect(forwarding.filter((language) => PROBES[language] === undefined)).toEqual([]);
  });

  it.each(forwarding)("%s reads no map the table does not list", (language) => {
    const listed: readonly string[] = [
      ...(FILE_EDGE_RUN_MAPS_BY_LANGUAGE.get(language) ?? []),
      ...(READ_AND_NOT_FED[language] ?? []),
    ];
    expect(mapsReadBy(language).filter((map) => !listed.includes(map))).toEqual([]);
  });
});

describe("fileEdgeRowLanguages", () => {
  it("adds the other JVM language and leaves out a language that reads no map", () => {
    expect(fileEdgeRowLanguages(["kotlin", "ruby", "typescript"]).sort()).toEqual(["java", "kotlin"]);
    expect(fileEdgeRowLanguages(["ruby", "bash"])).toEqual([]);
  });
});

describe("buildFileEdgeRunMaps", () => {
  const row = (relPath: string, buildConstraint: string): CodegraphPass1FileAggregates => ({
    relPath,
    language: "go",
    buildConstraint,
  });
  const walked = (relPath: string, buildConstraint?: string): FileExtraction => ({
    relPath,
    language: "go",
    imports: [],
    chunks: [],
    fileScope: [],
    buildConstraint,
  });

  it("answers a replaced path from its walk alone and keeps the other rows", () => {
    const maps = buildFileEdgeRunMaps(
      [row("kept.go", "a"), row("gone.go", "b"), row("edited.go", "c"), row("bare.go", "d")],
      {
        replacedPaths: ["gone.go"],
        extractions: [walked("edited.go", "e"), walked("bare.go")],
      },
    );
    expect({ ...maps.buildConstraintsByFile }).toEqual({ "kept.go": "a", "edited.go": "e" });
  });
});
