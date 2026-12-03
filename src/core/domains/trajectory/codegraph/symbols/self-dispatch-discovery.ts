/**
 * Interprocedural discovery of **self-dispatch templates** (bd tea-rags-mcp-dt9l3,
 * DEFECT 2a). Spec: docs/superpowers/specs/2026-07-06-ruby-self-receiver-dispatch-design.md.
 *
 * A method `M` in type `A` is a self-dispatch template when its body reaches a
 * hook `H` on `self` — a bare implicit-self call (`H`), `self.H`, or a
 * class-method template that instantiates self and dispatches (`self.new.H` /
 * `self.class.new.H`), all normalized to the bare member `H` by the caller —
 * where `A` does NOT concretely define `H` but a related concrete type (subclass
 * / includer / prepender / extender) DOES.
 *
 * The entry-anchored resolver (2c) uses the resulting `templateSymbolId → H` map:
 * at a call site `Const.member` that resolves to a template `M`, the concrete
 * constant `Const` narrows `H` to exactly `Const#H` — no fan-out, no cone. The
 * pattern the shared template collapses (200 includers) is an artefact of
 * resolving where `self` is abstract; resolving at the concrete entry is 1-to-1.
 *
 * This function is PURE over an injected {@link SelfDispatchProbe} so it is
 * unit-testable free of provider / symbol-table internals; the provider supplies
 * the probe (concrete-definition + wiring-channel lookups) and the method view.
 *
 * The provider-facing adapters below (`extractSelfDispatchMethods`,
 * `buildSelfDispatchProbe`, `foldSelfDispatchTemplates`) build the discovery's
 * inputs/output from the two-pass extraction so the risky glue (self-call
 * filtering, FQ-matched concrete-definition lookup, multi-hook fold) stays pure
 * and unit-testable — the provider only sequences them at the pass-1→pass-2
 * barrier.
 */

import { createIdentifierRecord } from "../../../../contracts/identifier-record.js";
import type {
  ChunkExtraction,
  GlobalSymbolTable,
  HierarchyView,
  InheritanceKind,
  SelfDispatchArgTemplate,
  SelfDispatchMethodDecl,
} from "../../../../contracts/types/codegraph.js";
import type { RubyTypeRef } from "../../../../contracts/types/language.js";
import { isSuperReceiver } from "./receiver-kind.js";

/**
 * One method's self-reach: the members it invokes on `self`, normalized to bare
 * names.
 *
 * Now an alias of the contract-level {@link SelfDispatchMethodDecl} rather than a
 * second declaration of the same three fields: the record became PERSISTED with
 * bd tea-rags-mcp-znxg8 (an incremental run reads it back for files it did not
 * walk), and a shape that crosses the storage boundary has to be owned by the
 * contracts layer. The alias keeps every existing import of this name working.
 */
export type SelfDispatchMethod = SelfDispatchMethodDecl;

/** Structural lookups the discovery folds over — supplied by the provider. */
export interface SelfDispatchProbe {
  /** A sole related owner wired only through include, not an inheritance hook. */
  singleIncludeHost?: (type: string) => boolean;
  /**
   * Does `type` **concretely** define `member` — a real body, NOT an abstract
   * stub? A `raise NotImplementedError` / empty / bare-`super` stub counts as
   * NOT concretely defined (so the template's hook is still abstract-in-A and the
   * terminal is a REDIRECT from the stub to the concrete override).
   */
  definesConcretely: (type: string, member: string) => boolean;
  /**
   * Does `type` define `member` by a `def` of its own — a macro-declared accessor
   * (`belongs_to`, `attribute`, `attr_reader`) does not count (bd
   * tea-rags-mcp-k7l81). The "concrete in a related type" half of the predicate
   * reads this one.
   */
  definesByDef?: (type: string, member: string) => boolean;
  /**
   * Concrete types related to `type` through ANY Ruby wiring channel — subclass
   * (`<`), includer (`include`), prepender (`prepend`), extender (`extend`).
   * Their union is the candidate concrete-definer set for the hook.
   */
  relatedConcreteTypes: (type: string) => readonly string[];
}

