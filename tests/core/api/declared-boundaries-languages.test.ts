/**
 * Declared boundaries outside TypeScript (bd tea-rags-mcp-r8hme.55): a project
 * on disk with its `.tea-rags/boundaries.yml`, indexed by the codegraph provider
 * (real walker, real resolver, DuckDB), judged over the file graph the store
 * reads back. Nothing between the source text and the verdict is hand-written.
 *
 * Swift is not judged: its imports name modules and never files, so its file
 * edges are derived from resolved calls and carry no import text.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve as resolvePath } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

import { DuckDbGraphClient } from "../../../src/core/adapters/duckdb/client.js";
import { readManifestFiles } from "../../../src/core/adapters/filesystem/dependency-manifests.js";
import { ProjectConfigDir } from "../../../src/core/adapters/filesystem/project-config-dir.js";
import type { FileDependencyGraph } from "../../../src/core/contracts/types/codegraph.js";
import { LanguageFactory } from "../../../src/core/domains/language/index.js";
import { collectSymbols } from "../../../src/core/domains/language/kernel/collect-symbols.js";
import { DefaultSymbolIdComposer } from "../../../src/core/domains/language/kernel/symbol-id.js";
import { runMigrations } from "../../../src/core/domains/maintenance/migration/database/runner.js";
import {
  detectDeclaredBoundaryViolations,
  type DeclaredBoundariesReport,
} from "../../../src/core/domains/trajectory/codegraph/symbols/index.js";
import { CodegraphEnrichmentProvider } from "../../../src/core/domains/trajectory/codegraph/symbols/provider.js";
import { InMemoryGlobalSymbolTable } from "../../../src/core/domains/trajectory/codegraph/symbols/symbol-table.js";

const MIG_DIR = resolvePath(
  fileURLToPath(new URL(".", import.meta.url)),
  "../../../src/core/domains/maintenance/migration/database/migrations",
);

/** Wired as the composition root wires it: without the manifest reader Go resolves no `go.mod` import. */
const languageFactory = await LanguageFactory.preloaded({ manifestFilesReader: readManifestFiles });

/** Project-relative path to source lines. */
type ProjectSources = Record<string, readonly string[]>;

interface JudgedProject {
  graph: FileDependencyGraph;
  report: DeclaredBoundariesReport;
}

const temporaryDirs: string[] = [];

function temporaryDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  temporaryDirs.push(dir);
  return dir;
}

async function judgeProject(sources: ProjectSources, boundariesYml: readonly string[]): Promise<JudgedProject> {
  const root = temporaryDir("boundaries-project-");
  const files: ProjectSources = { ...sources, ".tea-rags/boundaries.yml": boundariesYml };
  for (const [relPath, lines] of Object.entries(files)) {
    mkdirSync(dirname(join(root, relPath)), { recursive: true });
    writeFileSync(join(root, relPath), `${lines.join("\n")}\n`);
  }

  const client = new DuckDbGraphClient({ path: join(temporaryDir("boundaries-db-"), "g.duckdb") });
  await client.init();
  try {
    await runMigrations(client, MIG_DIR);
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
    const policy = new ProjectConfigDir(root).readBoundaries();
    if (!policy) throw new Error("the fixture's boundaries.yml was not read");
    return { graph, report: detectDeclaredBoundaryViolations(graph, policy) };
  } finally {
    await client.close();
  }
}

const edgesOf = ({ graph }: JudgedProject): string[] =>
  graph.edges.map((edge) => `${edge.sourceRelPath} -> ${edge.targetRelPath}`).sort();

const violationsOf = ({ report }: JudgedProject) =>
  report.violations.map(({ sourceLayer, targetLayer, fileEdges }) => ({
    sourceLayer,
    targetLayer,
    fileEdges: fileEdges.map((edge) => `${edge.sourceRelPath} -> ${edge.targetRelPath}`),
  }));

