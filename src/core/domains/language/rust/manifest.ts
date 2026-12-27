/**
 * Rust's crate manifest (bd tea-rags-mcp-sjego) — which file declares a crate
 * and how to read the crate's import name and root file out of one. Pure: the
 * directory walk that finds the files is the filesystem adapter's
 * (`adapters/filesystem/dependency-manifests.ts#readManifestFiles`), the same
 * split Go's `manifest.ts` keeps for `go.mod`.
 *
 * Deliberately NOT a `DependencyManifestSource`, for Go's reason: the fact the
 * resolver needs is not a dependency name but a crate name bound to the
 * directory its Cargo.toml sits in — ripgrep's `grep_matcher` lives in
 * `crates/matcher`.
 */

/** The one file name that declares a Cargo package. */
export const RUST_CRATE_MANIFEST_FILE = "Cargo.toml";

/**
 * Directories the Cargo.toml walk skips on top of the shared manifest walk's
 * own ignore list. `vendor/` is where `cargo vendor` copies every dependency's
 * Cargo.toml, and `target/` where `cargo package` unpacks one — both would
 * read a dependency as a workspace member.
 */
export const RUST_CRATE_WALK_IGNORED_DIRS: ReadonlySet<string> = new Set(["vendor", "target"]);

/** What a package manifest says about the crate other crates import. */
export interface RustCrateManifest {
  /** The name a `use` path spells: `[lib] name`, else `[package] name` with `-` normalised to `_`. */
  crateName: string;
  /** The crate root file, relative to the manifest's directory: `[lib] path`, else `src/lib.rs`. */
  rootFile: string;
}

const RUST_DEFAULT_CRATE_ROOT_FILE = "src/lib.rs";