/** A discovered self-dispatch template: `templateSymbolId` reaches abstract `hook` on self. */
export interface SelfDispatchTemplate {
  readonly templateSymbolId: string;
  readonly enclosingType: string;
  readonly hook: string;
}

/**
 * Fold the structural predicate over every method × self-hook-candidate. Emits one
 * {@link SelfDispatchTemplate} per (method, hook) where the hook is abstract in the
 * enclosing type yet concretely defined by a related concrete type.
 */
export function discoverSelfDispatchTemplates(
  methods: readonly SelfDispatchMethod[],
  probe: SelfDispatchProbe,
): SelfDispatchTemplate[] {
  const templates: SelfDispatchTemplate[] = [];
  for (const method of methods) {
    for (const hook of method.selfHookCandidates) {
      // One include host may merely supply a member read by the concern. Only
      // an explicit delegation is an entry in this case; unknown legacy facts,
      // inheritance hooks and shared service templates retain their semantics.
      if (
        method.delegatedSelfMember !== undefined &&
        method.delegatedSelfMember !== hook &&
        probe.singleIncludeHost?.(method.enclosingType)
      ) {
        continue;
      }
      // Abstract-in-A: the enclosing type must NOT concretely define the hook.
      if (probe.definesConcretely(method.enclosingType, hook)) continue;
      // Concrete-in-subtypes: at least one related concrete type must define it —
      // else it is a genuine miss (gem/core/typo), not a template hook.
      const definedByRelated = probe
        .relatedConcreteTypes(method.enclosingType)
        .some((related) => probe.definesByDef?.(related, hook) ?? probe.definesConcretely(related, hook));
      if (definedByRelated) {
        templates.push({ templateSymbolId: method.symbolId, enclosingType: method.enclosingType, hook });
      }
    }
  }
  return templates;
}

// ── Provider-facing pure adapters (slice 2d) ──────────────────────────────────

/** The four Ruby wiring channels a template relates to its concrete definers through. */
const SELF_DISPATCH_CHANNELS: readonly InheritanceKind[] = ["super", "include", "extend", "prepend"];

/**
 * A self-shaped receiver — the hook is invoked on `self` or a fresh instance of
 * self's class:
 *   - implicit self: a bare call (`H` → `null`) or explicit `self.H` (`"self"`);
 *   - self-instantiation: implicit `new.H` / `new(args).H` (the Ruby walker emits
 *     the receiver text `"new"` / `"new(...)"` for an implicit-self `new`), or
 *     explicit `self.new.H` / `self.class.new.H` (with optional args).
 * The Ruby walker keeps these verbatim on the normal method-call path;
 * normalizing to the bare hook member happens here, provider-side. A deeper chain
 * off `new` (`new.foo.H`) is out of scope (single-hop only, v1).
 */
function isSelfReceiver(receiver: string | null): boolean {
  if (receiver === null || receiver === "self") return true;
  return (
    receiver === "new" ||
    receiver.startsWith("new(") ||
    receiver === "self.new" ||
    receiver.startsWith("self.new(") ||
    receiver === "self.class.new" ||
    receiver.startsWith("self.class.new(")
  );
}

/**
 * The one language whose files {@link extractSelfDispatchMethods} runs on — the
 * entry strategy consuming the discovered templates is Ruby's. The barrier
 * reads and writes this language's family partitions for everything it derives
 * from self-dispatch (bd tea-rags-mcp-qea83).
 */
export const SELF_DISPATCH_LANGUAGE = "ruby";

/**
 * Per-method self-dispatch candidates from a file's method chunks: each method
 * that self-calls (`H` / `self.H` / `self.new.H` / `self.class.new.H`) one or
 * more members, deduped and normalized to bare names, or that calls `super`
 * into its own member (`superDelegates`, read by
 * {@link propagateSuperDelegatingTemplates}). Type-body chunks (`Type` /
 * `Ns::Type`, no `#` / `.` method separator) are skipped: their bare calls are
 * DSL macros, and only methods can be templates. `enclosingType` is the
 * chunk's lexical scope joined — the FQ of the declaring class/module.
 */
