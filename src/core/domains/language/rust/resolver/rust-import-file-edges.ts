/**
 * Rust `use` → file edges (bd tea-rags-mcp-d9z2r.1).
 *
 * One `use` can name several files, so the shared `resolveImportFileEdges`,
 * which asks for THE file of an import, does not fit. Each path of the
 * statement goes to the file declaring its item: the module file the path
 * descends to, or, through a `pub use`, the file the name comes from. A name
 * the table does not hold (a const, a static, a generated item) stays with the
 * module file the path names. A glob goes to the file of the module it opens.
 *
 * No edge: `std`, an external crate, a path no module file accounts for, two
 * files that fit equally well, the importing file itself, and `mod a;`, which
 * composes a crate and includes nothing.
 */

import { identifierEntry } from "../../../../contracts/identifier-record.js";
import type {
  CallContext,
  FileExtraction,
  GraphEdges,
  ImportRef,
  ModuleReexport,
} from "../../../../contracts/types/codegraph.js";
import { importFileEdge } from "../../kernel/index.js";
import { rustTextIsStdPathHead } from "../vocabulary/std-prelude.js";
import {
  rustCrateRootPlaceOf,
  rustDescendModules,
  rustFileDeclaresModule,
  rustModulePlaceOf,
  rustParentModulePlace,
  type RustModulePlace,
} from "./module-place.js";
import {
  lookupRustSymbolsByShortName,
  parentDir,
  rustDeclaresTypeAlias,
  rustMacroShortNameCandidates,
  rustModuleFileKnown,
} from "./strategies/shared.js";
import { rustUseLeafPaths, type RustUseLeafPath } from "./use-leaf-paths.js";
import { rustWorkspaceCratesOf } from "./workspace-crates.js";

/** How many `use` renames and re-exports one path may pass through. */
const RUST_USE_HOP_CAP = 4;

/** The module a path is written in: its file and, inside `mod x { }`, the inline modules around it. */
interface RustUseScope {
  readonly relPath: string;
  readonly inlinePath: readonly string[];
  /** The other `use` paths of the same module, which may bind the path's head. */
  readonly siblings: readonly RustUseLeafPath[];
}

interface RustUseFileTarget {
  readonly relPath: string;
  /** False when only the module file is known, not that it declares the name. */
  readonly declared: boolean;
}

/** One path's walk: hops left, and the names already looked for, so re-export cycles end. */
interface RustUseWalk {
  readonly ctx: CallContext;
  readonly hops: number;
  readonly visited: Set<string>;
}

type RustPathOrigin = Pick<RustUseLeafPath, "segments" | "glob" | "fromCrateNames">;

function soleTarget(targets: readonly RustUseFileTarget[], declared: boolean): RustUseFileTarget | undefined {
  const files = new Map(targets.filter((target) => target.declared === declared).map((t) => [t.relPath, t]));
  return files.size === 1 ? [...files.values()][0] : undefined;
}

export class RustImportFileEdgeResolver {
  resolveFileEdges(extraction: FileExtraction, ctx: CallContext): GraphEdges["fileEdges"] {
    const inlinePaths = new Map(
      (extraction.rustInlineModuleImports ?? []).map((inline) => [importSiteKey(inline), inline.modulePath]),
    );
    const uses = extraction.imports.map((imp) => ({
      imp,
      inlinePath: inlinePaths.get(importSiteKey(imp)) ?? [],
      leaves: rustUseLeafPaths(imp.importText),
    }));
    const siblingsOf = (inlinePath: readonly string[]): RustUseLeafPath[] =>
      uses.filter((use) => use.inlinePath.join("::") === inlinePath.join("::")).flatMap((use) => use.leaves);
    return uses.flatMap(({ imp, inlinePath, leaves }) => {
      const scope = { relPath: extraction.relPath, inlinePath, siblings: siblingsOf(inlinePath) };
      const targets = leaves.flatMap(
        (leaf) => this.targetOf(leaf, scope, { ctx, hops: RUST_USE_HOP_CAP, visited: new Set() })?.relPath ?? [],
      );
      return [...new Set(targets)]
        .filter((relPath) => relPath !== extraction.relPath)
        .map((relPath) => importFileEdge(relPath, imp));
    });
  }

