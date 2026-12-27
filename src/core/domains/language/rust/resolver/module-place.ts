/**
 * Where a Rust module sits on disk (bd tea-rags-mcp-d9z2r.1): the file holding
 * it and the directory its child modules live in. Read from the symbol table's
 * file set and the workspace crate map, never from the disk.
 *
 * A crate root's children sit beside it (`src/lib.rs` → `src/a.rs`), as a
 * `mod.rs`'s do; any other module file `a.rs` keeps them in `a/`. Roots are
 * `lib.rs`, `main.rs`, the file a `[lib] path` names, and every file directly
 * in a Cargo target directory (`src/bin`, `tests`, `examples`, `benches`).
 * What a target includes with `mod` belongs to that target's crate, so nothing
 * climbs out of such a directory into the library.
 */

import type { CallContext } from "../../../../contracts/types/codegraph.js";
import { lookupRustSymbolsByShortName, parentDir, rustModuleFileKnown } from "./strategies/shared.js";
import { rustWorkspaceCratesOf } from "./workspace-crates.js";

export interface RustModulePlace {
  /** The directory the module's child modules live in. */
  readonly childDir: string;
  /** The known files that may hold the module: several only where two crate roots share a directory. */
  readonly files: readonly string[];
  readonly isCrateRoot: boolean;
}

const RUST_CRATE_ROOT_FILES = ["lib.rs", "main.rs"];
const RUST_TARGET_DIRS: ReadonlySet<string> = new Set(["tests", "examples", "benches"]);

function joinPath(dir: string, name: string): string {
  return dir === "" ? name : `${dir}/${name}`;
}

function baseName(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

function moduleFilesAt(moduleDir: string, ctx: CallContext): string[] {
  if (moduleDir === "") return [];
  return [`${moduleDir}.rs`, `${moduleDir}/mod.rs`].filter((relPath) => rustModuleFileKnown(relPath, ctx));
}

/** Whether every file directly in `dir` is a crate of its own; a directory a module file owns is a module. */
function isCargoTargetDir(dir: string, ctx: CallContext): boolean {
  const inSource = parentDir(dir).split("/").includes("src");
  const named =
    baseName(dir) === "bin" ? baseName(parentDir(dir)) === "src" : RUST_TARGET_DIRS.has(baseName(dir)) && !inSource;
  return named && moduleFilesAt(dir, ctx).length === 0;
}

function crateRootFilesIn(dir: string, ctx: CallContext): string[] {
  const marked = RUST_CRATE_ROOT_FILES.map((name) => joinPath(dir, name));
  const declared = rustWorkspaceCratesOf(ctx)?.rootFilesIn(dir) ?? [];
  return [...new Set([...marked, ...declared])].filter((relPath) => rustModuleFileKnown(relPath, ctx));
}

function isCrateRootFile(relPath: string, ctx: CallContext): boolean {
  const dir = parentDir(relPath);
  return (
    RUST_CRATE_ROOT_FILES.includes(baseName(relPath)) ||
    crateRootFilesIn(dir, ctx).includes(relPath) ||
    isCargoTargetDir(dir, ctx)
  );
}

/** Whether `relPath` writes `mod name;` or `mod name { }` at its top level. */
export function rustFileDeclaresModule(relPath: string, name: string, ctx: CallContext): boolean {
  return [name, `r#${name}`].some((spelling) =>
    lookupRustSymbolsByShortName(ctx, spelling).some(
      (def) => def.relPath === relPath && def.symbolId === spelling && def.symbolKind === "module",
    ),
  );
}

/**
 * The crate root of `dir`, for a file below it. `lib.rs` beside `main.rs` makes
 * two crates over one directory: the root declaring the file's top module is
 * its crate, and where that settles nothing both stay.
 */
function crateRootPlace(dir: string, descendant: string, ctx: CallContext): RustModulePlace | undefined {
  const rootFiles = crateRootFilesIn(dir, ctx);
  if (rootFiles.length === 0) return undefined;
  const topModule = descendant
    .slice(dir === "" ? 0 : dir.length + 1)
    .split("/")[0]
    .replace(/\.rs$/, "");
  const declaring = rootFiles.filter((rootFile) => rustFileDeclaresModule(rootFile, topModule, ctx));
  return { childDir: dir, files: declaring.length > 0 ? declaring : rootFiles, isCrateRoot: true };
}

/** The module `relPath` holds. */
export function rustModulePlaceOf(relPath: string, ctx: CallContext): RustModulePlace {
  const dir = parentDir(relPath);
  const isCrateRoot = isCrateRootFile(relPath, ctx);
  const childDir = isCrateRoot || baseName(relPath) === "mod.rs" ? dir : relPath.replace(/\.rs$/, "");
  return { childDir, files: [relPath], isCrateRoot };
}

/**
 * The root of the crate `relPath` belongs to, or undefined when it cannot be
 * told: a file a test or example target includes. A crate whose root file no
 * marker names still has its module paths starting at `src/`.
 */
export function rustCrateRootPlaceOf(relPath: string, ctx: CallContext): RustModulePlace | undefined {
  const own = rustModulePlaceOf(relPath, ctx);
  if (own.isCrateRoot) return own;
  for (let dir = parentDir(relPath); ; dir = parentDir(dir)) {
    const root = crateRootPlace(dir, relPath, ctx);
    if (root !== undefined) return root;
    if (dir === "" || isCargoTargetDir(dir, ctx)) break;
  }
  const segments = relPath.split("/");
  const srcIndex = segments.lastIndexOf("src");
  if (srcIndex < 0 || isCargoTargetDir(segments.slice(0, srcIndex + 2).join("/"), ctx)) return undefined;
  return { childDir: segments.slice(0, srcIndex + 1).join("/"), files: [], isCrateRoot: true };
}

/** The module `super` names from `place`; a crate root has none, and what includes a target's file is unknown. */
export function rustParentModulePlace(place: RustModulePlace, ctx: CallContext): RustModulePlace | undefined {
  if (place.isCrateRoot || place.childDir === "") return undefined;
  const childDir = parentDir(place.childDir);
  if (isCargoTargetDir(childDir, ctx)) return undefined;
  return (
    crateRootPlace(childDir, place.childDir, ctx) ?? {
      childDir,
      files: moduleFilesAt(childDir, ctx),
      isCrateRoot: false,
    }
  );
}

/**
 * Follow `segments` from `place` as deep as module files go; `rest` is what no
 * module file accounts for: an item, an enum and its variant, an inline module.
 */
export function rustDescendModules(
  place: RustModulePlace,
  segments: readonly string[],
  ctx: CallContext,
): { place: RustModulePlace; rest: readonly string[] } {
  for (let depth = segments.length; depth > 0; depth--) {
    const childDir = joinPath(place.childDir, segments.slice(0, depth).join("/"));
    const files = moduleFilesAt(childDir, ctx);
    if (files.length > 0) return { place: { childDir, files, isCrateRoot: false }, rest: segments.slice(depth) };
  }
  return { place, rest: segments };
}