export function extractSelfDispatchMethods(chunks: readonly ChunkExtraction[]): SelfDispatchMethod[] {
  const argTemplates = foldFileArgTemplates(chunks);
  const methods: SelfDispatchMethod[] = [];
  for (const chunk of chunks) {
    const split = splitMethodSymbolId(chunk.symbolId);
    if (split === null) continue;
    const hooks = new Set<string>();
    let superDelegates = false;
    for (const call of chunk.calls) {
      if (split.classForm && isClassSideSelfRead(call.receiver, call.member)) continue;
      if (isSelfReceiver(call.receiver)) hooks.add(call.member);
      else if (isSuperReceiver(call.receiver) && call.member === split.member) superDelegates = true;
    }
    const argTemplate = argTemplates.get(chunk.symbolId);
    if (hooks.size > 0 || superDelegates || argTemplate !== undefined) {
      methods.push({
        symbolId: chunk.symbolId,
        enclosingType: chunk.scope.join("::"),
        selfHookCandidates: [...hooks],
        ...(chunk.delegatedSelfMember !== undefined ? { delegatedSelfMember: chunk.delegatedSelfMember } : {}),
        ...(superDelegates ? { superDelegates: true as const } : {}),
        ...(argTemplate !== undefined ? { argTemplate } : {}),
      });
    }
  }
  return methods;
}

/**
 * Inside a CLASS method, a bare / `self` call runs on the class itself, so it
 * is no hook an instance-form narrowing may answer (bd tea-rags-mcp-q1g6s.10:
 * the `#{name}` read in `Declarations.perform_async_operation` narrowed every
 * entry to an unrelated `Worker#name`). `new` stays: it is the self-instantiation
 * `collectSelfInstantiatingClassMethods` keys on.
 */
function isClassSideSelfRead(receiver: string | null, member: string): boolean {
  return isSameSelf(receiver) && member !== "new";
}

/** The SAME instance a method runs on (`H` / `self.H`) — the receivers a `send` template dispatches on. */
function isSameSelf(receiver: string | null): boolean {
  return receiver === null || receiver === "self";
}

/** A self-instantiation receiver (`new.H`, `self.class.new(…).H`) — the hop lands on the INSTANCE form. */
function isSelfInstantiation(receiver: string | null): boolean {
  return receiver !== null && isSelfReceiver(receiver) && receiver !== "self";
}

/** One same-file self hop that forwards a caller parameter into the callee's parameter position. */
interface ArgForwardHop {
  readonly target: string;
  readonly calleeArg: number;
  readonly callerParam: number;
}

/**
 * The per-file ARGUMENT-template fold (bd tea-rags-mcp-emazx), keyed by method
 * symbolId.
 *
 * Seeds: a method whose self-`send` names its hook as `prefix#{p}suffix`, `p`
 * one of its leading positional parameters. Hops: a self-shaped call whose
 * positional argument is a bare parameter of the caller, landing on a method of
 * the SAME type that this file defines — the instance form after a
 * self-instantiation (`new(...).authorize!(ability)`), the caller's own form
 * otherwise (`result(ability)`). Iterated to a fixpoint so declaration order
 * does not matter.
 *
 * Deliberately file-local: the delegation chain of the idiom this serves lives
 * in one class body, and a chain that crosses files would need the run-global
 * fixpoint the owner decision left to bd tea-rags-mcp-h2clg. A method that
 * reaches two different templates, or one template through two different
 * parameter positions, gets none — a guess would pick a hook the call might not
 * reach.
 */