describe("declared boundaries across languages", () => {
  afterEach(() => {
    for (const dir of temporaryDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  it("reports the forbidden Python import and not the allowed one", async () => {
    const judged = await judgeProject(
      {
        "app/__init__.py": [],
        "app/domain/__init__.py": [],
        "app/api/__init__.py": [],
        "app/infra/__init__.py": [],
        "app/infra/database.py": ["class Database:", "    def save(self, order):", "        return order"],
        "app/domain/order.py": [
          "from app.infra.database import Database",
          "",
          "",
          "class Order:",
          "    def persist(self):",
          "        return Database().save(self)",
        ],
        "app/api/orders.py": [
          "from app.domain.order import Order",
          "",
          "",
          "def create_order():",
          "    return Order().persist()",
        ],
      },
      [
        "version: 1",
        "layers:",
        "  api:",
        '    paths: ["app/api/**"]',
        "    mayDependOn: [domain]",
        "  domain:",
        '    paths: ["app/domain/**"]',
        "    mayDependOn: []",
        "  infra:",
        '    paths: ["app/infra/**"]',
        "    mayDependOn: [domain]",
      ],
    );

    expect(edgesOf(judged)).toEqual([
      "app/api/orders.py -> app/domain/order.py",
      "app/domain/order.py -> app/infra/database.py",
    ]);
    expect(violationsOf(judged)).toEqual([
      {
        sourceLayer: "domain",
        targetLayer: "infra",
        fileEdges: ["app/domain/order.py -> app/infra/database.py"],
      },
    ]);
    expect(judged.report.summary.languages).toEqual({ judged: ["python"], notJudged: [] });
  });

  it("reports the forbidden Ruby constant reference and not the allowed one", async () => {
    const judged = await judgeProject(
      {
        "app/models/order.rb": [
          "class Order < ApplicationRecord",
          "  def notify",
          "    OrderMailer.confirmation(self)",
          "  end",
          "end",
        ],
        "app/services/create_order.rb": [
          "class CreateOrder",
          "  def self.call(attributes)",
          "    Order.create!(attributes)",
          "  end",
          "end",
        ],
        "app/mailers/order_mailer.rb": [
          "class OrderMailer < ApplicationMailer",
          "  def confirmation(order)",
          "    mail(to: order.email)",
          "  end",
          "end",
        ],
      },
      [
        "version: 1",
        "layers:",
        "  services:",
        '    paths: ["app/services/**"]',
        "    mayDependOn: [models]",
        "  models:",
        '    paths: ["app/models/**"]',
        "    mayDependOn: []",
        "  mailers:",
        '    paths: ["app/mailers/**"]',
        "    mayDependOn: [models]",
      ],
    );

    expect(edgesOf(judged)).toEqual([
      "app/models/order.rb -> app/mailers/order_mailer.rb",
      "app/services/create_order.rb -> app/models/order.rb",
    ]);
    expect(violationsOf(judged)).toEqual([
      {
        sourceLayer: "models",
        targetLayer: "mailers",
        fileEdges: ["app/models/order.rb -> app/mailers/order_mailer.rb"],
      },
    ]);
    expect(judged.report.summary.languages).toEqual({ judged: ["ruby"], notJudged: [] });
  });

  it("reports the forbidden Go package import and not the allowed one", async () => {
    const judged = await judgeProject(
      {
        "go.mod": ["module example.com/shop", "", "go 1.22"],
        "internal/storage/storage.go": ["package storage", "", "func Save(id string) error {", "\treturn nil", "}"],
        "internal/domain/order.go": [
          "package domain",
          "",
          "import (",
          '\t"example.com/shop/internal/storage"',
          ")",
          "",
          "type Order struct {",
          "\tID string",
          "}",
          "",
          "func (o Order) Persist() error {",
          "\treturn storage.Save(o.ID)",
          "}",
        ],
        "internal/handler/handler.go": [
          "package handler",
          "",
          "import (",
          '\t"example.com/shop/internal/domain"',
          ")",
          "",
          "func Create(id string) error {",
          "\torder := domain.Order{ID: id}",
          "\treturn order.Persist()",
          "}",
        ],
      },
      [
        "version: 1",
        "layers:",
        "  handler:",
        '    paths: ["internal/handler/**"]',
        "    mayDependOn: [domain]",
        "  domain:",
        '    paths: ["internal/domain/**"]',
        "    mayDependOn: []",
        "  storage:",
        '    paths: ["internal/storage/**"]',
        "    mayDependOn: [domain]",
      ],
    );

    expect(edgesOf(judged)).toEqual([
      "internal/domain/order.go -> internal/storage/storage.go",
      "internal/handler/handler.go -> internal/domain/order.go",
    ]);
    expect(violationsOf(judged)).toEqual([
      {
        sourceLayer: "domain",
        targetLayer: "storage",
        fileEdges: ["internal/domain/order.go -> internal/storage/storage.go"],
      },
    ]);
    expect(judged.report.summary.languages).toEqual({ judged: ["go"], notJudged: [] });
  });

  it("reports nothing for Swift and lists it as not judged", async () => {
    const judged = await judgeProject(
      {
        "Sources/Infra/Database.swift": [
          "public struct Database {",
          "    public init() {}",
          "    public func save(_ id: String) {}",
          "}",
        ],
        "Sources/Domain/Order.swift": [
          "import Infra",
          "",
          "struct Order {",
          "    let id: String",
          "",
          "    func persist() {",
          "        Database().save(id)",
          "    }",
          "}",
        ],
      },
      [
        "version: 1",
        "layers:",
        "  domain:",
        '    paths: ["Sources/Domain/**"]',
        "    mayDependOn: []",
        "  infra:",
        '    paths: ["Sources/Infra/**"]',
        "    mayDependOn: [domain]",
      ],
    );

    // The forbidden dependency is in the graph; only its evidence is missing.
    expect(edgesOf(judged)).toEqual(["Sources/Domain/Order.swift -> Sources/Infra/Database.swift"]);
    expect(violationsOf(judged)).toEqual([]);
    expect(judged.report.summary.languages).toEqual({ judged: [], notJudged: ["swift"] });
    expect(judged.report.summary.notJudged.withoutImportText).toEqual({ swift: 1 });
  });
});
