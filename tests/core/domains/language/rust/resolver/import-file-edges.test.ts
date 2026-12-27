/**
 * Rust `use` → file edges (bd tea-rags-mcp-d9z2r.1). The runner's default
 * replays an import as a call on its last text segment, so a group, a glob, a
 * trait or a constant gave no edge. Each case indexes a project on disk through
 * the codegraph provider (real walker, facade, resolver, DuckDB) and reads the
 * file graph back from the store.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve as resolvePath } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { DuckDbGraphClient } from "../../../../../../src/core/adapters/duckdb/client.js";
import { readManifestFiles } from "../../../../../../src/core/adapters/filesystem/dependency-manifests.js";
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

const cargoToml = (name: string, rest = ""): string => `[package]\nname = "${name}"\nversion = "0.1.0"\n${rest}`;

/** One library crate: `store` holds one item of each kind, `store::disk` is its child module. */
const SHOP: Readonly<Record<string, string>> = {
  "Cargo.toml": cargoToml("shop"),
  "src/lib.rs": "pub mod app;\npub mod color;\npub mod store;\n\npub fn root_fn() {}\n",
  "src/color.rs": "pub enum Color {\n    Red,\n    Blue,\n}\n",
  "src/store/mod.rs": [
    "pub mod disk;",
    "pub struct Db;",
    "pub fn open() {}",
    "pub trait Reader {\n    fn read(&self);\n}",
    "pub const MAX: usize = 3;",
    'pub static NAME: &str = "db";',
    "pub type Alias = Db;",
    "pub mod limits {\n    pub const DEEP: usize = 1;\n}",
    "",
  ].join("\n"),
  "src/store/disk.rs": "pub struct Disk;\n",
};

const STORE = "src/store/mod.rs";
const DISK = "src/store/disk.rs";

