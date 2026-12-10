/**
 * Residual call-site rows (codegraph residual resolution, wave 1): which call
 * sites the static resolve leaves for a model, and the menu each one carries.
 * Fed one verdict at a time by `CallEdgeResolutionRunner#resolveCallSites`.
 */
import { createHash } from "node:crypto";
import { extname } from "node:path";

import type {
  ResidualCallSiteRow,
  ResidualClassTarget,
  ResidualExclusionRule,
  ResidualKind,
  ResidualReason,
  StaticSiteSampleRow,
} from "../../../../contracts/types/codegraph-residual.js";
import type {
  CallRef,
  GlobalSymbolTable,
  GraphEdges,
  HierarchyView,
  RelPath,
} from "../../../../contracts/types/codegraph.js";
import type { ReceiverKind } from "../symbols/receiver-kind.js";
import {
  orderByNamingPrior,
  orderClassesByNamingPrior,
  ReceiverClassClosure,
  receiverGroupKey,
  type ReceiverSide,
} from "./receiver-closure.js";
import { nameMatchedClasses, receiverNameOf, typeNameOf } from "./receiver-name-prior.js";

/** Menu size the wave-1 eval measured; `CODEGRAPH_RESIDUAL_MENU_LIMIT` overrides it. */
export const DEFAULT_RESIDUAL_MENU_LIMIT = 40;

/** Receivers with no type evidence: an unbound name or method result, an ivar, a call chain. */
const DYNAMIC_RECEIVER_KINDS: ReadonlySet<ReceiverKind> = new Set<ReceiverKind>(["dynamic", "ivar", "chain"]);

/** Receivers a calibration question can hide the class of: never a named constant. */
const SAMPLED_RECEIVER_KINDS: ReadonlySet<ReceiverKind> = new Set<ReceiverKind>([
  "localVar",
  "ivar",
  "chain",
  "dynamic",
]);

/** Share of eligible static sites the sample admits; calibration draws the lowest priorities. */
export const STATIC_SAMPLE_ADMIT = 0.25;

/** Fixed seed: the sample is the same for the same sites in every run. */
const STATIC_SAMPLE_SEED = "20261018";

/** A site's draw priority in [0, 1), from its key alone. */
export function staticSamplePriority(siteKey: string): number {
  return Number.parseInt(sha1(`${STATIC_SAMPLE_SEED}\u0000${siteKey}`).slice(0, 8), 16) / 0x1_0000_0000;
}

/** The part of a `CallSiteVerdict` the residual decision reads. */
export interface ResidualVerdictView {
  receiverKind: ReceiverKind;
  outcome: "resolved" | "unresolved" | "ambiguous";
  missBucket?: string;
  /** The static edges a resolved site produced; the sample reads the target. */
  edges?: readonly { targetSymbolId: string | null }[];
  /** The over-cap aggregate an ambiguous site recorded; a narrowed edge replaces it. */
  ambiguousFanout?: AmbiguousFanout;
}

/** The enclosing method of a call site — a `ChunkExtraction` fits it. */
export interface ResidualMethodView {
  symbolId: string;
  startLine?: number;
  endLine?: number;
  /** Lines assigning each local / ivar in the method, so a reassigned receiver splits in two. */
  localAssignmentLines?: Readonly<Record<string, readonly number[]>>;
}

/** Turns receiver narrowing on: the closure reads the run's class hierarchy when there is one. */
export interface ResidualNarrowingOptions {
  hierarchy?: HierarchyView;
}

/** A residual site its receiver's constraint set settled to one target: a static edge, no question. */
export interface NarrowedResidualSite {
  receiverKind: ReceiverKind;
  edge: GraphEdges["methodEdges"][number];
  /** The ambiguous site's over-cap aggregate the edge stands in for; absent for a dynamic site. */
  replacesFanout?: AmbiguousFanout;
}

type AmbiguousFanout = NonNullable<GraphEdges["ambiguousFanouts"]>[number];

/**
 * A residual site whose callee is a schema column accessor — every class its
 * receiver narrowed to reads the member as a column, or the language excluded it
 * as a model column read: no in-project definition to edge to, so the site
 * leaves the miss for the `schemaAttribute` bucket (bd tea-rags-mcp-2m83f.55).
 */