function foldFileArgTemplates(chunks: readonly ChunkExtraction[]): Map<string, SelfDispatchArgTemplate> {
  const bySymbol = new Map<string, ChunkExtraction>();
  for (const chunk of chunks) bySymbol.set(chunk.symbolId, chunk);
  const resolved = new Map<string, SelfDispatchArgTemplate>();
  const declined = new Set<string>();
  const hopsOf = new Map<string, ArgForwardHop[]>();

  for (const chunk of chunks) {
    const split = splitMethodSymbolId(chunk.symbolId);
    if (split === null) continue;
    const params = chunk.paramNames ?? [];
    const seeds: SelfDispatchArgTemplate[] = [];
    const hops: ArgForwardHop[] = [];
    for (const call of chunk.calls) {
      const template = call.sendNameTemplate;
      if (template !== undefined && isSameSelf(call.receiver)) {
        const param = params.indexOf(template.identifier);
        if (param === -1) {
          declined.add(chunk.symbolId); // the name is computed from something other than a parameter
        } else {
          seeds.push({ prefix: template.prefix, suffix: template.suffix, param, via: [] });
        }
        continue;
      }
      if (!isSelfReceiver(call.receiver) || call.positionalArgAtoms === undefined) continue;
      const separator = isSelfInstantiation(call.receiver) || !split.classForm ? "#" : ".";
      const target = `${split.type}${separator}${call.member}`;
      if (target === chunk.symbolId || !bySymbol.has(target)) continue;
      call.positionalArgAtoms.forEach((atom, calleeArg) => {
        if (atom === null || !("identifier" in atom)) return;
        const callerParam = params.indexOf(atom.identifier);
        if (callerParam !== -1) hops.push({ target, calleeArg, callerParam });
      });
    }
    if (declined.has(chunk.symbolId)) continue;
    const distinct = uniqueArgTemplate(seeds);
    if (distinct === null) declined.add(chunk.symbolId);
    else if (distinct !== undefined) resolved.set(chunk.symbolId, distinct);
    if (hops.length > 0) hopsOf.set(chunk.symbolId, hops);
  }

  let changed = true;
  while (changed) {
    changed = false;
    for (const [symbolId, hops] of hopsOf) {
      if (resolved.has(symbolId) || declined.has(symbolId)) continue;
      const reached: SelfDispatchArgTemplate[] = [];
      for (const hop of hops) {
        const below = resolved.get(hop.target);
        if (below?.param !== hop.calleeArg) continue;
        reached.push({
          prefix: below.prefix,
          suffix: below.suffix,
          param: hop.callerParam,
          via: [hop.target, ...below.via],
        });
      }
      const distinct = uniqueArgTemplate(reached);
      if (distinct === null) {
        declined.add(symbolId);
      } else if (distinct !== undefined) {
        resolved.set(symbolId, distinct);
        changed = true;
      }
    }
  }
  return resolved;
}

/**
 * The one template a method reaches: `undefined` for none, `null` when the
 * candidates disagree on the composed name or the parameter position. Two
 * routes to the same name through the same position agree; the first route's
 * hop chain is kept.
 */
function uniqueArgTemplate(candidates: readonly SelfDispatchArgTemplate[]): SelfDispatchArgTemplate | null | undefined {
  if (candidates.length === 0) return undefined;
  const [first] = candidates;
  const agree = candidates.every(
    (c) => c.prefix === first.prefix && c.suffix === first.suffix && c.param === first.param,
  );
  return agree ? first : null;
}

/**
 * The run-global `symbolId → argument template` registry the Ruby entry
 * strategy's step 2d reads (bd tea-rags-mcp-emazx), built at the barrier from
 * the walked AND hydrated self-dispatch methods.
 */
export function collectSelfDispatchArgTemplates(
  methods: readonly SelfDispatchMethod[],
): Record<string, SelfDispatchArgTemplate> {
  const registry: Record<string, SelfDispatchArgTemplate> = createIdentifierRecord();
  for (const method of methods) {
    if (method.argTemplate !== undefined) registry[method.symbolId] = method.argTemplate;
  }
  return registry;
}

