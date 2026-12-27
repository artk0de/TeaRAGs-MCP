/**
 * JavaScript implementation of the `CallResolver` contract. Relocated from
 * `domains/trajectory/codegraph/symbols/resolvers/javascript/javascript-resolver.ts`
 * into the native JavaScript language provider per the `domains/language`
 * consolidation (spec §3; bd tea-rags-mcp-cen6). Behaviour-preserving.
 *
 * Calls read plain JS specifiers (no configured aliases: those reach the file
 * graph only, bd tea-rags-mcp-js2s9). Imports are either:
 *   - relative paths: `./foo`, `../foo/bar` — resolved against the
 *     caller's directory; an explicit JS or TS extension is kept as
 *     written, an extensionless specifier defaults to `.js`.
 *   - bare specifiers (`react`, `lodash`) — out of scope; only matter
 *     for node_modules which codegraph excludes.
 *
 * Receiver matching: same heuristic as TS — the import's last path
 * segment must match the receiver case-insensitively. The walker
 * already filters require/import from the calls collection so the
 * receiver list here only contains real method calls.
 */

import { identifierEntry } from "../../../../contracts/identifier-record.js";
import {
  DEFAULT_AMBIGUOUS_RESOLVE_MODE,
  pickSingleCandidate,
  type AmbiguousResolveMode,
  type CallContext,
  type CallRef,
  type CallResolver,
  type DispatchFanoutOutcome,
  type FileExtraction,
  type GraphEdges,
  type ImportRef,
  type SymbolResolutionPassPlan,
  type SymbolResolutionTarget,
} from "../../../../contracts/types/codegraph.js";
import type { DispatchResolverComponent, ManifestFilesReader } from "../../../../contracts/types/language.js";
import {
  ECMASCRIPT_GLOBALS,
  lookupEcmascriptSymbols,
  lookupEcmascriptSymbolsByShortName,
  resolveDispatchViaComponents,
  resolveImportFileEdges,
  withEcmascriptSymbolKindRoles,
} from "../../kernel/index.js";
import { capability } from "../capability.js";
import { JavascriptConfiguredImportResolver } from "./javascript-configured-import-resolver.js";
import { JavascriptImportFileMapper, javascriptImportPathCandidates } from "./javascript-import-file-mapper.js";
import { JavascriptTableDispatchResolver } from "./javascript-table-dispatch.js";

/**
 * This vertical's kind roles onto every ctx an entry method hands down
 * (0qaht.13): the family lookup answers a `callee` / `receiver` role with the
 * CALLING language's row — JavaScript's constructible subset here — read off
 * the ctx rather than off a capability import inside `shared/`. Idempotent, so
 * a nested entry re-wrapping an already-wrapped ctx allocates nothing.
 */
const withJsSymbolKindRoles = (ctx: CallContext): CallContext =>
  withEcmascriptSymbolKindRoles(ctx, capability.codegraph.symbolKindRoles);

/** `export … from` binds no local name, so no call can go through it (bd tea-rags-mcp-js2s9). */
function isReexport(imp: ImportRef): boolean {
  return imp.reexportedExportNames !== undefined;
}

/** The context a dispatch reads its imports from. The same object when the file re-exports nothing. */
function withoutReexports(ctx: CallContext): CallContext {
  return ctx.imports.some(isReexport) ? { ...ctx, imports: ctx.imports.filter((imp) => !isReexport(imp)) } : ctx;
}

export class JavascriptCallResolver implements CallResolver {
  readonly language = "javascript";

  /** Project configuration the file edges read; `manifestFilesReader` is the injected manifest walk. */
  private readonly configuredImports: JavascriptConfiguredImportResolver;
  /** One per resolver so every file edge asks the same mapper. */
  private readonly importFileMapper: JavascriptImportFileMapper;

  /**
   * Fan-out components, first non-empty wins (`resolveDispatchViaComponents`).
   * One today: lookup-table dispatch (bd tea-rags-mcp-hkj8). JavaScript has no
   * typed receiver, so there is no cone to follow it.
   */
  private readonly dispatchComponents: readonly DispatchResolverComponent[];

  constructor(
    private readonly mode: AmbiguousResolveMode = DEFAULT_AMBIGUOUS_RESOLVE_MODE,
    manifestFilesReader?: ManifestFilesReader,
  ) {
    this.configuredImports = new JavascriptConfiguredImportResolver(manifestFilesReader);
    this.importFileMapper = new JavascriptImportFileMapper(this.configuredImports);
    // Method edges read relative imports only, so configured aliases move the
    // file graph and nothing else (bd tea-rags-mcp-js2s9).
    this.dispatchComponents = [
      new JavascriptTableDispatchResolver(mode, new JavascriptImportFileMapper(), (call, ctx) =>
        this.resolve(call, ctx),
      ),
    ];
  }