export interface SchemaAttributeSite {
  receiverKind: ReceiverKind;
  kind: ResidualKind;
  /** The ambiguous site's over-cap aggregate; the site leaves `ambiguousFanout` with it. */
  replacesFanout?: AmbiguousFanout;
}

/**
 * Misses that say nothing about the receiver's class: the classifier put the
 * callee outside the project, or out of static reach. Such a call never
 * constrains its receiver.
 */
const NON_CONSTRAINING_BUCKETS: ReadonlySet<string> = new Set(["externalSkipped", "coreAmbiguous", "unresolvable"]);

/** Receivers that name the enclosing object: their class is the caller's, never a narrowing question. */
const SELF_RECEIVERS: ReadonlySet<string> = new Set(["", "self", "this", "super"]);

/** A class object read off an instance — `record.class`: it answers class-level members only. */
const CLASS_OBJECT_RECEIVER = /\.\s*class$/;

/** Declaration kinds of a type that is never instantiated itself: its instances are its includers'. */
const MIXIN_KINDS: ReadonlySet<string> = new Set(["module", "interface"]);

function sideOf(receiver: string | null): ReceiverSide {
  return receiver !== null && CLASS_OBJECT_RECEIVER.test(receiver.trim()) ? "class" : "instance";
}

interface PendingResidualSite {
  method: ResidualMethodView;
  call: CallRef;
  verdict: ResidualVerdictView;
  kind: ResidualKind;
  groupKey: string;
  /** The `frameworkOverride` menu (sorted overrides); narrowing may only shrink it. */
  overrideMenu?: readonly string[];
  returnTypeOf?: ResidualReturnTypeOf;
}

/** The class `owner#member` returns on an `owner` instance, or `undefined` when no fact says. */
export type ResidualReturnTypeOf = (owner: string, member: string) => string | undefined;

export interface ResidualSiteKeyParts {
  relPath: string;
  methodSymbolId: string;
  line: number;
  column: number;
  receiverText: string;
  member: string;
}

export function residualKindOf(verdict: ResidualVerdictView): ResidualKind | null {
  if (verdict.outcome === "ambiguous") return "ambiguous";
  if (verdict.outcome !== "unresolved" || verdict.missBucket !== "missWithInProjectDef") {
    return null;
  }
  return DYNAMIC_RECEIVER_KINDS.has(verdict.receiverKind) ? "dynamic" : null;
}

function sha1(text: string): string {
  return createHash("sha1").update(text).digest("hex");
}

export function residualSiteKey(parts: ResidualSiteKeyParts): string {
  return sha1(
    [
      parts.relPath,
      parts.methodSymbolId,
      String(parts.line),
      String(parts.column),
      parts.receiverText,
      parts.member,
    ].join("\u0000"),
  );
}

/** `candidates` in the row's menu order — sorted, or by naming prior once narrowed. */
export function residualMenuHash(candidates: readonly string[]): string {
  return sha1(candidates.join("\n"));
}

/** Residual sites a language kept out of the rows, per rule. */
export type ResidualExclusionCounts = Record<ResidualExclusionRule, number>;

export function emptyResidualExclusionCounts(): ResidualExclusionCounts {
  return { schemaColumn: 0, frameworkMember: 0, timestampColumn: 0 };
}

export function addResidualExclusionCounts(
  counts: ResidualExclusionCounts,
  excluded: Readonly<ResidualExclusionCounts>,
): void {
  counts.schemaColumn += excluded.schemaColumn;
  counts.frameworkMember += excluded.frameworkMember;
  counts.timestampColumn += excluded.timestampColumn;
}

/**
 * The group's classes in naming-prior order, each with the method target the
 * member reaches on it. A tie of definers at one depth takes the smallest
 * symbolId. With `allowed` (a `frameworkOverride` site's override menu) a class
 * whose method is not a reachable override is left out. A class reaching the
 * member only as a schema column answers too, with a `null` target — unless the
 * column readers outnumber `menuLimit` and would push a menu that fit past it.
 * A class whose member's return `returnTypeOf` knows (a column's value type
 * included) carries it third.
 */