describe("Rust use file edges", () => {
  const temporaryDirs: string[] = [];

  afterEach(() => {
    for (const dir of temporaryDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  function temporaryDir(): string {
    const dir = mkdtempSync(join(tmpdir(), "tea-rags-rust-file-edges-"));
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
      await provider.streamFileBatch(
        root,
        Object.keys(sources).filter((relPath) => relPath.endsWith(".rs")),
      );
      await provider.finalizeSignals(root);
      const graph = await client.readFileDependencyGraph();
      return graph.edges
        .map((edge) => `${edge.sourceRelPath} -> ${edge.targetRelPath} [${edge.importText ?? ""}]`)
        .sort();
    } finally {
      await client.close();
    }
  }

  /** The edges of `src/app.rs`, written as one `use`, inside the shop crate. */
  const edgesOfUse = async (
    clause: string,
    { visibility = "", extra = {} }: { visibility?: string; extra?: Record<string, string> } = {},
  ): Promise<string[]> => edgesOf({ ...SHOP, ...extra, "src/app.rs": `${visibility}use ${clause};\n` });

  const fromApp = (clause: string, ...targets: string[]): string[] =>
    targets.map((target) => `src/app.rs -> ${target} [${clause}]`).sort();

  describe("the kind of the named item", () => {
    it.each([
      ["a struct", "crate::store::Db", STORE],
      ["a function", "crate::store::open", STORE],
      ["a trait", "crate::store::Reader", STORE],
      ["a const", "crate::store::MAX", STORE],
      ["a static", "crate::store::NAME", STORE],
      ["a type alias", "crate::store::Alias", STORE],
      ["an enum", "crate::color::Color", "src/color.rs"],
      ["an enum variant", "crate::color::Color::Red", "src/color.rs"],
      ["a module", "crate::store::disk", DISK],
      ["an item of an inline module", "crate::store::limits::DEEP", STORE],
      ["an item of the crate root", "crate::root_fn", "src/lib.rs"],
    ])("follows %s to the file declaring it", async (_kind, clause, target) => {
      expect(await edgesOfUse(clause)).toEqual(fromApp(clause, target));
    });

    it("follows an exported macro, which lives at the crate root, to its file", async () => {
      const edges = await edgesOf({
        ...SHOP,
        "src/lib.rs": "#[macro_use]\nmod macros;\npub mod app;\n",
        "src/macros.rs": "#[macro_export]\nmacro_rules! shout {\n    () => {};\n}\n",
        "src/app.rs": "use crate::shout;\n",
      });
      expect(edges).toEqual(fromApp("crate::shout", "src/macros.rs"));
    });
  });

  describe("the shape of the use tree", () => {
    it.each([
      ["a group", "crate::store::{Db, MAX}", [STORE]],
      ["a group over two files", "crate::{color::Color, store::disk::Disk}", ["src/color.rs", DISK]],
      [
        "nested groups",
        "crate::{store::{disk::{Disk}, Reader}, color::{Color::{Red, Blue}}}",
        [STORE, DISK, "src/color.rs"],
      ],
      ["self in a group", "crate::store::disk::{self}", [DISK]],
      ["a renamed self in a group", "crate::store::disk::{self as d}", [DISK]],
      ["a glob on a module", "crate::store::*", [STORE]],
      ["a glob on an enum", "crate::color::Color::*", ["src/color.rs"]],
      ["a glob in a group", "crate::{store::*, color::*}", [STORE, "src/color.rs"]],
      ["a rename", "crate::store::Reader as _", [STORE]],
      ["a rename in a group", "crate::store::{MAX as LIMIT}", [STORE]],
      [
        "comments and a trailing comma",
        "crate::{\n    // the store\n    store::Db, /* and */ color::Color,\n}",
        [STORE, "src/color.rs"],
      ],
    ])("expands %s", async (_shape, clause, targets) => {
      expect(await edgesOfUse(clause)).toEqual(fromApp(clause, ...targets));
    });

    it.each(["pub ", "pub(crate) "])("follows a `%suse`", async (visibility) => {
      expect(await edgesOfUse("crate::store::MAX", { visibility })).toEqual(fromApp("crate::store::MAX", STORE));
    });

    it("reads a raw identifier as the plain file name", async () => {
      const extra = {
        "src/lib.rs": "pub mod app;\npub mod r#type;\n",
        "src/type.rs": "pub fn r#match() {}\n",
      };
      expect(await edgesOfUse("crate::r#type::r#match", { extra })).toEqual(
        fromApp("crate::r#type::r#match", "src/type.rs"),
      );
    });
  });

  describe("where the path starts", () => {
    it("counts `self` and a repeated `super` from the file's own module", async () => {
      const edges = await edgesOf({
        ...SHOP,
        "src/store/disk.rs": "use super::MAX;\nuse super::super::color::Color;\nuse self::sector::SIZE;\nmod sector;\n",
        "src/store/disk/sector.rs": "pub const SIZE: usize = 512;\n",
      });
      expect(edges).toEqual([
        `${DISK} -> src/color.rs [super::super::color::Color]`,
        `${DISK} -> src/store/disk/sector.rs [self::sector::SIZE]`,
        `${DISK} -> ${STORE} [super::MAX]`,
      ]);
    });

    it("reads a bare head as a child module the file declares", async () => {
      const edges = await edgesOf({ ...SHOP, "src/lib.rs": "mod color;\npub use color::Color;\n" });
      expect(edges).toEqual(["src/lib.rs -> src/color.rs [color::Color]"]);
    });

    it("reads a bare head another use of the file binds", async () => {
      const edges = await edgesOf({ ...SHOP, "src/app.rs": "use crate::store::disk;\nuse disk::Disk as D;\n" });
      expect(edges).toEqual(fromApp("crate::store::disk", DISK));
      const variants = await edgesOf({
        ...SHOP,
        "src/lib.rs": "pub mod app;\npub mod color;\npub mod paint;\n",
        "src/paint.rs": "pub use crate::color::Color;\n",
        "src/app.rs": "use crate::paint;\nuse paint::Color::Red;\n",
      });
      expect(variants).toContain("src/app.rs -> src/color.rs [paint::Color::Red]");
    });

    it("reads a workspace crate by its crate name, with and without the leading `::`", async () => {
      const edges = await edgesOf({
        "Cargo.toml": '[workspace]\nmembers = ["infra", "app"]\n',
        "infra/Cargo.toml": cargoToml("infra-core"),
        "infra/src/lib.rs": "pub mod pool;\npub struct Db;\n",
        "infra/src/pool.rs": "pub const SIZE: usize = 1;\n",
        "app/Cargo.toml": cargoToml("app"),
        "app/src/lib.rs": "mod a;\nmod b;\nmod c;\n",
        "app/src/a.rs": "use infra_core::Db;\n",
        "app/src/b.rs": "use ::infra_core::pool::SIZE;\n",
        "app/src/c.rs": "use infra_core::*;\n",
      });
      expect(edges).toEqual([
        "app/src/a.rs -> infra/src/lib.rs [infra_core::Db]",
        "app/src/b.rs -> infra/src/pool.rs [::infra_core::pool::SIZE]",
        "app/src/c.rs -> infra/src/lib.rs [infra_core::*]",
      ]);
    });

    it("roots a crate at the file its `[lib] path` names", async () => {
      const edges = await edgesOf({
        "Cargo.toml": cargoToml("editor", '\n[lib]\npath = "src/editor.rs"\n'),
        "src/editor.rs": "mod element;\nmod caret;\npub const TAB: usize = 4;\nuse caret::SIZE;\n",
        "src/caret.rs": "pub const SIZE: usize = 1;\n",
        "src/element.rs": "use crate::{TAB, caret::SIZE};\n",
      });
      expect(edges).toEqual([
        "src/editor.rs -> src/caret.rs [caret::SIZE]",
        "src/element.rs -> src/caret.rs [crate::{TAB, caret::SIZE}]",
        "src/element.rs -> src/editor.rs [crate::{TAB, caret::SIZE}]",
      ]);
    });
  });

  describe("re-exports", () => {
    const facade = (body: string): Record<string, string> => ({ "src/lib.rs": `pub mod app;\nmod store;\n${body}\n` });

    it.each([
      ["by name", "pub use store::Db;", "crate::Db", STORE],
      ["renamed", "pub use store::Db as Base;", "crate::Base", STORE],
      ["by glob", "pub use store::*;", "crate::Reader", STORE],
      ["as a module", "pub use store::disk;", "crate::disk::Disk", DISK],
    ])("follows a name re-exported %s to the declaring file", async (_how, body, clause, target) => {
      const edges = await edgesOfUse(clause, { extra: facade(body) });
      expect(edges.filter((edge) => edge.startsWith("src/app.rs"))).toEqual(fromApp(clause, target));
    });

    it("keeps the re-exporting module file for a name no declaration proves", async () => {
      const edges = await edgesOfUse("crate::MAX", { extra: facade("pub use store::*;") });
      expect(edges.filter((edge) => edge.startsWith("src/app.rs"))).toEqual(fromApp("crate::MAX", "src/lib.rs"));
    });
  });

  describe("inline modules", () => {
    it("counts `super` from the inline module holding the use", async () => {
      const edges = await edgesOf({
        ...SHOP,
        "src/app.rs": [
          "pub fn run() {}",
          "mod inner {",
          "    use super::*;",
          "    use super::run;",
          "    use super::super::color::Color;",
          "    mod deeper {",
          "        use super::super::super::store::MAX;",
          "    }",
          "}",
          "",
        ].join("\n"),
      });
      expect(edges).toEqual([
        "src/app.rs -> src/color.rs [super::super::color::Color]",
        `src/app.rs -> ${STORE} [super::super::super::store::MAX]`,
      ]);
    });

    it("counts `super` of a module in its own file from that file", async () => {
      const edges = await edgesOf({
        ...SHOP,
        "src/app.rs": "pub fn run() {}\nmod inner;\n",
        "src/app/inner.rs": "use super::*;\n",
      });
      expect(edges).toEqual(["src/app/inner.rs -> src/app.rs [super::*]"]);
    });

    it("gives none for `#[cfg(test)] mod tests`, whose code the graph leaves out", async () => {
      const tests = "pub fn run() {}\n#[cfg(test)]\nmod tests {\n    use super::*;\n    use crate::color::Color;\n}\n";
      expect(await edgesOf({ ...SHOP, "src/app.rs": tests })).toEqual([]);
    });
  });

  describe("files that root a crate of their own", () => {
    it("reads `crate` in main.rs as main.rs, and the library by its crate name", async () => {
      const edges = await edgesOf({
        ...SHOP,
        "src/main.rs": "mod cli;\nuse crate::root_fn;\nuse shop::store::MAX;\nuse cli::ARGS;\nfn main() {}\n",
        "src/cli.rs": "use crate::VERSION;\npub const ARGS: usize = 1;\n",
      });
      expect(edges).toEqual([
        "src/cli.rs -> src/main.rs [crate::VERSION]",
        "src/main.rs -> src/cli.rs [cli::ARGS]",
        `src/main.rs -> ${STORE} [shop::store::MAX]`,
      ]);
    });

    it.each(["src/bin/tool.rs", "examples/tool.rs", "benches/tool.rs"])(
      "keeps `crate` of %s out of the library and lets it name its own modules",
      async (target) => {
        const dir = dirname(target);
        const edges = await edgesOf({
          ...SHOP,
          [target]:
            "mod common;\nuse crate::color::Color;\nuse common::HELP;\nuse shop::color::Color as Tint;\nfn main() {}\n",
          [`${dir}/common/mod.rs`]:
            "pub const HELP: usize = 1;\nuse crate::color::Color;\nuse super::color::Color as C;\n",
        });
        expect(edges).toEqual([
          `${target} -> ${dir}/common/mod.rs [common::HELP]`,
          `${target} -> src/color.rs [shop::color::Color as Tint]`,
        ]);
      },
    );

    it("keeps a `tests/` helper out of the library, asked of the facade: the graph itself holds no test file", () => {
      const symbolTable = new InMemoryGlobalSymbolTable();
      for (const relPath of ["src/lib.rs", "src/color.rs", "tests/it.rs", "tests/common/mod.rs"]) {
        symbolTable.upsertFile(relPath, []);
      }
      const targetsOf = (callerFile: string, importText: string): string[] | undefined => {
        const imports = [{ importText, startLine: 1 }];
        const extraction = { relPath: callerFile, language: "rust", imports, chunks: [], fileScope: [] };
        const ctx = { callerFile, callerScope: [], imports, symbolTable };
        const edges = languageFactory.create("rust").resolver?.resolveFileEdges?.(extraction, ctx, []);
        return edges?.map((edge) => edge.targetRelPath);
      };
      expect(targetsOf("src/lib.rs", "crate::color::Color")).toEqual(["src/color.rs"]);
      expect(targetsOf("tests/it.rs", "crate::common::HELP")).toEqual(["tests/common/mod.rs"]);
      expect(targetsOf("tests/it.rs", "crate::color::Color")).toEqual([]);
      expect(targetsOf("tests/common/mod.rs", "crate::color::Color")).toEqual([]);
      expect(targetsOf("tests/common/mod.rs", "super::color::Color")).toEqual([]);
    });
  });

  describe("no edge", () => {
    it.each([
      ["the standard library", "std::collections::HashMap"],
      ["a standard library group", "std::{fmt, io::{self, Read}}"],
      ["an external crate", "serde::{Deserialize, Serialize}"],
      ["an external crate a project directory is named like", "store::Db"],
      ["a leading `::` before a module name", "::color::Color"],
      ["a module that does not exist", "crate::missing::Thing"],
      ["a glob on a module that does not exist", "crate::missing::*"],
      ["a raw identifier no module is named by", "crate::r#missing::r#match"],
      ["a rename of an external item", "serde::Serialize as Ser"],
      ["more `super`s than there are modules", "super::super::super::color::Color"],
    ])("gives none for %s", async (_what, clause) => {
      expect(await edgesOfUse(clause)).toEqual([]);
    });

    it("gives none for an external crate a sibling module is named like", async () => {
      expect(await edgesOf({ ...SHOP, "src/log.rs": "pub fn info() {}\n", "src/app.rs": "use log::info;\n" })).toEqual(
        [],
      );
    });

    it.each(["pub ", "pub(crate) "])("gives none for a `%suse` of an external crate", async (visibility) => {
      expect(await edgesOfUse("serde::Serialize", { visibility })).toEqual([]);
    });

    it("gives none for a macro an external crate exports, whatever macro the project has by that name", async () => {
      const extra = { "src/color.rs": "#[macro_export]\nmacro_rules! shout {\n    () => {};\n}\n" };
      expect(await edgesOfUse("noise::shout", { extra })).toEqual([]);
    });

    it("takes no proof from a namesake of another language", () => {
      const symbolTable = new InMemoryGlobalSymbolTable();
      symbolTable.upsertFile("src/lib.rs", []);
      symbolTable.upsertFile("src/app.rs", []);
      symbolTable.upsertFile("src/log.rs", []);
      const log = { symbolId: "log", fqName: "log", shortName: "log", scope: [] };
      symbolTable.upsertFile("src/log.rb", [{ ...log, relPath: "src/log.rb", symbolKind: "module" }]);
      const imports = [{ importText: "log::info", startLine: 1 }];
      const extraction = { relPath: "src/app.rs", language: "rust", imports, chunks: [], fileScope: [] };
      const ctx = { callerFile: "src/app.rs", callerScope: [], imports, symbolTable };
      expect(languageFactory.create("rust").resolver?.resolveFileEdges?.(extraction, ctx, [])).toEqual([]);
    });

    it("does not follow a `#[path]` module", async () => {
      const edges = await edgesOfUse("crate::imp::Thing", {
        extra: {
          "src/lib.rs": 'pub mod app;\n#[path = "unix_imp.rs"]\nmod imp;\n',
          "src/unix_imp.rs": "pub struct Thing;\n",
        },
      });
      expect(edges).toEqual([]);
    });

    it("gives none for a `mod` declaration or for the file itself", async () => {
      expect(
        await edgesOf({
          ...SHOP,
          "src/app.rs": "pub enum Mode {\n    On,\n}\nuse crate::app::Mode;\nuse self::Mode::*;\n",
        }),
      ).toEqual([]);
    });

    it("gives none for a name of a crate root that two roots fit equally", async () => {
      const edges = await edgesOf({
        ...SHOP,
        "src/main.rs": "mod app;\nfn main() {}\n",
        "src/app.rs": "use crate::VERSION;\n",
      });
      expect(edges).toEqual([]);
    });
  });
});