  /** Pass 2 starts: read the project's configuration as it is now. */
  prepareResolvePass(plan: SymbolResolutionPassPlan): void {
    this.configuredImports.reload(plan.projectRoot);
  }

  /**
   * Fan-out resolution for a call site — lookup-table dispatch (`call.dispatch`)
   * and its bounded callback-param join (`call.dispatchArgs`). The runner calls
   * `resolve` separately for a join call's normal callee edge.
   */
  resolveDispatch(call: CallRef, ctx: CallContext): DispatchFanoutOutcome {
    return resolveDispatchViaComponents(this.dispatchComponents, call, withoutReexports(withJsSymbolKindRoles(ctx)));
  }

  resolve(call: CallRef, resolveCtx: CallContext): SymbolResolutionTarget | null {
    // This vertical's kind roles onto the ctx (0qaht.13): every role lookup
    // below answers with the CALLING language's row.
    const ctx = withJsSymbolKindRoles(resolveCtx);
    // `super(...)` / `super.X()` — walk to the PARENT class via
    // `classExtends`, then resolve `<Parent>#<member>`. Without
    // classExtends data we cannot know the parent and MUST return
    // null rather than fall through to same-file lookup — that path
    // would route back to the enclosing class's own method and emit
    // a self-loop edge (bd `tea-rags-mcp-4rgg`). Mirrors the TS
    // resolver's `resolveSuper` walk pattern.
    if (call.receiver === "super") {
      return this.resolveSuper(call.member, ctx);
    }
    // Intra-class `this.X()` — same-file lookup of `<EnclosingClass>#X`.
    // Target symbolId composes as `<EnclosingClass>#<member>` per the
    // project convention (`.claude/rules/symbolid-convention.md`).
    // Falls back to `.` (static) and same-file short-name only when
    // the instance lookup misses.
    if (call.receiver === "this") {
      if (ctx.callerScope.length > 0) {
        const enclosing = ctx.callerScope[ctx.callerScope.length - 1];
        const fqName = `${enclosing}#${call.member}`;
        const direct = lookupEcmascriptSymbols(ctx, fqName).find((def) => def.relPath === ctx.callerFile);
        if (direct) return { targetRelPath: direct.relPath, targetSymbolId: direct.symbolId };
        const staticFqName = `${enclosing}.${call.member}`;
        const staticHit = lookupEcmascriptSymbols(ctx, staticFqName).find((def) => def.relPath === ctx.callerFile);
        if (staticHit) return { targetRelPath: staticHit.relPath, targetSymbolId: staticHit.symbolId };
        const sameFile = lookupEcmascriptSymbolsByShortName(ctx, call.member, { role: "callee" }).find(
          (def) => def.relPath === ctx.callerFile,
        );
        if (sameFile) return { targetRelPath: sameFile.relPath, targetSymbolId: sameFile.symbolId };
      }
    }
    if (call.receiver) {
      const match = ctx.imports.find(
        (imp) => !isReexport(imp) && importMatchesReceiver(imp.importText, call.receiver as string),
      );
      if (match) {
        const targetFile = mapJavascriptImportToFile(match.importText, ctx.callerFile);
        if (targetFile) {
          const candidates = lookupEcmascriptSymbolsByShortName(ctx, call.member, { role: "callee" }).filter(
            (def) => def.relPath === targetFile,
          );
          const target = pickSingleCandidate(candidates, this.mode);
          if (target) return { targetRelPath: target.relPath, targetSymbolId: target.symbolId };
          return { targetRelPath: targetFile, targetSymbolId: null };
        }
      }
    }
    // Global short-name fallback is for BARE calls only (bd tea-rags-mcp-hwwtw).
    // A JavaScript receiver carries no type, so a member call on one has only the
    // member's name to go on, and a name that happens to be unique in the project
    // is a coincidence: measured on this repo, all 34 receiver-bearing edges the
    // fallback produced were fabricated (`console.error` → a renderer's `error`,
    // `perFile[f].set` on a Map → `CommitDiffMemo#set`), none real.
    if (call.receiver !== null) return null;
    // ECMAScript family only (bd tea-rags-mcp-t5cji): a bare `ping()` whose one
    // project namesake is Ruby's `Worker#ping` is not a call into Ruby.
    const fallback = lookupEcmascriptSymbolsByShortName(ctx, call.member, { role: "callee" });
    const target = pickSingleCandidate(fallback, this.mode);
    if (target) return { targetRelPath: target.relPath, targetSymbolId: target.symbolId };
    return null;
  }