function classTargetsOf(
  receiverText: string,
  member: string,
  classes: ReadonlySet<string>,
  own: ReadonlyMap<string, readonly { symbolId: string; isSchemaColumn?: boolean }[]>,
  menuLimit: number,
  allowed?: ReadonlySet<string>,
  returnTypeOf?: ResidualReturnTypeOf,
): ResidualClassTarget[] {
  const targets = new Map<string, string | null>();
  const columnReaders: string[] = [];
  for (const owner of classes) {
    const defs = own.get(owner) ?? [];
    const ids = defs
      .filter((d) => d.isSchemaColumn !== true && (allowed === undefined || allowed.has(d.symbolId)))
      .map((d) => d.symbolId)
      .sort();
    if (ids.length > 0) targets.set(owner, ids[0]);
    else if (defs.some((d) => d.isSchemaColumn === true)) columnReaders.push(owner);
  }
  const methodClasses = targets.size;
  const overflowsAFittingMenu = methodClasses <= menuLimit && methodClasses + columnReaders.length > menuLimit;
  if (!(overflowsAFittingMenu && columnReaders.length > menuLimit)) {
    for (const owner of columnReaders) targets.set(owner, null);
  }
  return orderClassesByNamingPrior(receiverText, [...targets.keys()]).map((owner): ResidualClassTarget => {
    const returnType = returnTypeOf?.(owner, member);
    const target = targets.get(owner) ?? null;
    return returnType === undefined ? [owner, target] : [owner, target, returnType];
  });
}

/** The receiver group of the hop whose receiver is this call — `record.firm(x)` for `record.firm(x).name`. */
function downstreamGroupOf(site: PendingResidualSite): string {
  return sha1(
    receiverGroupKey(site.method.symbolId, site.call.callText, site.call.startLine, site.method.localAssignmentLines),
  );
}

export class ResidualSiteCollector {
  private readonly collected: ResidualCallSiteRow[] = [];
  private readonly sampled: StaticSiteSampleRow[] = [];
  private readonly excludedCounts = emptyResidualExclusionCounts();
  private readonly menus = new Map<string, string[]>();
  private readonly extension: string;
  private readonly closure: ReceiverClassClosure | undefined;
  /** Receiver group → member → whether every call of it on the receiver may constrain the class. */
  private readonly groups = new Map<string, Map<string, boolean>>();
  private readonly pendingSites: PendingResidualSite[] = [];
  private readonly narrowedSites: NarrowedResidualSite[] = [];
  private readonly narrowEmpty: ReceiverKind[] = [];
  private readonly schemaAttributeSites: SchemaAttributeSite[] = [];
  private settled = false;

  constructor(
    private readonly sourceRelPath: RelPath,
    private readonly symbolTable: Pick<GlobalSymbolTable, "lookupByShortName">,
    private readonly menuLimit: number,
    /** The `cg_run_stats` language this file's sites are counted under. */
    private readonly language: string,
    narrowing?: ResidualNarrowingOptions,
  ) {
    this.extension = extname(sourceRelPath);
    this.closure =
      narrowing === undefined
        ? undefined
        : new ReceiverClassClosure(symbolTable, this.extension, narrowing.hierarchy, language === "ruby");
  }