/**
 * Extend the folded `templateSymbolId → hook` map with the overrides that
 * re-enter a template through `super`.
 *
 * `module Tech::KindOfAsyncWorkflowService; include KindOfService; def call;
 * super; rescue …; end` sits between every async workflow and
 * `KindOfService#call`. Its own body reaches no hook on `self`, so the
 * discovery never names it — yet `super` runs `KindOfService#call` on the SAME
 * `self`, which then calls `perform`. The override reaches exactly the hook
 * its ancestor template reaches. Left out of the map, the entry strategy's
 * class→instance bridge lands on this override and cannot narrow past it, so
 * every `Workflow.call(...)` piles onto the one mixin method.
 *
 * An override inherits a hook when all of these hold:
 *   - its body calls `super` into its own member (`superDelegates`);
 *   - an ancestor's same-form `Ancestor#m` / `Ancestor.m` is already a template;
 *   - every such ancestor template agrees on ONE hook — two hooks are a fan-out
 *     the single-target entry strategy cannot express, as in
 *     {@link foldSelfDispatchTemplates};
 *   - the overriding type does not concretely define the hook itself (then the
 *     hook is not abstract there, and `self.perform` is no dispatch at all).
 * Iterated to a fixpoint so a chain of overrides resolves whatever the order of
 * `methods`. Returns a new map; the input is not mutated.
 */
export function propagateSuperDelegatingTemplates(
  methods: readonly SelfDispatchMethod[],
  templates: Readonly<Record<string, string>>,
  probe: SelfDispatchProbe,
  ancestorsOf: (type: string) => readonly string[],
): Record<string, string> {
  const result: Record<string, string> = { ...templates };
  const pending = methods.filter((m) => m.superDelegates === true && !(m.symbolId in result));
  let changed = true;
  while (changed) {
    changed = false;
    for (const method of pending) {
      if (method.symbolId in result) continue;
      const split = splitMethodSymbolId(method.symbolId);
      if (split === null) continue;
      const separator = split.classForm ? "." : "#";
      const hooks = new Set<string>();
      for (const ancestor of ancestorsOf(method.enclosingType)) {
        const hook = result[`${ancestor}${separator}${split.member}`];
        if (hook !== undefined) hooks.add(hook);
      }
      if (hooks.size !== 1) continue;
      const [hook] = hooks;
      if (probe.definesConcretely(method.enclosingType, hook)) continue;
      result[method.symbolId] = hook;
      changed = true;
    }
  }
  return result;
}

/**
 * Build the structural {@link SelfDispatchProbe} the discovery folds over:
 *
 *   - `definesConcretely(type, member)` — the symbol table holds a method-level
 *     def of `member` whose enclosing type matches `type` by scope tail (FQ or
 *     bare last segment — the resolver's own type-match convention, mirroring
 *     `resolveTypeMethodInternal`) AND that def is not an abstract STUB. The
 *     walker marks stubs (`SymbolDefinition.isAbstractStub`, bd
 *     tea-rags-mcp-bcdfe) for exactly three shapes — empty body, single
 *     `raise NotImplementedError`, single `super` — so both terminals are
 *     covered: an ABSENT hook (CREATE, the dominant service-object shape) and a
 *     hook DECLARED as a stub in the template's own type (REDIRECT). The same
 *     rule applies to the related types, so a subtype whose override is itself a
 *     stub does not count as a concrete definer.
 *
 *     The flag is persisted in `cg_symbols` (`is_abstract_stub`, migration 016,
 *     bd tea-rags-mcp-eikry), so a def hydrated from disk — an unchanged file
 *     during an incremental run — reaches this probe with the same verdict as a
 *     freshly walked one. Rows written before that migration have the column
 *     NULL and read as non-stub until their file is next walked: the pre-flag
 *     behaviour for those files, under-coverage and never a wrong target.
 *   - `relatedConcreteTypes(type)` — the transitive descendants across all four
 *     wiring channels (`super`/`include`/`extend`/`prepend`) from the hierarchy
 *     view. Empty when no hierarchy is present.
 */
