import { absoluteConstantDeclarations } from "../../../../contracts/absolute-type-ref.js";
/**
 * Ruby implementation of the `CallResolver` contract.
 *
 * `resolve` runs an ordered chain of single-purpose `SymbolResolutionStrategy`
 * passes (see `./strategies/`) via the shared `resolveViaChain` engine. The
 * array order encodes precedence, and the four-state outcome
 * (resolved / deferred / drop / continue) makes the load-bearing guard drops explicit —
 * e.g. `super`/`zsuper` without a resolvable ancestor DROPS rather than falling
 * through to the bare-call fallback that would fabricate a wrong edge
 * (bd tea-rags-mcp-jsa0 / lttd; same family as the TS bug 4rgg).
 *
 * Two channels per the ruby-walker output flow through the chain:
 *
 *   1. Explicit `require`/`require_relative` — importText carries the string
 *      literal (with a "./" prefix for relative); resolved by the
 *      `explicitRequire` pass via basename / filesystem-relative match.
 *   2. Zeitwerk constant references — importText starts with the `zeitwerk:`
 *      prefix; resolved by the `constant` pass over the symbol table's known
 *      file paths (the `resolveConstant` helper shared with local-type / super).
 *
 * The pass order (each `name` in parens):
 *   1. super (super/zsuper via classAncestors — terminal guard)
 *   2. selfMember (explicit self.X via enclosing class + classAncestors — terminal guard)
 *   3. localType (receiver.X via walker-bound local type — terminal guard)
 *   4. ivarField (@ivar.X via walker-inferred classFieldTypes — terminal guard)
 *   5. returnTypeBinding (x.X via localCallBindings + functionReturnTypes — additive)
 *   6. enqueueDispatch (Worker.perform_async / Job.perform_later → Worker#perform — additive)
 *   7. constant (Zeitwerk-style Constant.X via resolveConstant)
 *   8. explicitRequire (receiver names a require / require_relative import)
 *   9. chainType (multi-hop dotted chain via propagation engine — terminal guard)
 *  10. arRelationGuard (AR::Relation chain receiver — terminal guard)
 *  11. receiverSetDrop (any remaining receiver-set call — terminal guard)
 *  12. bareCall (bare-call global short-name fallback)
 *  13. schemaColumn (bare read of the enclosing model's db/schema.rb column — last pass)
 */

import {
  DEFAULT_AMBIGUOUS_RESOLVE_MODE,
  type AmbiguousResolveMode,
  type CallContext,
  type CallRef,
  type CallResolver,
  type DispatchFanoutOutcome,
  type FileExtraction,
  type GraphEdges,
  type ResidualExclusionRule,
  type SymbolResolutionTarget,
} from "../../../../contracts/types/codegraph.js";
import type {
  DispatchResolverComponent,
  SymbolResolutionStrategy,
  TypeRef,
} from "../../../../contracts/types/language.js";
import {
  ExternalCallClassifier,
  readResolverConfig,
  resolveDispatchViaComponents,
  resolveViaChain,
} from "../../kernel/index.js";
import { ZEITWERK_PREFIX } from "../zeitwerk-import-marker.js";
import { typeOfRubyCallArgument } from "./call-argument-type.js";
import { withRubyReceiverGuard } from "./receiver-guard.js";
import { rubyResidualExclusion } from "./residual-exclusion.js";
import { RubyExternalVocabulary } from "./ruby-external-vocabulary.js";
import {
  isAttributeWriter,
  lookupRubySymbolsByShortName,
  resolveConstant,
  returnTypeOf,
  RubyArRelationGuardSymbolResolutionStrategy,
  RubyBareCallSymbolResolutionStrategy,
  RubyChainTypeSymbolResolutionStrategy,
  RubyConeDispatchResolver,
  RubyConstantSymbolResolutionStrategy,
  RubyConventionReceiverSymbolResolutionStrategy,
  RubyDynamicDispatchResolver,
  RubyEnqueueDispatchSymbolResolutionStrategy,
  RubyExplicitRequireSymbolResolutionStrategy,
  RubyIvarFieldSymbolResolutionStrategy,
  RubyLocalTypeSymbolResolutionStrategy,
  rubyMemberLookupRole,
  RubyReceiverSetDropSymbolResolutionStrategy,
  RubyRelationChainSymbolResolutionStrategy,
  RubyReturnTypeBindingSymbolResolutionStrategy,
  RubySchemaColumnSymbolResolutionStrategy,
  RubySelfClassConeDispatchResolver,
  RubySelfClassSymbolResolutionStrategy,
  RubySelfDispatchEntrySymbolResolutionStrategy,
  RubySelfMemberSymbolResolutionStrategy,
  RubySuperSymbolResolutionStrategy,
  RubyTableDispatchResolver,
  RubyUnionDispatchResolver,
  typeOfReceiver,
} from "./strategies/index.js";
import { redirectSelfDispatchTemplate } from "./template-redirect.js";