  private targetOf(path: RustPathOrigin, scope: RustUseScope, walk: RustUseWalk): RustUseFileTarget | undefined {
    if (walk.hops < 0) return undefined;
    const [head, ...afterHead] = path.segments;
    if (path.fromCrateNames) return this.targetInCrate(head, afterHead, path.glob, walk);
    if (head === "crate") {
      const root = rustCrateRootPlaceOf(scope.relPath, walk.ctx);
      return root && this.targetUnder(root, afterHead, path.glob, walk);
    }
    if (head === "self" || head === "super") return this.targetInRelatives(path, scope, walk);
    const own = enclosingPlace(rustModulePlaceOf(scope.relPath, walk.ctx), scope.inlinePath);
    if (scope.inlinePath.length === 0 && rustFileDeclaresModule(scope.relPath, head, walk.ctx)) {
      return this.targetUnder(own, path.segments, path.glob, walk);
    }
    const binding = siblingBinding(head, scope.siblings);
    if (binding !== undefined) {
      const segments = [...binding.segments, ...afterHead];
      return this.targetOf({ ...binding, segments, glob: path.glob }, scope, { ...walk, hops: walk.hops - 1 });
    }
    return this.targetInCrate(head, afterHead, path.glob, walk);
  }

  /** `self::…` / `super::super::…`: climb the inline modules first, then the module files. */
  private targetInRelatives(
    path: RustPathOrigin,
    scope: RustUseScope,
    walk: RustUseWalk,
  ): RustUseFileTarget | undefined {
    const start = path.segments.findIndex((segment) => segment !== "self" && segment !== "super");
    const prefixLength = start < 0 ? path.segments.length : start;
    const climbs = path.segments.slice(0, prefixLength).filter((segment) => segment === "super").length;
    const inlineClimbs = Math.min(climbs, scope.inlinePath.length);
    let place: RustModulePlace | undefined = rustModulePlaceOf(scope.relPath, walk.ctx);
    for (let climbed = inlineClimbs; climbed < climbs && place !== undefined; climbed++) {
      place = rustParentModulePlace(place, walk.ctx);
    }
    if (place === undefined) return undefined;
    const around = scope.inlinePath.slice(0, scope.inlinePath.length - inlineClimbs);
    return this.targetUnder(enclosingPlace(place, around), path.segments.slice(prefixLength), path.glob, walk);
  }

  /** A path whose head is a crate name: a workspace member's module tree, else no project file. */
  private targetInCrate(
    crateName: string,
    segments: readonly string[],
    glob: boolean,
    walk: RustUseWalk,
  ): RustUseFileTarget | undefined {
    if (rustTextIsStdPathHead(crateName)) return undefined;
    const rootFiles = rustWorkspaceCratesOf(walk.ctx)?.rootFilesOf(crateName) ?? [];
    if (rootFiles.length !== 1) return undefined;
    const files = rootFiles.filter((relPath) => rustModuleFileKnown(relPath, walk.ctx));
    return this.targetUnder({ childDir: parentDir(rootFiles[0]), files, isCrateRoot: true }, segments, glob, walk);
  }

  private targetUnder(
    start: RustModulePlace,
    segments: readonly string[],
    glob: boolean,
    walk: RustUseWalk,
  ): RustUseFileTarget | undefined {
    const { place, rest } = rustDescendModules(start, segments, walk.ctx);
    const soleFile = place.files.length === 1 ? place.files[0] : undefined;
    if (rest.length === 0) return soleFile === undefined ? undefined : { relPath: soleFile, declared: true };
    const declaring = place.files.filter((relPath) => fileDeclares(relPath, rest, walk.ctx));
    if (declaring.length > 0) {
      return declaring.length === 1 ? { relPath: declaring[0], declared: true } : undefined;
    }
    const reexported = this.reexportTargets(place, rest, glob, walk);
    const declaredElsewhere = soleTarget(reexported, true);
    if (declaredElsewhere !== undefined) return declaredElsewhere;
    if (reexported.some((target) => target.declared)) return undefined;
    // `use crate::b::MAX` through `pub use a::b;`: the path names module `b`, so its file answers.
    if (rest.length > 1) return soleTarget(reexported, false);
    const macroFile = place.isCrateRoot ? exportedMacroFile(place, rest[0], walk.ctx) : undefined;
    if (macroFile !== undefined) return { relPath: macroFile, declared: true };
    if (glob || soleFile === undefined || rustFileDeclaresModule(soleFile, rest[0], walk.ctx)) return undefined;
    return { relPath: soleFile, declared: false };
  }