  /**
   * Fed every call site of the file. `exclude` is asked only for a residual site
   * with a non-empty menu; a rule drops the site. `overrideMenu` is asked for a
   * site that stays: a non-empty answer (the project overrides of a framework
   * member the receiver reaches) replaces the menu and marks the row
   * `frameworkOverride`. With narrowing on, every call joins its receiver's
   * constraint set and residual rows are built on the first read of {@link rows};
   * narrowing only intersects an override menu, never adds to it. `returnTypeOf`
   * types each class target of a grouped row, so an accepted class can type the
   * next chain hop.
   */
  observe(
    method: ResidualMethodView,
    call: CallRef,
    verdict: ResidualVerdictView,
    exclude?: () => ResidualExclusionRule | null,
    overrideMenu?: () => readonly string[] | null,
    returnTypeOf?: ResidualReturnTypeOf,
    receiverTyped?: () => boolean,
  ): void {
    let overridesRead = false;
    let overridesValue: readonly string[] | null = null;
    const overridesOf = (): readonly string[] | null => {
      if (!overridesRead) overridesValue = overrideMenu?.() ?? null;
      overridesRead = true;
      return overridesValue;
    };
    // A receiver the resolver types is never narrowed (bd tea-rags-mcp-k6shc): its
    // type says what it answers, and a member it does not declare is no other
    // class's member. It joins no constraint set either — a typed receiver's call
    // says nothing about an untyped one.
    // A receiver its method tests against a class is polymorphic there: the members
    // it is called with come from different arms, not from one class.
    const groupKey =
      this.closure === undefined || call.receiverTypeTested === true || receiverTyped?.() === true
        ? undefined
        : this.constrain(method, call, verdict, overridesOf);
    const kind = residualKindOf(verdict);
    if (kind === null) return;
    const fullMenu = this.menuFor(call.member, sideOf(call.receiver));
    if (fullMenu.length === 0) return;
    const rule = exclude?.() ?? null;
    if (rule !== null) {
      this.excludedCounts[rule] += 1;
      if (rule === "schemaColumn") this.addSchemaAttribute(verdict, kind);
      // A framework member says nothing about which project class the receiver is.
      if (rule === "frameworkMember" && groupKey !== undefined) this.groups.get(groupKey)?.set(call.member, false);
      return;
    }
    const overrides = overridesOf();
    const reason: ResidualReason | undefined =
      overrides !== null && overrides.length > 0 ? "frameworkOverride" : undefined;
    const menu = reason === undefined ? fullMenu : [...new Set(overrides)].sort();
    if (groupKey === undefined) {
      this.pushRow(method, call, verdict, kind, menu, reason);
      return;
    }
    // Every project class inheriting the framework member answers it, not only the overriders.
    if (reason !== undefined) this.groups.get(groupKey)?.set(call.member, false);
    this.pendingSites.push({
      method,
      call,
      verdict,
      kind,
      groupKey,
      overrideMenu: reason === undefined ? undefined : menu,
      returnTypeOf,
    });
  }

  /** Residual sites settled to a static edge by their receiver's constraint set. */
  narrowed(): NarrowedResidualSite[] {
    this.settle();
    return this.narrowedSites;
  }

  /** Receiver kinds of residual sites whose constraint set intersected to no class (old menu kept). */
  narrowEmptyKinds(): ReceiverKind[] {
    this.settle();
    return this.narrowEmpty;
  }

  /** Residual sites whose callee is a schema column accessor, settled as `schemaAttribute`. */
  schemaAttributes(): SchemaAttributeSite[] {
    this.settle();
    return this.schemaAttributeSites;
  }

  private addSchemaAttribute(verdict: ResidualVerdictView, kind: ResidualKind): void {
    const fanout = kind === "ambiguous" ? verdict.ambiguousFanout : undefined;
    this.schemaAttributeSites.push({
      receiverKind: verdict.receiverKind,
      kind,
      ...(fanout === undefined ? {} : { replacesFanout: fanout }),
    });
  }

  /**
   * Record `call` against its receiver; the receiver's group key, or
   * `undefined` for a receiverless call. A member whose project definitions the
   * receiver reaches only as overrides of a framework member (`overrides` non-
   * empty) constrains nothing: every class inheriting the framework member
   * answers it, project overrider or not.
   */
  private constrain(
    method: ResidualMethodView,
    call: CallRef,
    verdict: ResidualVerdictView,
    overrides: () => readonly string[] | null,
  ): string | undefined {
    if (call.receiver === null || SELF_RECEIVERS.has(call.receiver)) return undefined;
    const key = receiverGroupKey(method.symbolId, call.receiver, call.startLine, method.localAssignmentLines);
    let members = this.groups.get(key);
    if (members === undefined) {
      members = new Map();
      this.groups.set(key, members);
    }
    const constrains =
      (members.get(call.member) ?? true) &&
      (verdict.missBucket === undefined || !NON_CONSTRAINING_BUCKETS.has(verdict.missBucket)) &&
      (overrides()?.length ?? 0) === 0;
    members.set(call.member, constrains);
    return key;
  }