export function buildSelfDispatchProbe(
  symbolTable: GlobalSymbolTable,
  hierarchy: HierarchyView | undefined,
): SelfDispatchProbe {
  // Memoize the transitive descendant walk per enclosing type: the discovery
  // fold calls `relatedConcreteTypes(enclosingType)` once per (method, hook), so
  // a type is re-walked for every hook of every method sharing it — on deep/wide
  // Rails concern hierarchies that transitive `getDescendants` dominates the
  // barrier. The hierarchy view is immutable for the whole discovery pass, so the
  // per-type result is stable → memoizing is behavior-preserving (same set, and
  // the fold only `.some()`s over it, order-independent).
  const relatedCache = new Map<string, readonly string[]>();
  const singleHostCache = new Map<string, boolean>();
  return {
    singleIncludeHost(type) {
      const cached = singleHostCache.get(type);
      if (cached !== undefined) return cached;
      const edges = hierarchy?.getDescendants(type, { kinds: SELF_DISPATCH_CHANNELS, transitive: true }) ?? [];
      const single =
        edges.length > 0 &&
        edges.every((edge) => edge.kind === "include") &&
        new Set(edges.map((edge) => edge.sourceFqName)).size === 1;
      singleHostCache.set(type, single);
      return single;
    },
    definesConcretely(type, member) {
      const bare = type.split("::").pop();
      return symbolTable.lookupByShortName(member).some((def) => {
        // A stub DECLARES the member without implementing it — the hook stays
        // abstract in this type (bd tea-rags-mcp-bcdfe).
        if (def.isAbstractStub === true) return false;
        const tail = def.scope[def.scope.length - 1];
        return tail === type || tail === bare;
      });
    },
    /**
     * `definesConcretely` for a `def` alone: an accessor a macro declares
     * (`belongs_to :account` → `account_id`, `attribute :success`) has no
     * signature — no arity, no visibility — and does not count here. It is the
     * predicate the "a related type defines the hook" half reads (bd
     * tea-rags-mcp-k7l81): a concern reading the includer's column is no
     * template dispatching a hook the includer defines, while the includer's own
     * accessor still makes the hook concrete where the concern lacks it.
     */
    definesByDef(type, member) {
      const bare = type.split("::").pop();
      return symbolTable.lookupByShortName(member).some((def) => {
        if (def.isAbstractStub === true) return false;
        if (def.arity === undefined && def.visibility === undefined) return false;
        const tail = def.scope[def.scope.length - 1];
        return tail === type || tail === bare;
      });
    },
    relatedConcreteTypes(type) {
      if (hierarchy === undefined) return [];
      const cached = relatedCache.get(type);
      if (cached !== undefined) return cached;
      const related = hierarchy
        .getDescendants(type, { kinds: SELF_DISPATCH_CHANNELS, transitive: true })
        .map((edge) => edge.sourceFqName);
      relatedCache.set(type, related);
      return related;
    },
  };
}

/**
 * The `ancestorsOf` lookup {@link propagateSuperDelegatingTemplates} folds over:
 * transitive ancestors across the same four wiring channels the probe's
 * `relatedConcreteTypes` walks downward. Empty when no hierarchy is present.
 */
export function selfDispatchAncestors(hierarchy: HierarchyView | undefined): (type: string) => readonly string[] {
  return (type) =>
    hierarchy === undefined
      ? []
      : hierarchy
          .getAncestors(type, { kinds: SELF_DISPATCH_CHANNELS, transitive: true })
          .map((edge) => edge.ancestorFqName);
}

/**
 * Fold discovered templates into the run-global `templateSymbolId → hook` map for
 * `CallContext.selfDispatchTemplates`. Single-hook only: a template that reaches
 * MULTIPLE distinct hooks is a genuine fan-out (one entry call invokes both
 * hooks) that the single-target entry strategy cannot express, so it is EXCLUDED
 * here (deferred to the fan-out follow-up) rather than silently truncated to one
 * hook. The exclusion is intentional and tested — never a silent cap.
 */
export function foldSelfDispatchTemplates(templates: readonly SelfDispatchTemplate[]): Record<string, string> {
  const hooksBySymbol = new Map<string, Set<string>>();
  for (const t of templates) {
    const set = hooksBySymbol.get(t.templateSymbolId) ?? new Set<string>();
    set.add(t.hook);
    hooksBySymbol.set(t.templateSymbolId, set);
  }
  const map: Record<string, string> = createIdentifierRecord();
  for (const [symbolId, hooks] of hooksBySymbol) {
    if (hooks.size === 1) map[symbolId] = [...hooks][0];
  }
  return map;
}

