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
      const edges = await edgesOfUse("crate::Generated", { extra: facade("pub use store::*;") });
      expect(edges.filter((edge) => edge.startsWith("src/app.rs"))).toEqual(fromApp("crate::Generated", "src/lib.rs"));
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

  /** Findings of the first review and of the nushell / tikv runs. */
  describe("what declares a name", () => {
    const facade = (body: string): Record<string, string> => ({ "src/lib.rs": `pub mod app;\nmod store;\n${body}\n` });
    const appEdges = async (clause: string, extra: Record<string, string>): Promise<string[]> =>
      (await edgesOfUse(clause, { extra })).filter((edge) => edge.startsWith("src/app.rs"));

    it("takes no `impl` block for the declaration of its type (nushell ShellError)", async () => {
      const extra = {
        ...facade(
          "mod convert;\nmod plugin;\npub use convert::*;\npub use plugin::*;\npub use store::*;\nimpl From<u8> for Db {}",
        ),
        "src/convert.rs": "use crate::Db;\npub struct Failure;\nimpl From<Failure> for Db {}\n",
        "src/plugin.rs": "use crate::Db;\nimpl Db {\n    pub fn load() {}\n}\n",
      };
      expect(await appEdges("crate::Db", extra)).toEqual(fromApp("crate::Db", STORE));
    });

    it("sees the declaration below an `impl` block of the same file", async () => {
      const extra = {
        ...facade("pub use store::*;"),
        [STORE]: "pub mod disk;\nimpl Late {\n    pub fn new() {}\n}\npub struct Late;\n",
      };
      expect(await appEdges("crate::Late", extra)).toEqual(fromApp("crate::Late", STORE));
    });

    it.each([
      ["a type alias", "Alias"],
      ["a const", "MAX"],
      ["a static", "NAME"],
    ])("follows %s through a glob `pub use` (tikv CF_DEFAULT)", async (_kind, name) => {
      const clause = `crate::${name}`;
      expect(await appEdges(clause, facade("pub use store::*;"))).toEqual(fromApp(clause, STORE));
    });

    it("does not follow a glob `pub use` to an associated const or one of an inline module", async () => {
      const store =
        "pub mod disk;\npub struct Db;\nimpl Db {\n    pub const SIZE: usize = 1;\n}\nmod deep {\n    pub const SIZE: usize = 2;\n}\n";
      const extra = { ...facade("pub use store::*;"), [STORE]: store };
      expect(await appEdges("crate::SIZE", extra)).toEqual(fromApp("crate::SIZE", "src/lib.rs"));
    });

    it("keeps the module file for a name it does not declare, and nothing for a path below that name", async () => {
      expect(await edgesOfUse("crate::store::Generated")).toEqual(fromApp("crate::store::Generated", STORE));
      expect(await edgesOfUse("crate::store::Generated::Deep")).toEqual([]);
    });

    it("tells `name.rs` from `name/mod.rs` by the declaration, and gives none without one", async () => {
      const extra = { "src/store.rs": "pub struct Flat;\n" };
      expect(await edgesOfUse("crate::store::Flat", { extra })).toEqual(fromApp("crate::store::Flat", "src/store.rs"));
      expect(await edgesOfUse("crate::store::Generated", { extra })).toEqual([]);
    });

    const macroIn = (attribute: string): string => `${attribute}macro_rules! debug {\n    () => {};\n}\n`;

    it("does not follow a macro without `#[macro_export]`", async () => {
      const extra = { "src/color.rs": macroIn("") };
      expect(await edgesOfUse("crate::debug", { extra })).toEqual(fromApp("crate::debug", "src/lib.rs"));
    });

    it("prefers a named `pub use` to a macro of that name", async () => {
      const extra = {
        "src/lib.rs": "pub mod app;\nmod color;\npub use tracing::debug;\n",
        "src/color.rs": macroIn("#[macro_export]\n"),
      };
      expect(await appEdges("crate::debug", extra)).toEqual(fromApp("crate::debug", "src/lib.rs"));
    });

    it("does not read the `pub use` of an inline module as the file's own", async () => {
      const extra = facade("mod hidden {\n    pub use crate::store::*;\n}");
      expect(await appEdges("crate::Db", extra)).toEqual(fromApp("crate::Db", "src/lib.rs"));
    });
  });

  describe("a name no file declares", () => {
    const facade = (body: string): Record<string, string> => ({
      "src/lib.rs": `pub mod app;\nmod plugin;\nmod store;\n${body}\n`,
      "src/plugin.rs": "",
    });
    const appEdges = async (clause: string, extra: Record<string, string>): Promise<string[]> =>
      (await edgesOfUse(clause, { extra })).filter((edge) => edge.startsWith("src/app.rs"));
    const bitflags = "pub mod disk;\nbitflags! {\n    pub struct Flags: u64 {}\n}\n";
    const inherent = "impl Flags {\n    pub fn check() {}\n}\n";
    const ofTrait = "impl From<u8> for Flags {\n    fn from(_: u8) -> Self {}\n}\n";
    const globs = "pub use plugin::*;\npub use store::*;";

    it("takes the one inherent `impl` for the declaration of a type a macro makes (tikv WriteBatchFlags)", async () => {
      const extra = { ...facade(globs), [STORE]: bitflags + inherent };
      expect(await appEdges("crate::Flags", extra)).toEqual(fromApp("crate::Flags", STORE));
      expect(await appEdges("crate::Flags::ONE", extra)).toEqual(fromApp("crate::Flags::ONE", STORE));
    });

    it("never takes an `impl Trait for` for the declaration", async () => {
      const alone = { ...facade(globs), "src/plugin.rs": ofTrait };
      expect(await appEdges("crate::Flags", alone)).toEqual(fromApp("crate::Flags", "src/lib.rs"));
      const beside = { ...alone, [STORE]: bitflags + inherent };
      expect(await appEdges("crate::Flags", beside)).toEqual(fromApp("crate::Flags", STORE));
    });

    it("keeps the module file where inherent `impl` blocks of two files fit", async () => {
      const extra = { ...facade(globs), "src/plugin.rs": inherent, [STORE]: bitflags + inherent };
      expect(await appEdges("crate::Flags", extra)).toEqual(fromApp("crate::Flags", "src/lib.rs"));
    });

    it("counts no inherent `impl` the path does not reach", async () => {
      const extra = { ...facade("pub use store::*;"), "src/plugin.rs": inherent };
      expect(await appEdges("crate::Flags", extra)).toEqual(fromApp("crate::Flags", "src/lib.rs"));
    });

    it("follows a named `pub use` to the module it names (tikv GLOBAL_TRACKERS)", async () => {
      const extra = facade("pub use self::store::{GLOBAL, Other as Renamed};");
      expect(await appEdges("crate::GLOBAL", extra)).toEqual(fromApp("crate::GLOBAL", STORE));
      expect(await appEdges("crate::Renamed", extra)).toEqual(fromApp("crate::Renamed", STORE));
      expect(await appEdges("crate::Other", extra)).toEqual(fromApp("crate::Other", "src/lib.rs"));
    });

    it("follows a named `pub use` a glob reaches, though the glob itself proves nothing", async () => {
      const extra = { ...facade("pub use plugin::*;"), "src/plugin.rs": "pub use crate::store::GLOBAL;\n" };
      expect(await appEdges("crate::GLOBAL", extra)).toEqual(fromApp("crate::GLOBAL", STORE));
      expect(await appEdges("crate::Missing", extra)).toEqual(fromApp("crate::Missing", "src/lib.rs"));
    });

    it("keeps the file whose `pub use` names an item of an external crate, whatever a glob brings", async () => {
      const extra = { ...facade("pub use bits::Flags;\npub use store::*;"), [STORE]: bitflags + inherent };
      expect(await appEdges("crate::Flags", extra)).toEqual(fromApp("crate::Flags", "src/lib.rs"));
    });

    it("keeps the re-exporting file where two named `pub use`s fit, and gives a glob on the name no edge", async () => {
      const twice = facade("#[cfg(unix)]\npub use plugin::GLOBAL;\n#[cfg(windows)]\npub use store::GLOBAL;");
      expect(await appEdges("crate::GLOBAL", twice)).toEqual(fromApp("crate::GLOBAL", "src/lib.rs"));
      expect(await appEdges("crate::GLOBAL::*", facade("pub use store::GLOBAL;"))).toEqual([]);
    });
  });

  describe("which `use` binds a head", () => {
    it("keeps a `use` of a function body inside that body", async () => {
      const inBody = (rest: string): string => `fn one() {\n    use crate::store;\n${rest}}\n`;
      expect(await edgesOf({ ...SHOP, "src/app.rs": `${inBody("    use store::disk::Disk;\n")}` })).toEqual([
        "src/app.rs -> src/store/disk.rs [store::disk::Disk]",
        "src/app.rs -> src/store/mod.rs [crate::store]",
      ]);
      expect(
        await edgesOf({ ...SHOP, "src/app.rs": `${inBody("")}fn two() {\n    use store::disk::Disk;\n}\n` }),
      ).toEqual(["src/app.rs -> src/store/mod.rs [crate::store]"]);
    });

    it("lets a function body read a binding of the module", async () => {
      const app = "use crate::store;\nfn two() {\n    use store::disk::Disk;\n}\n";
      expect(await edgesOf({ ...SHOP, "src/app.rs": app })).toContain(
        "src/app.rs -> src/store/disk.rs [store::disk::Disk]",
      );
    });

    it("reads the other bindings from the caller's whole import list when it is handed one import", () => {
      const symbolTable = new InMemoryGlobalSymbolTable();
      for (const relPath of ["src/lib.rs", "src/app.rs", "src/store/mod.rs", "src/store/disk.rs"]) {
        symbolTable.upsertFile(relPath, []);
      }
      const targetsFor = (binding: string): string[] | undefined => {
        const one = { importText: "store::disk::Disk", startLine: 3 };
        const imports = [{ importText: binding, startLine: 1 }, one];
        const extraction = { relPath: "src/app.rs", language: "rust", imports: [one], chunks: [], fileScope: [] };
        const ctx = { callerFile: "src/app.rs", callerScope: [], imports, symbolTable };
        const edges = languageFactory.create("rust").resolver?.resolveFileEdges?.(extraction, ctx, []);
        return edges?.map((edge) => edge.targetRelPath);
      };
      expect(targetsFor("crate::store")).toEqual(["src/store/disk.rs"]);
      expect(targetsFor("crate::other")).toEqual([]);
    });
  });

  describe("crate roots by Cargo location", () => {
    it("reads a `main.rs` below a module as a module (nu_plugin_example)", async () => {
      const edges = await edgesOf({
        "crates/plugin/Cargo.toml": cargoToml("nu_plugin_example"),
        "crates/plugin/src/lib.rs":
          "mod commands;\nmod example;\npub use commands::*;\npub use example::ExamplePlugin;\nimpl Plugin for ExamplePlugin {}\n",
        "crates/plugin/src/main.rs": "use nu_plugin_example::ExamplePlugin;\nfn main() {}\n",
        "crates/plugin/src/example.rs": "pub struct ExamplePlugin;\n",
        "crates/plugin/src/commands/mod.rs": "mod main;\nmod one;\npub use main::Main;\npub use one::One;\n",
        "crates/plugin/src/commands/main.rs": "use crate::ExamplePlugin;\npub struct Main;\n",
        "crates/plugin/src/commands/one.rs": "use crate::ExamplePlugin;\npub struct One;\n",
      });
      expect(edges.filter((edge) => edge.includes("ExamplePlugin"))).toEqual([
        "crates/plugin/src/commands/main.rs -> crates/plugin/src/example.rs [crate::ExamplePlugin]",
        "crates/plugin/src/commands/one.rs -> crates/plugin/src/example.rs [crate::ExamplePlugin]",
        "crates/plugin/src/lib.rs -> crates/plugin/src/example.rs [example::ExamplePlugin]",
        "crates/plugin/src/main.rs -> crates/plugin/src/example.rs [nu_plugin_example::ExamplePlugin]",
      ]);
    });

    it.each(["src/bin/tool", "examples/tool", "benches/tool"])("roots a crate at %s/main.rs", async (dir) => {
      const edges = await edgesOf({
        ...SHOP,
        [`${dir}/main.rs`]: "mod args;\nfn main() {}\n",
        [`${dir}/args.rs`]: "use crate::PORT;\nuse crate::color::Color;\n",
      });
      expect(edges).toEqual([`${dir}/args.rs -> ${dir}/main.rs [crate::PORT]`]);
    });

    it("roots a crate at the `path` of a `[[bin]]` table", async () => {
      const edges = await edgesOf({
        "Cargo.toml": cargoToml("shop", '\n[[bin]]\nname = "server"\npath = "src/server.rs"\n'),
        "src/lib.rs": "pub mod color;\n",
        "src/color.rs": "use crate::TINT;\n",
        "src/server.rs": "mod args;\nfn main() {}\n",
        "src/args.rs": "use crate::PORT;\n",
      });
      expect(edges).toEqual(["src/args.rs -> src/server.rs [crate::PORT]", "src/color.rs -> src/lib.rs [crate::TINT]"]);
    });

    it("gives no undeclared name to a root that does not declare the importer's module", async () => {
      const edges = await edgesOf({
        ...SHOP,
        "src/stray.rs": "use crate::PORT;\nuse crate::root_fn;\nuse super::PORT as P;\n",
      });
      expect(edges).toEqual(["src/stray.rs -> src/lib.rs [crate::root_fn]"]);
    });

    it("keeps a module directory out of a crate rooted at a file inside it", async () => {
      const edges = await edgesOf({
        ...SHOP,
        "Cargo.toml": cargoToml("shop", '\n[[test]]\nname = "probe"\npath = "src/store/probe.rs"\n'),
        "src/store/probe.rs": "fn main() {}\n",
        "src/store/disk.rs": "use crate::color::Color;\nuse super::MAX;\n",
      });
      expect(edges).toEqual([
        "src/store/disk.rs -> src/color.rs [crate::color::Color]",
        "src/store/disk.rs -> src/store/mod.rs [super::MAX]",
      ]);
    });

    it("reads the target directories from the package, wherever the repository keeps it", async () => {
      const edges = await edgesOf({
        "src/rust/foo/Cargo.toml": cargoToml("foo"),
        "src/rust/foo/src/lib.rs": "pub mod color;\n",
        "src/rust/foo/src/color.rs": "pub struct Color;\n",
        "src/rust/foo/examples/x.rs":
          "mod common;\nuse crate::color::Color;\nuse foo::color::Color as Tint;\nuse common::HELP;\nfn main() {}\n",
        "src/rust/foo/examples/common/mod.rs": "pub const HELP: usize = 1;\n",
      });
      expect(edges).toEqual([
        "src/rust/foo/examples/x.rs -> src/rust/foo/examples/common/mod.rs [common::HELP]",
        "src/rust/foo/examples/x.rs -> src/rust/foo/src/color.rs [foo::color::Color as Tint]",
      ]);
    });
  });

  describe("a root that does not declare the importer's module", () => {
    /** `src/commands` is a module a macro declares, with the root file of a binary inside it. */
    const binInModule = (libItem: string, toolItem: string, use: string): Record<string, string> => ({
      "Cargo.toml": cargoToml("shop", '\n[[bin]]\nname = "tool"\npath = "src/commands/tool.rs"\n'),
      "src/lib.rs": `m! {\n    pub mod commands;\n}\npub mod errs;\n${libItem}\n`,
      "src/errs.rs": "",
      "src/commands/mod.rs": "",
      "src/commands/tool.rs": `${toolItem}\nfn main() {}\n`,
      "src/commands/other.rs": `use ${use};\n`,
    });

    it("does not prefer the nearest of two roots that could answer", async () => {
      const config = "pub struct Config;";
      expect(await edgesOf(binInModule(config, config, "crate::Config"))).toEqual([]);
      expect(await edgesOf(binInModule("pub use errs::Config;", config, "crate::Config"))).toEqual([
        "src/lib.rs -> src/errs.rs [errs::Config]",
      ]);
    });

    it.each([
      ["the library", "pub struct Config;", "", "crate::Config", "src/lib.rs"],
      ["the binary", "", "pub struct Config;", "crate::Config", "src/commands/tool.rs"],
      ["the library, by a module path", "", "pub struct Config;", "crate::errs::Config", "src/errs.rs"],
    ])("goes to %s when only that root could answer", async (_which, libItem, toolItem, use, target) => {
      expect(await edgesOf(binInModule(libItem, toolItem, use))).toEqual([
        `src/commands/other.rs -> ${target} [${use}]`,
      ]);
    });

    it("gives none for a name neither root holds", async () => {
      expect(await edgesOf(binInModule("", "", "crate::Config"))).toEqual([]);
    });

    it("takes a named `pub use` for proof (a module `cfg_if!` declares)", async () => {
      const edges = await edgesOf({
        "Cargo.toml": cargoToml("shop"),
        "src/lib.rs":
          "cfg_if! {\n    if #[cfg(unix)] {\n        mod plat;\n    }\n}\nmod errs;\npub use errs::GenErr;\npub use log::Level;\n",
        "src/errs.rs": "",
        "src/plat/mod.rs": "",
        "src/plat/unix.rs": "use crate::GenErr;\nuse crate::Level;\nuse crate::Missing;\n",
      });
      expect(edges.filter((edge) => edge.startsWith("src/plat"))).toEqual([
        "src/plat/unix.rs -> src/errs.rs [crate::GenErr]",
        "src/plat/unix.rs -> src/lib.rs [crate::Level]",
      ]);
    });
  });

  describe("renamed dependencies", () => {
    const logging = {
      "my-log/Cargo.toml": cargoToml("my-log"),
      "my-log/src/lib.rs": "pub fn info() {}\n",
      "a/Cargo.toml": cargoToml("a", '\n[dependencies]\nlog = { package = "my-log", path = "../my-log" }\n'),
      "a/src/lib.rs": "use log::info;\n",
      "b/Cargo.toml": cargoToml("b", '\n[dependencies]\nlog = "0.4"\n'),
      "b/src/lib.rs": "use log::info;\n",
    };

    it("reads a renamed dependency in the member that renames it, and in no other", async () => {
      expect(await edgesOf(logging)).toEqual(["a/src/lib.rs -> my-log/src/lib.rs [log::info]"]);
    });

    it("lets a member's own rename win over a member crate of that name", async () => {
      const edges = await edgesOf({
        ...logging,
        "log/Cargo.toml": cargoToml("log"),
        "log/src/lib.rs": "pub fn info() {}\n",
      });
      expect(edges).toEqual([
        "a/src/lib.rs -> my-log/src/lib.rs [log::info]",
        "b/src/lib.rs -> log/src/lib.rs [log::info]",
      ]);
    });

    it("reads a rename of `[workspace.dependencies]` in every member below it", async () => {
      const edges = await edgesOf({
        "ws/Cargo.toml":
          '[workspace]\nmembers = ["a", "my-log"]\n\n[workspace.dependencies]\nlog = { package = "my-log", path = "my-log" }\n',
        "ws/my-log/Cargo.toml": cargoToml("my-log"),
        "ws/my-log/src/lib.rs": "pub fn info() {}\n",
        "ws/a/Cargo.toml": cargoToml("a", "\n[dependencies]\nlog = { workspace = true }\n"),
        "ws/a/src/lib.rs": "use log::info;\n",
        "outside/Cargo.toml": cargoToml("outside", '\n[dependencies]\nlog = "0.4"\n'),
        "outside/src/lib.rs": "use log::info;\n",
      });
      expect(edges).toEqual(["ws/a/src/lib.rs -> ws/my-log/src/lib.rs [log::info]"]);
    });
  });

  describe("a rename of `[workspace.dependencies]`", () => {
    const edgesOfMember = async (dependencies: string, extra: Record<string, string> = {}): Promise<string[]> =>
      edgesOf({
        "Cargo.toml":
          '[workspace]\nmembers = ["a", "my-log"]\n\n[workspace.dependencies]\ntrace = { package = "my-log", path = "my-log" }\n',
        "my-log/Cargo.toml": cargoToml("my-log"),
        "my-log/src/lib.rs": "pub fn info() {}\n",
        "a/Cargo.toml": cargoToml("a", `\n${dependencies}\n`),
        "a/src/lib.rs": "use trace::info;\n",
        ...extra,
      });
    const TO_MY_LOG = ["a/src/lib.rs -> my-log/src/lib.rs [trace::info]"];

    it.each([
      ["[dependencies]\ntrace = { workspace = true }"],
      ['[dependencies]\ntrace = { features = ["x"], workspace = true } # shared'],
      ["[dependencies]\ntrace.workspace = true"],
      ["[dependencies.trace]\nworkspace = true"],
      ['[dependencies]\ntrace = { workspace = true, features = [\n  "std",\n] }'],
      ['[dependencies]\ntrace = { features = [\n  "std", # default\n], workspace = true }\nlog = "0.4"'],
      ["[dev-dependencies]\ntrace = { workspace = true }"],
      ["[target.'cfg(unix)'.dependencies]\ntrace.workspace = true"],
    ])("holds in a member that writes %j", async (dependencies) => {
      expect(await edgesOfMember(dependencies)).toEqual(TO_MY_LOG);
    });

    it.each([
      ['[dependencies]\ntrace = "1"'],
      ['[dependencies]\ntrace = { version = "1", workspace = false }'],
      ["[dependencies]\nother = { workspace = true }"],
      ["[lints]\ntrace = { workspace = true }"],
      [""],
    ])("does not hold in a member that writes %j", async (dependencies) => {
      expect(await edgesOfMember(dependencies)).toEqual([]);
    });

    it("wins over a member crate of that name where it holds", async () => {
      const extra = { "trace/Cargo.toml": cargoToml("trace"), "trace/src/lib.rs": "pub fn info() {}\n" };
      expect(await edgesOfMember("[dependencies]\ntrace.workspace = true", extra)).toEqual(TO_MY_LOG);
      expect(await edgesOfMember('[dependencies]\ntrace = { path = "../trace" }', extra)).toEqual([
        "a/src/lib.rs -> trace/src/lib.rs [trace::info]",
      ]);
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