  /** True when every narrowed class is the caller's enclosing class or nested in it. */
  private narrowsToEnclosing(classes: ReadonlySet<string>, site: PendingResidualSite): boolean {
    if (classes.size === 0) return false;
    const id = site.method.symbolId;
    const cut = Math.max(id.lastIndexOf("#"), id.lastIndexOf("."));
    const enclosing = cut > 0 ? id.slice(0, cut) : id;
    if (enclosing.length === 0) return false;
    return [...classes].every((owner) => owner === enclosing || owner.startsWith(`${enclosing}::`));
  }

  private settle(): void {
    if (this.settled || this.closure === undefined) return;
    this.settled = true;
    for (const site of this.pendingSites) this.narrow(site, this.closure);
  }

  /**
   * The classes answering every constraining member of the site's receiver.
   * A member no project class answers is external and constrains nothing; an
   * empty intersection keeps the single-member menu (precision first: never
   * drop the true class). A `frameworkOverride` site's menu is its override
   * menu intersected with the narrowed definitions — never more — and falls
   * back to the whole override menu when the two share nothing.
   */
  private narrow(site: PendingResidualSite, closure: ReceiverClassClosure): void {
    const side = sideOf(site.call.receiver);
    const own = closure.answerers(site.call.member, side);
    let classes = new Set(own.keys());
    for (const [member, constrains] of this.groups.get(site.groupKey) ?? []) {
      if (!constrains || member === site.call.member) continue;
      const answers = closure.answerers(member, side);
      if (answers.size === 0) continue;
      classes = new Set([...classes].filter((owner) => answers.has(owner)));
    }
    // A receiver that is not `self` narrowing to the class the call sits in — or a
    // class nested in it — is that class's own members answering by proximity, not
    // the receiver's class (bd tea-rags-mcp-k6shc): inside `Notification`,
    // `activity&.account_id` settled on `Notification#account_id`; a `delegate …
    // to: :media_attachment` settled on the delegating class's own synthesized
    // readers. The narrowed class must come from outside the caller's.
    if (
      side === "instance" &&
      !SELF_RECEIVERS.has(site.call.receiver ?? "") &&
      this.narrowsToEnclosing(classes, site)
    ) {
      classes = new Set(own.keys());
    }
    const instances = side === "instance" ? this.moduleInstances(site.call.receiver, closure) : undefined;
    if (instances !== undefined) {
      const kept = [...classes].filter((owner) => instances.has(owner));
      if (kept.length > 0) classes = new Set(kept);
    }
    const overrides = site.overrideMenu === undefined ? undefined : new Set(site.overrideMenu);
    const reason: ResidualReason | undefined = overrides === undefined ? undefined : "frameworkOverride";
    const keptMenu = site.overrideMenu ?? this.menuFor(site.call.member, side);
    if (classes.size === 0) {
      this.narrowEmpty.push(site.verdict.receiverKind);
      this.pushRow(site.method, site.call, site.verdict, site.kind, [...keptMenu], reason);
      return;
    }
    const targets = new Map<string, { relPath: RelPath; isSchemaColumn: boolean }>();
    for (const owner of classes) {
      for (const def of own.get(owner) ?? []) {
        if (overrides !== undefined && !overrides.has(def.symbolId)) continue;
        targets.set(def.symbolId, { relPath: def.relPath, isSchemaColumn: def.isSchemaColumn === true });
      }
    }
    const methods = [...targets].filter(([, t]) => !t.isSchemaColumn);
    if (methods.length === 0 && site.overrideMenu === undefined) {
      // Every narrowed class reads the member as a schema column: no method node to edge to.
      this.excludedCounts.schemaColumn += 1;
      this.addSchemaAttribute(site.verdict, site.kind);
      return;
    }
    const classTargets = classTargetsOf(
      site.call.receiver ?? "",
      site.call.member,
      classes,
      own,
      this.menuLimit,
      overrides,
      site.returnTypeOf,
    );
    if (methods.length === 0 && classTargets.length === 0) {
      this.narrowEmpty.push(site.verdict.receiverKind);
      this.pushRow(site.method, site.call, site.verdict, site.kind, [...(site.overrideMenu ?? [])], reason);
      return;
    }
    const [sole] = methods;
    // An edge needs the OTHER calls to have done the narrowing: a member only one
    // class answers on its own is a namesake as often as not (`filter`, `save!`).
    const narrowedByConstraints = own.size > 1 && classes.size === 1;
    const fanout = site.kind === "ambiguous" ? site.verdict.ambiguousFanout : undefined;
    // An ambiguous site's edge must replace its aggregate, or the site would count twice.
    const replaceable = site.kind === "dynamic" || fanout !== undefined;
    if (narrowedByConstraints && targets.size === 1 && replaceable && sole !== undefined) {
      this.narrowedSites.push({
        receiverKind: site.verdict.receiverKind,
        edge: {
          sourceSymbolId: site.method.symbolId,
          targetSymbolId: sole[0],
          targetRelPath: sole[1].relPath,
          callExpression: site.call.callText,
        },
        ...(fanout === undefined ? {} : { replacesFanout: fanout }),
      });
      return;
    }
    const menu =
      methods.length === 0
        ? [...(site.overrideMenu ?? [])]
        : orderByNamingPrior(
            site.call.receiver ?? "",
            methods.map(([id]) => id),
          );
    this.pushRow(site.method, site.call, site.verdict, site.kind, menu, reason, {
      receiverGroup: sha1(site.groupKey),
      classTargets,
      ...(classTargets.some((t) => t.length > 2) ? { downstreamGroup: downstreamGroupOf(site) } : {}),
    });
  }