/**
 * The DELEGATING half of the `self.call → new.call` service idiom (DEFECT 2 v2):
 * the class-form methods that self-INSTANTIATE (invoke `new` on self). The real
 * KindOfService service entry is two hops — a CLASS method `self.call` that does
 * `instance = new(*args); instance.call` and delegates to the SAME-named INSTANCE
 * method, where that instance method is the actual self-dispatch template (its
 * bare `perform` self-call is captured; the `instance.call` delegation is on a
 * local var, so the class method's ONLY self-hook is `new`). Such a class method
 * is therefore NOT itself a template — but it bridges the entry constant to the
 * instance template, so the entry strategy's v2 branch needs to recognise it.
 *
 * A method qualifies iff its symbolId is CLASS-form (`Type.m` / `Ns::Type.m`,
 * i.e. contains `.` but not `#`) AND it self-instantiates (`new` ∈
 * `selfHookCandidates`). Returns the list of such class-method symbolIds, built
 * at the pass-1→pass-2 barrier from the same `SelfDispatchMethod[]` the template
 * discovery folds over.
 */
export function collectSelfInstantiatingClassMethods(methods: readonly SelfDispatchMethod[]): string[] {
  const result: string[] = [];
  for (const method of methods) {
    const isClassForm = method.symbolId.includes(".") && !method.symbolId.includes("#");
    if (isClassForm && method.selfHookCandidates.includes("new")) result.push(method.symbolId);
  }
  return result;
}

/**
 * Split a method symbolId into its declaring type and member — `KindOfService.call`
 * and `KindOfService#call` both yield `{ type: "KindOfService", member: "call" }`.
 * Namespace `::` is never a method separator, so a symbolId carrying neither `#`
 * nor `.` (a type-body chunk) yields `null`.
 */
function splitMethodSymbolId(symbolId: string): { type: string; member: string; classForm: boolean } | null {
  const hash = symbolId.lastIndexOf("#");
  if (hash > 0) return { type: symbolId.slice(0, hash), member: symbolId.slice(hash + 1), classForm: false };
  const dot = symbolId.lastIndexOf(".");
  if (dot > 0) return { type: symbolId.slice(0, dot), member: symbolId.slice(dot + 1), classForm: true };
  return null;
}

