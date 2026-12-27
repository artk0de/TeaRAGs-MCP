/**
 * Rust `use` → file edges (bd tea-rags-mcp-d9z2r.1).
 *
 * One `use` can name several files, so the shared `resolveImportFileEdges`,
 * which asks for THE file of an import, does not fit. Each path of the
 * statement goes to the file declaring its item: the module file the path
 * descends to, or, through a `pub use`, the file the name comes from. A name
 * nothing declares (a generated item) goes to the module a `pub use` takes it
 * from by name, else to the file holding the one inherent `impl` of it, else it
 * stays with the module file the path names. A glob goes to the file of the
 * module it opens.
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
  RustNestedImport,
} from "../../../../contracts/types/codegraph.js";
import { importFileEdge } from "../../kernel/index.js";
import { rustTextIsStdPathHead } from "../vocabulary/std-prelude.js";
import {
  rustCrateRootPlacesOf,
  rustDescendModules,
  rustFileDeclaresModule,
  rustModulePlaceOf,
  rustParentModulePlace,
  type RustModulePlace,
} from "./module-place.js";
import {
  lookupRustSymbolsByShortName,
  parentDir,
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
  /** The other `use` paths in scope where the path is written, which may bind its head. */
  readonly siblings: readonly RustUseLeafPath[];
}

/** Where a statement below the file's top level sits; an empty site for one at the top. */
type RustUseSite = Partial<Pick<RustNestedImport, "modulePath" | "blockLines">>;

/**
 * What ties a file to the name asked for: it declares the item, a `pub use`
 * takes the name from it (or, for an external item, is written in it), it holds
 * an inherent `impl` of the type, or it is merely the module file the path names.
 */
type RustUseEvidence = "declaration" | "namedReexport" | "inherentImpl" | "moduleFile";

interface RustUseFileTarget {
  readonly relPath: string;
  readonly evidence: RustUseEvidence;
}

interface RustReexportTarget extends RustUseFileTarget {
  /** The `pub use` writes the name; a glob does not. */
  readonly byName: boolean;
}

/** One path's walk: hops left, and the names already looked for, so re-export cycles end. */
interface RustUseWalk {
  readonly ctx: CallContext;
  readonly hops: number;
  readonly visited: Set<string>;
}

type RustPathOrigin = Pick<RustUseLeafPath, "segments" | "glob" | "fromCrateNames">;

/** The one file `targets` agree on, if they do. */
function soleFileOf(targets: readonly RustUseFileTarget[]): string | undefined {
  const files = new Set(targets.map((target) => target.relPath));
  return files.size === 1 ? targets[0].relPath : undefined;
}

function withEvidence(relPath: string | undefined, evidence: RustUseEvidence): RustUseFileTarget | undefined {
  return relPath === undefined ? undefined : { relPath, evidence };
}