  private pushRow(
    method: ResidualMethodView,
    call: CallRef,
    verdict: ResidualVerdictView,
    kind: ResidualKind,
    menu: string[],
    reason?: ResidualReason,
    group?: Pick<ResidualCallSiteRow, "receiverGroup" | "classTargets" | "downstreamGroup">,
  ): void {
    const menuOverflow = menu.length > this.menuLimit;
    const candidates = menuOverflow ? menu.slice(0, this.menuLimit) : menu;
    const line = call.startLine;
    const column = call.startColumn ?? 0;
    const receiverText = call.receiver ?? "";
    this.collected.push({
      siteKey: residualSiteKey({
        relPath: this.sourceRelPath,
        methodSymbolId: method.symbolId,
        line,
        column,
        receiverText,
        member: call.member,
      }),
      sourceRelPath: this.sourceRelPath,
      methodSymbolId: method.symbolId,
      methodStartLine: method.startLine ?? line,
      methodEndLine: method.endLine ?? line,
      line,
      column,
      receiverText,
      member: call.member,
      kind,
      candidates,
      menuHash: residualMenuHash(candidates),
      menuOverflow,
      language: this.language,
      receiverKind: verdict.receiverKind,
      ...(reason === undefined ? {} : { reason }),
      ...(group?.classTargets?.length ? group : {}),
    });
  }

  /**
   * Keeps a site the static resolver settled — one in-project target, or an
   * external skip — on a non-constant receiver whose member a project class
   * defines, when its priority is under `admit`. Same menu as a residual row.
   */
  sampleStatic(
    method: ResidualMethodView,
    call: CallRef,
    verdict: ResidualVerdictView,
    admit: number = STATIC_SAMPLE_ADMIT,
  ): void {
    if (!SAMPLED_RECEIVER_KINDS.has(verdict.receiverKind)) return;
    const target = staticTargetOf(verdict);
    if (target === undefined) return;
    const line = call.startLine;
    const column = call.startColumn ?? 0;
    const receiverText = call.receiver ?? "";
    const siteKey = residualSiteKey({
      relPath: this.sourceRelPath,
      methodSymbolId: method.symbolId,
      line,
      column,
      receiverText,
      member: call.member,
    });
    const priority = staticSamplePriority(siteKey);
    if (priority >= admit) return;
    const menu = this.menuFor(call.member, sideOf(call.receiver));
    if (menu.length === 0 || (target !== null && !menu.includes(target))) return;
    const menuOverflow = menu.length > this.menuLimit;
    this.sampled.push({
      siteKey,
      sourceRelPath: this.sourceRelPath,
      language: this.language,
      methodSymbolId: method.symbolId,
      methodStartLine: method.startLine ?? line,
      methodEndLine: method.endLine ?? line,
      line,
      column,
      receiverText,
      receiverKind: verdict.receiverKind,
      member: call.member,
      outcome: target === null ? "externalSkipped" : "resolved",
      targetSymbolId: target,
      reason: target === null ? (verdict.missBucket ?? null) : null,
      owners: menu.length,
      candidates: menuOverflow ? blockOneMenu(receiverText, menu) : menu,
      menuOverflow,
      priority,
    });
  }