  /**
   * Resolve `super(...)` / `super.foo()` by walking `ctx.classExtends`
   * from the enclosing class to find the parent, then looking up
   * `<Parent>#<member>` in the symbol table. Walks transitively up the
   * chain when the direct parent lacks the method (B extends A extends
   * C, C owns the method).
   *
   * Returns null when:
   *   - callerScope is empty (no enclosing class).
   *   - classExtends is undefined or has no entry for the enclosing class.
   *   - the walk exhausts without finding the method AND no file-only
   *     fallback could be derived.
   *
   * The null return is intentional — without parent info, falling back
   * to same-file lookup would route to the enclosing class's own method
   * and emit a self-loop edge (bd `tea-rags-mcp-4rgg`). Returning null
   * means "no edge" rather than "wrong edge". Mirrors the TS resolver's
   * `resolveSuper` (bd tea-rags-mcp-4rgg).
   *
   * `visited` defends against accidental cycles in `classExtends` data.
   */
  private resolveSuper(member: string, ctx: CallContext): SymbolResolutionTarget | null {
    if (ctx.callerScope.length === 0) return null;
    if (!ctx.classExtends) return null;
    const enclosing = ctx.callerScope[ctx.callerScope.length - 1];
    let current: string | undefined = identifierEntry(ctx.classExtends, enclosing);
    if (!current) return null;
    const visited = new Set<string>([enclosing]);
    let fileOnlyFallback: SymbolResolutionTarget | null = null;
    while (current && !visited.has(current)) {
      visited.add(current);
      // Prefer the instance form (`#`) — `super(arg)` / `super.foo()`
      // are instance-method dispatches by definition. Static fallback
      // covers the unusual `super.staticHelper()` shape.
      const instanceFq = `${current}#${member}`;
      const instanceHit = lookupEcmascriptSymbols(ctx, instanceFq);
      const instanceTarget = pickSingleCandidate(instanceHit, this.mode);
      if (instanceTarget) {
        return { targetRelPath: instanceTarget.relPath, targetSymbolId: instanceTarget.symbolId };
      }
      const staticFq = `${current}.${member}`;
      const staticHit = lookupEcmascriptSymbols(ctx, staticFq);
      const staticTarget = pickSingleCandidate(staticHit, this.mode);
      if (staticTarget) {
        return { targetRelPath: staticTarget.relPath, targetSymbolId: staticTarget.symbolId };
      }
      // Method not found on `current` itself — remember the first
      // ancestor whose file IS known so we can emit a file-only edge
      // when the chain exhausts without a method-level hit. Mirrors
      // the TS resolver's file-only fallback for out-of-project parents
      // (e.g. `extends EventEmitter` where the method lives in
      // node_modules outside the index).
      if (fileOnlyFallback === null) {
        const ancestorShort = lastSegment(current);
        const ancestorDef = lookupEcmascriptSymbolsByShortName(ctx, ancestorShort).find(
          (def) => def.scope.length === 0 && def.shortName === ancestorShort,
        );
        if (ancestorDef) {
          fileOnlyFallback = { targetRelPath: ancestorDef.relPath, targetSymbolId: null };
        } else {
          for (const def of lookupEcmascriptSymbolsByShortName(ctx, member, { role: "callee" })) {
            if (def.scope[def.scope.length - 1] === current) {
              fileOnlyFallback = { targetRelPath: def.relPath, targetSymbolId: null };
              break;
            }
          }
          if (fileOnlyFallback === null) {
            const scopeProbe = lookupEcmascriptSymbolsByShortName(ctx, "constructor", { role: "callee" });
            for (const def of scopeProbe) {
              if (def.scope[def.scope.length - 1] === current) {
                fileOnlyFallback = { targetRelPath: def.relPath, targetSymbolId: null };
                break;
              }
            }
          }
        }
      }
      // Walk one step deeper. `classExtends` carries one parent per
      // class — single inheritance, no mixin chain to consider.
      current = identifierEntry(ctx.classExtends, current);
    }
    return fileOnlyFallback;
  }