/**
 * Thread a shared service template's RETURN type onto every concrete entry
 * (bd tea-rags-mcp-j9xpf). Spec:
 * docs/superpowers/specs/2026-07-10-service-result-return-types-design.md.
 *
 * The type of `result` in `result = Billing::X::Create.call(...)` is statically
 * known — but one hop away from where the walker can see it. The walker types the
 * SHARED template (`KindOfService#call` → `KindOfService::Result`, from the body
 * tail); every real call site names a CONCRETE entry constant. The self-dispatch
 * discovery already enumerates exactly that relation — the entry members
 * (`selfInstantiatingClassMethods` for the two-hop `self.call → new.call` service
 * idiom, `selfDispatchTemplates` keys for the one-hop form) and, through the
 * probe, the concrete types wired to each template across all four Ruby channels.
 * This fold is the join: re-key the template's fact onto `<Entry>#<member>` for
 * every such concrete type, in the `structuredReturnTypes` convention
 * (`"<fqType>#<member>"`, instance form for both entry shapes) that
 * `returnTypeOf` looks up.
 *
 * The facts are DERIVED, so they yield to everything declared:
 *   - a coordinate already present in `structuredReturnTypes` (YARD, Rails
 *     associations, the walker's own body-last-expr fact) is SKIPPED, never
 *     overwritten — the caller merges the result on top of the same map it read;
 *   - a template with no return fact of its own derives NOTHING (silence, not a
 *     guess), so an untypeable tail stays untyped all the way down.
 * When two templates reach the SAME concrete type (a class wired to two service
 * bases) the FIRST entry wins, keeping the fold order-deterministic rather than
 * last-write-wins.
 *
 * ── EXISTENCE-GATED PRECEDENCE (bd tea-rags-mcp-yt3im) ──
 * "Declared wins" presumes the declaration says something checkable. An
 * annotation naming a class the corpus declares NOWHERE says nothing — taxdome
 * carries 251 `@!method self.call` directives returning `ServiceResult`, a type
 * no file defines, while the real one is `KindOfService::Result`. Such a fact is
 * not evidence, so it does NOT hold its coordinate against a derivation. Two
 * coordinates are involved, and both must be considered together or the fix does
 * not land:
 *   - `<Entry>#<member>` — this fold's home, read by instance receivers;
 *   - `<Entry>.<member>` — owned by the `@!method self.x` directive (bd 8ypeu)
 *     and read FIRST by `declaredReturnTypeOn` for a CLASS receiver. A fiction
 *     parked there shadows the instance-side derivation entirely, which is why
 *     the old skip-guard (instance coordinate only) never saw the collision.
 * The class form's OWNERSHIP is untouched: the derivation replaces a fictional
 * VALUE at a coordinate the directive already claimed, and never CREATES that
 * coordinate — an absent `.` key still means no directive claimed the class form.
 * A non-nominal fact (union / container) names no single class to check and is
 * always taken at face value.
 *
 * `isProjectDeclaredType` defaults to "everything is declared", which reduces the
 * fold to its pre-yt3im behaviour: with no existence oracle no fact can be shown
 * to be a fiction, so none is demoted.
 *
 * Pure over the injected `relatedConcreteTypes` — the provider passes the very
 * `SelfDispatchProbe` closure the discovery folded over, so the memoized
 * descendant walk is shared and no hierarchy traversal is repeated.
 */
export function deriveServiceEntryReturnTypes(
  entrySymbolIds: readonly string[],
  structuredReturnTypes: Readonly<Record<string, RubyTypeRef>>,
  relatedConcreteTypes: (type: string) => readonly string[],
  isProjectDeclaredType: (typeName: string) => boolean = () => true,
): Record<string, RubyTypeRef> {
  /** Does the declared fact at `key` hold its coordinate against a derivation? */
  const holdsCoordinate = (key: string): boolean => {
    const declared = structuredReturnTypes[key];
    if (declared === undefined) return false;
    if (declared.form !== "class" && declared.form !== "instance") return true;
    return isProjectDeclaredType(declared.name);
  };
  const derived: Record<string, RubyTypeRef> = createIdentifierRecord();
  for (const symbolId of entrySymbolIds) {
    const split = splitMethodSymbolId(symbolId);
    if (split === null) continue;
    // Two-coordinate TEMPLATE lookup (bd tea-rags-mcp-z5gqv), mirroring what
    // `declaredReturnTypeOn` does on the read side: a `.`-form template names a
    // CLASS method, and the `.` coordinate is what a class receiver reads first.
    // The `#` fallback carries the load today — that is where every fact is
    // keyed — and the existence gate applies to the `.` reading for the same
    // reason it applies to the destination: a fact naming a type the project
    // declares nowhere is not evidence and must not be threaded onto entries.
    const templateClassKey = `${split.type}.${split.member}`;
    const templateReturn =
      (split.classForm && holdsCoordinate(templateClassKey) ? structuredReturnTypes[templateClassKey] : undefined) ??
      structuredReturnTypes[`${split.type}#${split.member}`];
    if (templateReturn === undefined) continue;
    for (const entryType of relatedConcreteTypes(split.type)) {
      const instanceKey = `${entryType}#${split.member}`;
      const classKey = `${entryType}.${split.member}`;
      // Instance coordinate: declared wins; first derivation wins.
      if (!holdsCoordinate(instanceKey) && !(instanceKey in derived)) derived[instanceKey] = templateReturn;
      // Class coordinate: replace a fiction the directive parked there, never
      // create one where no directive exists.
      if (classKey in structuredReturnTypes && !holdsCoordinate(classKey) && !(classKey in derived)) {
        derived[classKey] = templateReturn;
      }
    }
  }
  return derived;
}