  /** Where the `pub use`s of a module file take `rest` from; a glob counts only where it proves the declaration. */
  private reexportTargets(
    place: RustModulePlace,
    rest: readonly string[],
    glob: boolean,
    walk: RustUseWalk,
  ): RustUseFileTarget[] {
    return place.files.flatMap((relPath) => {
      const visit = `${relPath}::${rest.join("::")}`;
      if (walk.visited.has(visit)) return [];
      walk.visited.add(visit);
      const scope: RustUseScope = { relPath, inlinePath: [], siblings: [] };
      return (identifierEntry(walk.ctx.moduleReexports, relPath) ?? []).flatMap((reexport) => {
        const segments = reexportedSegments(reexport, rest);
        if (segments === undefined) return [];
        const target = this.targetOf({ segments, glob, fromCrateNames: false }, scope, {
          ...walk,
          hops: walk.hops - 1,
        });
        return target === undefined || (reexport.exportedName === "*" && !target.declared) ? [] : [target];
      });
    });
  }
}

function importSiteKey(site: Pick<ImportRef, "importText" | "startLine">): string {
  return `${site.startLine}:${site.importText}`;
}

/** The inline module `inlinePath` of the file at `place`: same file, its child modules one directory deeper each. */
function enclosingPlace(place: RustModulePlace, inlinePath: readonly string[]): RustModulePlace {
  if (inlinePath.length === 0) return place;
  const childDir = [place.childDir, ...inlinePath].filter((part) => part !== "").join("/");
  return { childDir, files: place.files, isCrateRoot: false };
}

/** The one other `use` of the module binding `head`; `use head;` names the crate `head` itself. */
function siblingBinding(head: string, siblings: readonly RustUseLeafPath[]): RustUseLeafPath | undefined {
  const bindings = siblings.filter((leaf) => !leaf.glob && leaf.localName === head && leaf.segments[0] !== head);
  return bindings.length === 1 ? bindings[0] : undefined;
}

/** The path `rest` has at its source when `reexport` carries its first name. */
function reexportedSegments(reexport: ModuleReexport, rest: readonly string[]): string[] | undefined {
  const source = reexport.sourceModule.split("::").filter((segment) => segment !== "");
  const segments =
    reexport.exportedName === "*"
      ? [...source, ...rest]
      : reexport.exportedName.replace(/^r#/, "") === rest[0]
        ? [...source, reexport.sourceName ?? rest[0], ...rest.slice(1)]
        : undefined;
  return segments?.map((segment) => segment.replace(/^r#/, ""));
}

/**
 * Whether `relPath` declares the item `rest` starts with at its top level. A
 * `mod name;` declares a module file, not an item, so a module counts only
 * where its body is here: it spans lines, or the table holds something in it.
 */
function fileDeclares(relPath: string, rest: readonly string[], ctx: CallContext): boolean {
  const [name] = rest;
  const declarations = [name, `r#${name}`].flatMap((spelling) =>
    lookupRustSymbolsByShortName(ctx, spelling).filter((def) => def.relPath === relPath && def.symbolId === spelling),
  );
  const declaresItem = declarations.some(
    (def) => def.symbolKind !== "module" || (def.endLine ?? 0) > (def.startLine ?? 0),
  );
  if (declaresItem) return true;
  if (rest.length === 1) return rustDeclaresTypeAlias(name, [relPath], ctx);
  const nestedId = rest.join("::");
  return lookupRustSymbolsByShortName(ctx, rest[rest.length - 1]).some(
    (def) => def.relPath === relPath && def.symbolId === nestedId,
  );
}

/** `#[macro_export]` puts a macro at the crate root whatever file declares it: the crate's one macro `name`. */
function exportedMacroFile(root: RustModulePlace, name: string, ctx: CallContext): string | undefined {
  const prefix = root.childDir === "" ? "" : `${root.childDir}/`;
  const files = new Set(
    rustMacroShortNameCandidates(ctx, name)
      .map((def) => def.relPath)
      .filter((relPath) => relPath.startsWith(prefix)),
  );
  return files.size === 1 ? [...files][0] : undefined;
}