  /**
   * Import → file edges, mapped by {@link JavascriptImportFileMapper} instead
   * of through the call path (bd tea-rags-mcp-x9qsh).
   *
   * The provider's fallback synthesises `{ receiver: basename, member:
   * basename }` per import and keeps whatever `resolve` answers. `resolve`
   * finds the import by `importMatchesReceiver`, which strips the JS extension
   * from the IMPORT but not from the synthesised receiver, so every
   * `"./render-changelog.js"` compared `render-changelog` with
   * `render-changelog.js` and produced no edge — the ordinary Node ESM import
   * never reached the file graph. Basename matching also sent two imports of
   * different `util` modules to whichever was declared first.
   *
   * Only a `project` answer becomes an edge, so every target is a file the
   * index holds: `"./config"` reaches `config/index.js` when that is the file,
   * and a specifier the index holds nothing for — `../build/...`, a
   * stylesheet — yields no edge rather than one no file row can match. The
   * shared builder also drops a self-edge (`require(".")` from `index.js`).
   */
  resolveFileEdges(extraction: FileExtraction, ctx: CallContext): GraphEdges["fileEdges"] {
    return resolveImportFileEdges(extraction, this.importFileMapper, ctx);
  }

  /**
   * tea-rags-mcp-ykj7 — external-import classifier for an UNRESOLVED call.
   * `true` when the receiver is an ECMAScript ambient global (`console.log`,
   * `Math.max` — no import), or matches an import whose specifier is BARE
   * (npm package: `mapJavascriptImportToFile` returns `null` for everything
   * that isn't a relative project path). The JS walker does not populate
   * `importedNames`, so receiver↔import matching reuses the resolver's existing
   * last-path-segment heuristic (`importMatchesReceiver`).
   */
  targetsExternalImport(call: CallRef, ctx: CallContext): boolean {
    const { receiver } = call;
    if (receiver !== null && ECMASCRIPT_GLOBALS.has(receiver)) return true;
    const boundName = receiver ?? call.member;
    if (boundName.length === 0) return false;
    for (const imp of ctx.imports) {
      if (
        !isReexport(imp) &&
        importMatchesReceiver(imp.importText, boundName) &&
        mapJavascriptImportToFile(imp.importText, ctx.callerFile) === null
      ) {
        return true;
      }
    }
    return false;
  }

  /**
   * The miss classifier's `noInProjectDef` gate in the ECMAScript family (bd
   * tea-rags-mcp-t5cji) — the TypeScript resolver's twin. A member only Ruby or
   * Python declares is no edge this resolver can produce.
   */
  hasInProjectDefinition(call: CallRef, ctx: CallContext): boolean {
    return lookupEcmascriptSymbolsByShortName(withJsSymbolKindRoles(ctx), call.member, { role: "callee" }).length > 0;
  }
}

function lastSegment(qualified: string): string {
  // `A.B.C` → `C`. Used to look up the short-name of a qualified
  // parent class for the file-only fallback in `resolveSuper`.
  const dot = qualified.lastIndexOf(".");
  return dot >= 0 ? qualified.slice(dot + 1) : qualified;
}

/**
 * The file a JavaScript specifier most likely names, UNVERIFIED: the head of
 * {@link javascriptImportPathCandidates} — the path as written when it carries
 * an extension, `<path>.js` when it does not, `null` for a bare package
 * specifier. The call path reads it; the file graph asks
 * {@link JavascriptImportFileMapper}, which only answers with a file the index
 * holds.
 */
export function mapJavascriptImportToFile(importText: string, callerFile: string): string | null {
  return javascriptImportPathCandidates(importText, callerFile)?.[0] ?? null;
}

/**
 * A module suffix a JavaScript specifier may write: the JavaScript family, and
 * the TypeScript one a JS entry point writes when it loads TS source directly
 * (`node --experimental-strip-types`, tsx). Stripping only the JavaScript half
 * compared `worker.ts` with receiver `worker`, so every call on such an import
 * resolved to nothing (bd tea-rags-mcp-1y13c).
 */
const MODULE_SUFFIX = /\.(js|jsx|mjs|cjs|ts|tsx|mts|cts)$/;

function importMatchesReceiver(importText: string, receiver: string): boolean {
  // A trailing slash names the directory (`"./utils/"` → `utils/index.js`), and
  // its empty last segment matched no receiver (bd tea-rags-mcp-unt4v).
  const segments = importText.split("/");
  if (segments.length > 1 && segments[segments.length - 1] === "") segments.pop();
  const last = segments[segments.length - 1] ?? "";
  // Strip extension if any so `./foo.js` matches receiver `foo`.
  const cleaned = last.replace(MODULE_SUFFIX, "");
  return cleaned.toLowerCase() === receiver.toLowerCase();
}