/** Rails synthesizes nested-attribute writers at the macro site. An explicit
 * Ruby method has a formal signature and carries its own dispatch identity. */
function isGeneratedNestedAttributeWriter(target: SymbolResolutionTarget, ctx: CallContext): boolean {
  if (!target.targetSymbolId?.endsWith("_attributes=")) return false;
  const defs = ctx.symbolTable.lookup(target.targetSymbolId);
  return (
    defs.length > 0 &&
    defs.every((def) => def.symbolKind === "method" && def.arity === undefined && def.startLine !== undefined)
  );
}

export class RubyCallResolver implements CallResolver {
  readonly language = "ruby";
  private readonly strategies: SymbolResolutionStrategy[];
  private readonly table: RubyTableDispatchResolver;
  private readonly union: RubyUnionDispatchResolver;
  private readonly cone: RubyConeDispatchResolver;
  private readonly selfClassCone: RubySelfClassConeDispatchResolver;
  private readonly dynamic: RubyDynamicDispatchResolver;
  private readonly dispatchComponents: readonly DispatchResolverComponent[];
  private readonly externalClassifier: ExternalCallClassifier;
  private readonly externalVocabulary: RubyExternalVocabulary;

  constructor(private readonly mode: AmbiguousResolveMode = DEFAULT_AMBIGUOUS_RESOLVE_MODE) {
    this.externalVocabulary = new RubyExternalVocabulary(mode);
    const cfg = readResolverConfig(process.env, "CODEGRAPH_RB", mode);
    this.strategies = [
      new RubySuperSymbolResolutionStrategy(cfg),
      new RubySelfMemberSymbolResolutionStrategy(cfg),
      new RubySelfClassSymbolResolutionStrategy(cfg),
      new RubyLocalTypeSymbolResolutionStrategy(cfg),
      new RubyIvarFieldSymbolResolutionStrategy(cfg),
      new RubyReturnTypeBindingSymbolResolutionStrategy(cfg),
      new RubyEnqueueDispatchSymbolResolutionStrategy(cfg),
      // Entry-anchored self-dispatch (DEFECT 2): MUST precede `constant` so a
      // template entry `Const.member` narrows to `Const#H` before the constant
      // pass resolves it to the shared template class-method / file edge.
      new RubySelfDispatchEntrySymbolResolutionStrategy(cfg),
      new RubyConstantSymbolResolutionStrategy(cfg),
      new RubyExplicitRequireSymbolResolutionStrategy(cfg),
      new RubyChainTypeSymbolResolutionStrategy(cfg),
      new RubyRelationChainSymbolResolutionStrategy(cfg),
      new RubyArRelationGuardSymbolResolutionStrategy(cfg),
      // Last chance before the catch-all DROP (bd tea-rags-mcp-wob7g): a bare
      // receiver no fact channel typed, named after a class the run declares.
      // MUST stay here — after `arRelationGuard`, whose DROPs are deliberate,
      // and after every fact pass, whose answers outrank a naming guess.
      new RubyConventionReceiverSymbolResolutionStrategy(cfg),
      new RubyReceiverSetDropSymbolResolutionStrategy(cfg),
      new RubyBareCallSymbolResolutionStrategy(cfg),
      // After bareCall by design (bd tea-rags-mcp-8l5fo): any DECLARED definition
      // the caller's MRO offers wins first, and only then does a `db/schema.rb`
      // column accessor — which has no `def` anywhere — get a chance.
      new RubySchemaColumnSymbolResolutionStrategy(),
    ];
    this.table = new RubyTableDispatchResolver(cfg);
    this.union = new RubyUnionDispatchResolver(cfg);
    this.cone = new RubyConeDispatchResolver(cfg);
    this.selfClassCone = new RubySelfClassConeDispatchResolver(cfg);
    this.dynamic = new RubyDynamicDispatchResolver(cfg);
    // union: before cone — union receiver types have static evidence (YARD [A, B]),
    // which is stronger than the cone's CHA subtype inference. Placing union before
    // cone ensures typed union receivers resolve to their declared members without
    // being superseded by cone's generic subtype fan-out. Dynamic is last as always.
    // selfClassCone: a `self.class` receiver typed as the enclosing class value (bd 2m83f.58).
    this.dispatchComponents = [this.table, this.union, this.selfClassCone, this.cone, this.dynamic];
    this.externalClassifier = new ExternalCallClassifier(this.externalVocabulary);
  }