export class RustImportFileEdgeResolver {
  resolveFileEdges(extraction: FileExtraction, ctx: CallContext): GraphEdges["fileEdges"] {
    const sites = new Map<string, RustUseSite>(
      (extraction.rustNestedImports ?? []).map((nested) => [importSiteKey(nested), nested]),
    );
    const useOf = (imp: ImportRef): { imp: ImportRef; site: RustUseSite; leaves: RustUseLeafPath[] } => ({
      imp,
      site: sites.get(importSiteKey(imp)) ?? {},
      leaves: rustUseLeafPaths(imp.importText),
    });
    // The extraction may hold one import of the file; the bindings come from the caller's whole list.
    const callerUses = ctx.imports.map(useOf);
    return extraction.imports.map(useOf).flatMap(({ imp, site, leaves }) => {
      const siblings = callerUses.filter((use) => isInScopeAt(use.site, site)).flatMap((use) => use.leaves);
      const scope = { relPath: extraction.relPath, inlinePath: site.modulePath ?? [], siblings };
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
    if (path.fromCrateNames) return this.targetInCrate(head, afterHead, path.glob, scope, walk);
    if (head === "crate") {
      const roots = rustCrateRootPlacesOf(scope.relPath, walk.ctx);
      if (roots.length === 1) return this.targetUnder(roots[0], afterHead, path.glob, walk);
      const targets = roots.flatMap(
        (root) => this.targetUnder(root, afterHead, path.glob, { ...walk, visited: new Set(walk.visited) }) ?? [],
      );
      return soleFileOf(targets) === undefined ? undefined : targets[0];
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
    return this.targetInCrate(head, afterHead, path.glob, scope, walk);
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
    scope: RustUseScope,
    walk: RustUseWalk,
  ): RustUseFileTarget | undefined {
    if (rustTextIsStdPathHead(crateName)) return undefined;
    const rootFile = rustWorkspaceCratesOf(walk.ctx)?.rootFileImportedFrom(scope.relPath, crateName);
    if (rootFile === undefined) return undefined;
    const files = rustModuleFileKnown(rootFile, walk.ctx) ? [rootFile] : [];
    const root = { childDir: parentDir(rootFile), files, isCrateRoot: true, proven: true };
    return this.targetUnder(root, segments, glob, walk);
  }

  private targetUnder(
    start: RustModulePlace,
    segments: readonly string[],
    glob: boolean,
    walk: RustUseWalk,
  ): RustUseFileTarget | undefined {
    const { place, rest } = rustDescendModules(start, segments, walk.ctx);
    const soleFile = place.files.length === 1 ? place.files[0] : undefined;
    if (rest.length === 0) return withEvidence(soleFile, "declaration");
    const declaring = place.files.filter((relPath) => fileDeclares(relPath, rest, walk.ctx));
    if (declaring.length > 0) return withEvidence(declaring.length === 1 ? declaring[0] : undefined, "declaration");
    const reexported = this.reexportTargets(place, rest, glob, walk);
    const declaredElsewhere = reexported.filter((target) => target.evidence === "declaration");
    if (declaredElsewhere.length > 0) return withEvidence(soleFileOf(declaredElsewhere), "declaration");
    const reexporting = place.files.filter((relPath) => reexportsByName(relPath, rest[0], walk.ctx));
    if (reexporting.length > 0) {
      // `pub use types::X;` says where `X` comes from, declared there or not, and hides what a glob brings.
      const source = soleFileOf(reexported.filter((target) => target.byName));
      const answersItself = rest.length === 1 && !glob && reexporting.length === 1;
      return withEvidence(source ?? (answersItself ? reexporting[0] : undefined), "namedReexport");
    }
    return (
      this.targetWithoutDeclaration(place, rest, reexported, walk.ctx) ??
      withEvidence(isPlainModuleItem(place, rest, glob, walk.ctx) ? soleFile : undefined, "moduleFile")
    );
  }

  /** What stands in for the declaration of a name no `pub use` of `place` writes: a macro, a re-export behind a glob, an `impl`. */
  private targetWithoutDeclaration(
    place: RustModulePlace,
    rest: readonly string[],
    reexported: readonly RustReexportTarget[],
    ctx: CallContext,
  ): RustUseFileTarget | undefined {
    const macroFile = place.isCrateRoot && rest.length === 1 ? exportedMacroFile(place, rest[0], ctx) : undefined;
    if (macroFile !== undefined) return withEvidence(macroFile, "declaration");
    const reexportSource = soleFileOf(reexported.filter((target) => target.evidence === "namedReexport"));
    if (reexportSource !== undefined) return withEvidence(reexportSource, "namedReexport");
    const implHolders: RustUseFileTarget[] = place.files
      .filter((relPath) => fileHoldsInherentImpl(relPath, rest[0], ctx))
      .map((relPath) => ({ relPath, evidence: "inherentImpl" }));
    const reachedHolders = reexported.filter((target) => target.evidence === "inherentImpl");
    return withEvidence(soleFileOf([...implHolders, ...reachedHolders]), "inherentImpl");
  }

  /** Where the `pub use`s of a module file take `rest` from; a glob alone, with the bare module file behind it, proves nothing. */
  private reexportTargets(
    place: RustModulePlace,
    rest: readonly string[],
    glob: boolean,
    walk: RustUseWalk,
  ): RustReexportTarget[] {
    return place.files.flatMap((relPath) => {
      const visit = `${relPath}::${rest.join("::")}`;
      if (walk.visited.has(visit)) return [];
      walk.visited.add(visit);
      const scope: RustUseScope = { relPath, inlinePath: [], siblings: [] };
      return fileLevelReexports(relPath, walk.ctx).flatMap((reexport) => {
        const segments = reexportedSegments(reexport, rest);
        if (segments === undefined) return [];
        const target = this.targetOf({ segments, glob, fromCrateNames: false }, scope, {
          ...walk,
          hops: walk.hops - 1,
        });
        const byName = reexport.exportedName !== "*";
        return target === undefined || (!byName && target.evidence === "moduleFile") ? [] : [{ ...target, byName }];
      });
    });
  }
}

/** Whether a name bound at `binding` is in scope at `use`: same module, and inside the block that holds the binding. */
function isInScopeAt(binding: RustUseSite, use: RustUseSite): boolean {
  if ((binding.modulePath ?? []).join("::") !== (use.modulePath ?? []).join("::")) return false;
  const block = binding.blockLines;
  if (block === undefined) return true;
  const inner = use.blockLines;
  return inner !== undefined && block.startLine <= inner.startLine && inner.endLine <= block.endLine;
}

/** The `pub use`s a file writes at its own top level; one of an inline module exports from that module. */
function fileLevelReexports(relPath: string, ctx: CallContext): readonly ModuleReexport[] {
  return (identifierEntry(ctx.moduleReexports, relPath) ?? []).filter((reexport) => reexport.modulePath === undefined);
}

function reexportsByName(relPath: string, name: string, ctx: CallContext): boolean {
  return fileLevelReexports(relPath, ctx).some((reexport) => reexport.exportedName.replace(/^r#/, "") === name);
}

/** Whether `rest` can only be an item of the module itself: one name, and no module some file of its own would hold. */
function isPlainModuleItem(place: RustModulePlace, rest: readonly string[], glob: boolean, ctx: CallContext): boolean {
  const namesModule = place.files.some((relPath) => rustFileDeclaresModule(relPath, rest[0], ctx));
  return rest.length === 1 && !glob && place.proven && !namesModule;
}

function importSiteKey(site: Pick<ImportRef, "importText" | "startLine">): string {
  return `${site.startLine}:${site.importText}`;
}

/** The inline module `inlinePath` of the file at `place`: same file, its child modules one directory deeper each. */
function enclosingPlace(place: RustModulePlace, inlinePath: readonly string[]): RustModulePlace {
  if (inlinePath.length === 0) return place;
  const childDir = [place.childDir, ...inlinePath].filter((part) => part !== "").join("/");
  return { childDir, files: place.files, isCrateRoot: false, proven: place.proven };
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
 * An `impl` block enters the table under its type's name, the one item with no
 * kind, and declares nothing. A const and a static have no symbol, and the table
 * keeps one item per id, so a type below its own `impl` is missing there: the
 * walker's declaration facts answer for all three.
 */
function fileDeclares(relPath: string, rest: readonly string[], ctx: CallContext): boolean {
  const [name] = rest;
  const spellings = [name, `r#${name}`];
  const declarations = spellings.flatMap((spelling) =>
    lookupRustSymbolsByShortName(ctx, spelling).filter((def) => def.relPath === relPath && def.symbolId === spelling),
  );
  const declaresItem = declarations.some(
    (def) => def.symbolKind !== undefined && (def.symbolKind !== "module" || (def.endLine ?? 0) > (def.startLine ?? 0)),
  );
  if (declaresItem) return true;
  if ((ctx.typeDeclarations?.[relPath] ?? []).some((fact) => !fact.reopens && spellings.includes(fact.typeId))) {
    return true;
  }
  if (rest.length === 1) return false;
  const nestedId = rest.join("::");
  return lookupRustSymbolsByShortName(ctx, rest[rest.length - 1]).some(
    (def) => def.relPath === relPath && def.symbolId === nestedId,
  );
}

/**
 * Whether `relPath` holds an `impl Name { }` at its top level: the trace a type
 * declared inside a macro (`bitflags!`) leaves. Rust allows one only in the
 * crate of the type, while any crate may write `impl Trait for Name`, which the
 * walker records as a re-opening. The table keeps one item per id, so an inherent
 * `impl` below one of a trait stays unseen.
 */
function fileHoldsInherentImpl(relPath: string, name: string, ctx: CallContext): boolean {
  const spellings = [name, `r#${name}`];
  const traitImpls = (ctx.typeDeclarations?.[relPath] ?? []).filter(
    (fact) => fact.reopens && spellings.includes(fact.typeId),
  );
  return spellings.some((spelling) =>
    lookupRustSymbolsByShortName(ctx, spelling).some(
      (def) =>
        def.relPath === relPath &&
        def.symbolId === spelling &&
        def.symbolKind === undefined &&
        !traitImpls.some((fact) => fact.line === def.startLine),
    ),
  );
}

/** `#[macro_export]` puts a macro at the crate root whatever file declares it: the crate's one macro `name`. */
function exportedMacroFile(root: RustModulePlace, name: string, ctx: CallContext): string | undefined {
  const prefix = root.childDir === "" ? "" : `${root.childDir}/`;
  const files = new Set(
    rustMacroShortNameCandidates(ctx, name)
      .filter((def) => def.visibility === "public")
      .map((def) => def.relPath)
      .filter((relPath) => relPath.startsWith(prefix)),
  );
  return files.size === 1 ? [...files][0] : undefined;
}