/** A `[table]` header — `[[array]]` tables never match, so a `[[bin]] name` is never read as the package's. */
const TOML_TABLE_HEADER = /^\[\s*([A-Za-z0-9_.-]+)\s*\]$/;
const TOML_ARRAY_TABLE_HEADER = /^\[\[.*\]\]$/;
const TOML_TARGET_ARRAY_TABLE_HEADER = /^\[\[\s*(?:bin|test|example|bench)\s*\]\]$/;
const TOML_STRING_KEY = /^([A-Za-z0-9_-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/;

/**
 * The crate a Cargo.toml declares, or `undefined` for a manifest with no
 * `[package]` (a virtual workspace root). Reads only `name` and `path` from
 * the `[package]` and `[lib]` tables; the manifest is not source code, so a
 * line scan is the parser.
 */
export function parseRustCrateManifest(content: string): RustCrateManifest | undefined {
  const tables = readPackageAndLibTables(content);
  const packageName = tables.get("package")?.get("name");
  if (packageName === undefined || packageName.length === 0) return undefined;
  const lib = tables.get("lib");
  return {
    crateName: rustCrateNameOf(lib?.get("name") ?? packageName),
    rootFile: (lib?.get("path") ?? RUST_DEFAULT_CRATE_ROOT_FILE).replace(/^\.\//, ""),
  };
}

/**
 * The target root files a Cargo.toml sets EXPLICITLY, relative to the
 * manifest's directory: `[lib] path` and the `path` of every `[[bin]]`,
 * `[[test]]`, `[[example]]` and `[[bench]]` table. A target Cargo discovers by
 * location (`src/lib.rs`, `src/bin/*.rs`, …) carries no `path` and is not
 * listed.
 */
export function parseRustTargetRootFiles(content: string): string[] {
  const rootFiles: string[] = [];
  let inTargetTable = false;
  for (const raw of content.split("\n")) {
    const line = raw.trim();
    if (line.startsWith("[")) {
      inTargetTable = TOML_TARGET_ARRAY_TABLE_HEADER.test(line) || TOML_TABLE_HEADER.exec(line)?.[1] === "lib";
      continue;
    }
    const entry = inTargetTable ? TOML_STRING_KEY.exec(line) : null;
    if (entry?.[1] === "path") rootFiles.push((entry[2] ?? entry[3] ?? "").replace(/^\.\//, ""));
  }
  return rootFiles;
}

/** The `[package] name` a Cargo.toml declares, verbatim (`servo-webxr-api`), or `undefined` for a virtual root. */
export function parseRustPackageName(content: string): string | undefined {
  const packageName = readPackageAndLibTables(content).get("package")?.get("name");
  return packageName === undefined || packageName.length === 0 ? undefined : packageName;
}

/** The name a `use` path spells for a crate, package or dependency key: `-` normalised to `_`. */
export function rustCrateNameOf(name: string): string {
  return name.replace(/-/g, "_");
}

/**
 * A dependency declared under a name other than its package's:
 * `webxr-api = { package = "servo-webxr-api", path = "components/shared/webxr" }`.
 * Dependents import the crate under the KEY, so `use webxr_api::…` names the
 * `servo-webxr-api` package.
 */
export interface RustDependencyRename {
  /** The dependency key as a `use` path spells it (`webxr_api`). */
  alias: string;
  /** The `package` it renames, verbatim (`servo-webxr-api`). */
  packageName: string;
  /** The `path` key, relative to the declaring manifest's directory, when one is given. */
  path?: string;
  /** Declared in `[workspace.dependencies]`, so the members below the manifest inherit it. */
  workspace?: true;
}

/**
 * `[dependencies]`, `[dev-dependencies]`, `[build-dependencies]`, their
 * `[target.'cfg(..)'.…]` and `[workspace.…]` forms, optionally narrowed to one
 * dependency (`[dependencies.webxr-api]`, captured in group 1).
 */
const RUST_DEPENDENCY_TABLE =
  /^(?:workspace\.|target\..+\.)?(?:dev[-_]|build[-_])?dependencies(?:\.([A-Za-z0-9_-]+|"[^"]+"))?$/;
const TOML_ANY_TABLE_HEADER = /^\[\s*([^\]]+?)\s*\]\s*(?:#.*)?$/;
const TOML_INLINE_TABLE_ENTRY = /^([A-Za-z0-9_-]+)\s*=\s*\{(.*)\}/;
const TOML_INLINE_STRING_KEY = (key: string): RegExp =>
  new RegExp(`(?:^|[{,\\s])${key}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`);

const TOML_INLINE_WORKSPACE_TRUE = /(?:^|[{,\s])workspace\s*=\s*true\b/;
/** `x = { features = [` whose array goes on below: the only way an inline table spans lines. */
const TOML_INLINE_TABLE_LEFT_OPEN = /^([A-Za-z0-9_-]+)\s*=\s*\{([^}]*)$/;
const TOML_WORKSPACE_TRUE = /^workspace\s*=\s*true\b/;
const TOML_DOTTED_WORKSPACE_TRUE = /^([A-Za-z0-9_-]+)\.workspace\s*=\s*true\b/;

/** One dependency a manifest gives a table: `{ … }` inline, a `[dependencies.x]` sub-table or a dotted key. */
interface RustDependencyEntry {
  /** The key as written. */
  key: string;
  /** Its string values, by key. */
  values: Map<string, string>;
  /** Written in `[workspace.dependencies]`. */
  workspace: boolean;
  /** It says `workspace = true`: the declaration is the workspace's. */
  inherited: boolean;
}

/**
 * Every renamed dependency a Cargo.toml declares, in any dependency table —
 * inline (`alias = { package = "real", … }`) or as a sub-table
 * (`[dependencies.alias]` + `package = "real"`). An entry without `package`
 * is no rename: `alias = { workspace = true }` inherits the
 * `[workspace.dependencies]` declaration, which the root manifest carries.
 */
export function parseRustDependencyRenames(content: string): RustDependencyRename[] {
  return readDependencyEntries(content).flatMap(({ key, values, workspace }) => {
    const packageName = values.get("package");
    if (packageName === undefined || packageName.length === 0) return [];
    const path = values.get("path");
    return [
      { alias: rustCrateNameOf(key), packageName, ...(path ? { path } : {}), ...(workspace ? { workspace } : {}) },
    ];
  });
}

/** The dependencies a Cargo.toml takes from its workspace (`log = { workspace = true }`), as a `use` path spells them. */
export function parseRustInheritedDependencies(content: string): string[] {
  return readDependencyEntries(content)
    .filter((entry) => entry.inherited && !entry.workspace)
    .map((entry) => rustCrateNameOf(entry.key));
}

function readDependencyEntries(content: string): RustDependencyEntry[] {
  const dependencyEntries: RustDependencyEntry[] = [];
  let inDependencies = false;
  let workspace = false;
  let subTable: RustDependencyEntry | undefined;
  let openInlineTable: RustDependencyEntry | undefined;
  for (const raw of content.split("\n")) {
    const line = raw.trim();
    if (openInlineTable !== undefined) {
      openInlineTable.inherited ||= TOML_INLINE_WORKSPACE_TRUE.test(line);
      if (line.includes("}")) openInlineTable = undefined;
      continue;
    }
    if (line.startsWith("[")) {
      subTable = undefined;
      const header = TOML_ARRAY_TABLE_HEADER.test(line) ? undefined : TOML_ANY_TABLE_HEADER.exec(line)?.[1];
      const table = header === undefined ? null : RUST_DEPENDENCY_TABLE.exec(header);
      inDependencies = table !== null && table[1] === undefined;
      workspace = header?.startsWith("workspace.") ?? false;
      if (table?.[1] !== undefined) {
        subTable = { key: table[1].replace(/"/g, ""), values: new Map(), workspace, inherited: false };
        dependencyEntries.push(subTable);
      }
      continue;
    }
    if (subTable !== undefined) {
      const stringKey = TOML_STRING_KEY.exec(line);
      if (stringKey) subTable.values.set(stringKey[1], stringKey[2] ?? stringKey[3] ?? "");
      if (TOML_WORKSPACE_TRUE.test(line)) subTable.inherited = true;
      continue;
    }
    if (!inDependencies) continue;
    const inline = TOML_INLINE_TABLE_ENTRY.exec(line);
    if (inline) {
      const inherited = TOML_INLINE_WORKSPACE_TRUE.test(inline[2]);
      dependencyEntries.push({ key: inline[1], values: inlineStringKeys(inline[2]), workspace, inherited });
    }
    const leftOpen = TOML_INLINE_TABLE_LEFT_OPEN.exec(line);
    if (leftOpen) {
      // Only `workspace` is read across lines: a rename written this way stays unread, as call resolution knows it.
      const inherited = TOML_INLINE_WORKSPACE_TRUE.test(leftOpen[2]);
      openInlineTable = { key: leftOpen[1], values: new Map(), workspace, inherited };
      dependencyEntries.push(openInlineTable);
    }
    const dotted = TOML_DOTTED_WORKSPACE_TRUE.exec(line);
    if (dotted) dependencyEntries.push({ key: dotted[1], values: new Map(), workspace, inherited: true });
  }
  return dependencyEntries;
}

function inlineStringKeys(body: string): Map<string, string> {
  const values = new Map<string, string>();
  for (const key of ["package", "path"]) {
    const match = TOML_INLINE_STRING_KEY(key).exec(body);
    if (match) values.set(key, match[1] ?? match[2] ?? "");
  }
  return values;
}

/** The `[package]` and `[lib]` string keys; `[[array]]` tables and every other table are skipped. */
function readPackageAndLibTables(content: string): Map<string, Map<string, string>> {
  const tables = new Map<string, Map<string, string>>();
  let current: Map<string, string> | undefined;
  for (const raw of content.split("\n")) {
    const line = raw.trim();
    if (line.startsWith("[")) {
      const header = TOML_ARRAY_TABLE_HEADER.test(line) ? undefined : TOML_TABLE_HEADER.exec(line)?.[1];
      current = header === "package" || header === "lib" ? new Map() : undefined;
      if (header !== undefined && current !== undefined) tables.set(header, current);
      continue;
    }
    const entry = current === undefined ? null : TOML_STRING_KEY.exec(line);
    if (entry) current?.set(entry[1], entry[2] ?? entry[3] ?? "");
  }
  return tables;
}