  resolve(call: CallRef, ctx: CallContext): SymbolResolutionTarget | null {
    if (this.blockPassSourceIsExternal(call, ctx)) return null;
    if (call.absoluteConstant) {
      const declarations = absoluteConstantDeclarations(call.member, ctx.symbolTable, (path) =>
        /\.(?:rb|rake|gemspec)$/.test(path),
      );
      const files = [...new Set(declarations.map((def) => def.relPath))];
      return files.length === 1 ? { targetRelPath: files[0], targetSymbolId: null } : null;
    }
    const guardedCtx = withRubyReceiverGuard(call, ctx);
    const target = resolveViaChain(this.strategies, call, guardedCtx);
    if (target === null) return null;
    const writer = isAttributeWriter(call);
    // A DSL inside a method installs the accessor on its runtime host. The
    // extraction address Owner.method#attr= is not a dispatchable class member.
    if (writer && target.targetSymbolId && /[.#][^.#]+[.#]/u.test(target.targetSymbolId)) return null;
    if (writer && (target.targetSymbolId === null || isGeneratedNestedAttributeWriter(target, guardedCtx))) {
      // Some macros supply readers and writers without symbol definitions. Keep
      // an established coarse owner when both spellings yield that same file.
      const reader = resolveViaChain(
        this.strategies,
        { ...call, callText: call.callText.slice(0, -1), member: call.member.slice(0, -1), argCount: 0 },
        guardedCtx,
      );
      if (reader?.targetSymbolId === null && reader.targetRelPath === target.targetRelPath) return reader;
      if (target.targetSymbolId === null) return null;
    }
    // DEFECT 2 G4: central post-resolution refinement — a resolved self-dispatch
    // template node reached via a typed-instance receiver narrows to the entry's
    // concrete `Type#hook`. Strictly additive; any miss keeps `target` (see
    // template-redirect.ts). Constant-entry (v1/v2) narrowing is unaffected.
    return redirectSelfDispatchTemplate(target, call, guardedCtx, this.mode);
  }

  /**
   * tea-rags-mcp-ykj7 / cai0 — external-import classifier for an UNRESOLVED call.
   * Delegates to the language-neutral `ExternalCallClassifier`; the Ruby
   * predicates (bare-call framework/kernel vocabulary via the `dsl/` registry,
   * constant-receiver gem/stdlib detection via `resolveConstant`) live in
   * `RubyExternalVocabulary`.
   */
  targetsExternalImport(call: CallRef, ctx: CallContext): boolean {
    return (
      this.blockPassSourceIsExternal(call, ctx) ||
      this.externalClassifier.targetsExternal(call, withRubyReceiverGuard(call, ctx))
    );
  }

  private blockPassSourceIsExternal(call: CallRef, ctx: CallContext): boolean {
    const source = call.blockPassSourceConstant;
    return source !== undefined && this.externalVocabulary.isQualifiedReceiverExternal(source, ctx);
  }

  /**
   * tea-rags-mcp-83cl7 — core-homonym classifier for an UNRESOLVED call the
   * external arm did not claim. Delegates to the same language-neutral
   * `ExternalCallClassifier`; the Ruby primitives (core vocabulary fold,
   * receiver typedness via `typeOfReceiver` / `ivarTypeName`) live in
   * `RubyExternalVocabulary`.
   */
  targetsCoreAmbiguousMember(call: CallRef, ctx: CallContext): boolean {
    return this.externalClassifier.targetsCoreAmbiguousMember(call, ctx);
  }

  /**
   * Whether a RUBY file declares the member — the miss classifier's denominator
   * question (bd tea-rags-mcp-nbf8q). Every pass of this chain reaches the table
   * through `lookupRubySymbolsByShortName`, so a namesake only a `.ts` / `.py`
   * file declares is no edge this call can have; the runner's unfiltered
   * fallback charged it as `missWithInProjectDef` anyway.
   */
  hasInProjectDefinition(call: CallRef, ctx: CallContext): boolean {
    if (call.absoluteConstant) {
      return (
        absoluteConstantDeclarations(call.member, ctx.symbolTable, (path) => /\.(?:rb|rake|gemspec)$/.test(path))
          .length > 0
      );
    }
    return lookupRubySymbolsByShortName(ctx, call.member, { role: rubyMemberLookupRole(call) }).length > 0;
  }

  /**
   * An argument's type (bd tea-rags-mcp-2m83f.44 / .49): a canonical literal's
   * core class, a declared constant's class form, else the type a receiver of
   * that text would have at the call — never the naming convention.
   */
  typeOfCallArgument(expr: string, call: CallRef, ctx: CallContext): TypeRef | undefined {
    return typeOfRubyCallArgument(expr, call, withRubyReceiverGuard(call, ctx));
  }

  /** A residual Rails framework member on an untyped receiver: only the overrides it reaches (bd 2m83f.48). */
  residualOverrideMenu(call: CallRef, ctx: CallContext): readonly string[] | null {
    if (call.receiver === undefined || call.receiver === null) return null;
    return this.externalVocabulary.railsOverrideMenu(call.receiver, call.member, ctx, call.startLine);
  }

  /** The class `owner#member` returns on an `owner` instance, through the static return channel (bd 2m83f.51). */
  /**
   * The receiver carries a static type (bd tea-rags-mcp-k6shc): the chain fold
   * types the whole expression, from a binding, an ivar, a constant or a
   * declared hop. The residual closure narrows only what this declines.
   */
  receiverTyped(call: CallRef, ctx: CallContext): boolean {
    const { receiver } = call;
    return (
      receiver !== null &&
      typeOfReceiver(receiver, call.startLine, withRubyReceiverGuard(call, ctx), call.startColumn) !== undefined
    );
  }

  residualReturnType(owner: string, member: string, ctx: CallContext): string | undefined {
    const returned = returnTypeOf({ form: "instance", name: owner }, member, ctx);
    return returned?.form === "instance" ? returned.name : undefined;
  }

  /** Residual sites whose callee is a Rails-generated method (bd tea-rags-mcp-2m83f.34). */
  residualExclusion(call: CallRef, ctx: CallContext): ResidualExclusionRule | null {
    return rubyResidualExclusion(call, withRubyReceiverGuard(call, ctx));
  }

  /**
   * Fan-out resolution for a Ruby call, composed in precedence order:
   *
   *   1. Registry-literal table (bd tea-rags-mcp-pq02v) — a `CONST[k].new.m`
   *      site the walker tagged with `call.dispatch` fans out to each value
   *      class's `#m` (`registry`/`1/N`, or `exact`/`1.0` for a static key).
   *      Most specific: the call carries a concrete `CONST` + a statically
   *      complete value set. Returns `[]` for every call without `call.dispatch`.
   *   1.5. Union receiver fan-out (Task 1.7) — a YARD-annotated union receiver
   *        `[A, B]` fans out to all in-project members defining the method as
   *        `cone` edges (confidence = 1/N). Precedes CHA cone: typed evidence >
   *        inferred subtype hierarchy.
   *   2. CHA cone (bd tea-rags-mcp-2jet) — a polymorphic TYPED receiver whose
   *      static type has subtypes overriding the member fans out to N `cone`
   *      edges (or one `poly-base`). Returns `[]` for every non-polymorphic
   *      call.
   *   3. Dynamic-receiver fan-out (bd tea-rags-mcp-wbj3) — an UNTYPED dynamic
   *      receiver (`arr.map`, `obj[k].call`) that would otherwise DROP resolves
   *      via discounted short-name lookup to N `dynamic` edges.
   *
   * Table precedes cone/dynamic by specificity, not conflict: a registry
   * dispatch site is gated on `call.dispatch` (set only for `CONST[k].new.m`),
   * which the cone/dynamic receiver shapes never carry, so a non-dispatch call
   * makes the table component return `[]` immediately and the existing
   * cone→dynamic order is unaffected. Cone precedes dynamic: the cone requires a
   * `localBinding` (typed receiver) while the dynamic fan-out explicitly excludes
   * bound receivers, so the two are mutually exclusive by receiver shape. When
   * ALL THREE return `[]` the provider takes the exact `resolve` chain. An
   * `external` receiver carries no in-project target on any path, so the
   * invariant "external never fabricates an out-of-project edge" holds.
   */
  resolveDispatch(call: CallRef, ctx: CallContext): DispatchFanoutOutcome {
    if (call.absoluteConstant) return { kind: "edges", edges: [] };
    // Assignment syntax identifies the setter name but gives no evidence of an
    // untyped receiver's class. Only the ownership-based passes can answer it.
    const components = isAttributeWriter(call) ? this.dispatchComponents.slice(0, -1) : this.dispatchComponents;
    return resolveDispatchViaComponents(components, call, withRubyReceiverGuard(call, ctx));
  }

  /**
   * Build Ruby file→file edges from three channels, all folded into one
   * `fileEdges[]` so they share fanIn/fanOut (tea-rags-mcp; spec
   * 2026-06-05-ruby-file-edges-zeitwerk-inheritance-design):
   *
   *   1. Explicit `require` / `require_relative` — synthesised through the
   *      strategy chain with the require basename as receiver (parity with the
   *      provider's legacy `defaultImportFileEdges` loop).
   *   2. Zeitwerk constant refs — the `imports[]` entries the walker prefixes
   *      with `zeitwerk:`. The prefix is stripped HERE (the provider must not
   *      know the channel) so the bare constant flows into the `constant`
   *      strategy's `resolveConstant`, which the prefixed string would fail.
   *   3. Inheritance / mixins — for every class this file declares, each
   *      `classAncestors` (superclass + include + extend) and
   *      `classPrependedAncestors` (prepend) constant is resolved to its
   *      declaring file via the same `resolveConstant`.
   *
   * Self-edges (constant/ancestor declared in the same file) are skipped, and
   * targets are de-duplicated per file so fanOut counts distinct dependencies.
   */
  resolveFileEdges(extraction: FileExtraction, ctx: CallContext): GraphEdges["fileEdges"] {
    const fileEdges: GraphEdges["fileEdges"] = [];
    const seenTargets = new Set<string>();
    const add = (targetRelPath: string | null, importText: string): void => {
      if (!targetRelPath || targetRelPath === extraction.relPath) return; // self-loop guard
      if (seenTargets.has(targetRelPath)) return; // dedup by target file
      seenTargets.add(targetRelPath);
      fileEdges.push({ targetRelPath, importText });
    };

    // Channels 1 + 2 — explicit require + Zeitwerk constant refs (imports[]).
    for (const imp of extraction.imports) {
      const isZeitwerk = imp.importText.startsWith(ZEITWERK_PREFIX);
      const receiver = isZeitwerk ? imp.importText.slice(ZEITWERK_PREFIX.length) : requireBasename(imp.importText);
      const target = this.resolve(
        { callText: imp.importText, receiver, member: receiver, startLine: imp.startLine },
        ctx,
      );
      if (target) add(target.targetRelPath, imp.importText);
    }

    // Channel 3 — inheritance / mixins (superclass, include, extend, prepend).
    for (const ancestorMap of [extraction.classAncestors, extraction.classPrependedAncestors]) {
      if (!ancestorMap) continue;
      for (const ancestors of Object.values(ancestorMap)) {
        for (const ancestorConst of ancestors) add(resolveConstant(ancestorConst, ctx), ancestorConst);
      }
    }

    return fileEdges;
  }
}

/**
 * Basename of a require importText — segment after the final "/", else the
 * whole string. Mirrors the provider's `lastSegment` for require paths
 * (`"./foo"` → `"foo"`, `"foo"` → `"foo"`): require texts carry no `#`/`.`
 * separators, so a slash-only split reproduces the legacy synthesis exactly.
 */
function requireBasename(importText: string): string {
  const slash = importText.lastIndexOf("/");
  return slash === -1 ? importText : importText.slice(slash + 1);
}