  staticSample(): StaticSiteSampleRow[] {
    return this.sampled;
  }

  rows(): ResidualCallSiteRow[] {
    this.settle();
    return this.collected;
  }

  excluded(): Readonly<ResidualExclusionCounts> {
    this.settle();
    return this.excludedCounts;
  }

  /**
   * The classes whose instances the receiver's name says it holds: the
   * receiver is named exactly after a project module (`actor` → `Actor`, every
   * same-language definition of that name a module or interface), so its
   * class is one of the module's includers or their subclasses. `undefined`
   * when the name is not such a module — the class set is then left whole.
   */
  private moduleInstances(receiver: string | null, closure: ReceiverClassClosure): ReadonlySet<string> | undefined {
    const name = receiver === null ? undefined : receiverNameOf(receiver);
    if (name === undefined) return undefined;
    const defs = this.symbolTable
      .lookupByShortName(typeNameOf(name))
      .filter((d) => extname(d.relPath) === this.extension);
    if (defs.length === 0 || defs.some((d) => d.symbolKind === undefined || !MIXIN_KINDS.has(d.symbolKind))) {
      return undefined;
    }
    const instances = new Set<string>();
    for (const d of defs) for (const owner of closure.instancesOf(d.fqName)) instances.add(owner);
    return instances;
  }

  /**
   * Same-language method ids named `member`, deduplicated and sorted; cached
   * per member and side. A `class` receiver is offered class methods only,
   * plus instance methods of a module some class `extend`s.
   */
  private menuFor(member: string, side: ReceiverSide = "instance"): string[] {
    const cacheKey = `${side}\u0000${member}`;
    const cached = this.menus.get(cacheKey);
    if (cached !== undefined) return cached;
    const ids = new Set<string>();
    for (const def of this.symbolTable.lookupByShortName(member)) {
      if (extname(def.relPath) !== this.extension) continue;
      const instanceMethod = def.symbolId.endsWith(`#${member}`);
      if (!instanceMethod && !def.symbolId.endsWith(`.${member}`)) continue;
      if (side === "class" && instanceMethod) {
        const owner = def.symbolId.slice(0, def.symbolId.length - member.length - 1);
        if (this.closure?.isExtended(owner) !== true) continue;
      }
      ids.add(def.symbolId);
    }
    const menu = [...ids].sort();
    this.menus.set(cacheKey, menu);
    return menu;
  }
}

/** A resolved site's single target, `null` for an external skip, `undefined` when the site is no sample. */
function staticTargetOf(verdict: ResidualVerdictView): string | null | undefined {
  if (verdict.outcome === "unresolved") return verdict.missBucket === "externalSkipped" ? null : undefined;
  if (verdict.outcome !== "resolved") return undefined;
  const targets = new Set((verdict.edges ?? []).map((e) => e.targetSymbolId));
  if (targets.size !== 1) return undefined;
  const [target] = targets;
  return target ?? undefined;
}

/** The methods of the classes the receiver's name matches — the block-1 menu of an overflowing site. */
function blockOneMenu(receiverText: string, menu: readonly string[]): string[] {
  const ownerOf = (id: string): string => id.slice(0, Math.max(id.lastIndexOf("#"), id.lastIndexOf(".")));
  const matched = new Set(nameMatchedClasses(receiverText, [...new Set(menu.map(ownerOf))]));
  return menu.filter((id) => matched.has(ownerOf(id)));
}
