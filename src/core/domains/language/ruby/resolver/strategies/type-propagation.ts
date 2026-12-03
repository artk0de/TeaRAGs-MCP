/**
 * Ruby receiver type-propagation engine — multi-hop chain threading (Increment 1, Task 1.4).
 *
 * Exposes {@link typeOfReceiver}: given a raw receiver string + call line + the
 * per-file {@link CallContext}, resolves the static {@link RubyTypeRef} for
 * single-hop receivers (local variable bindings and `@ivar` field types) and
 * multi-hop dotted chains (`a.b.c.d`) via the propagation engine.
 *
 * **Scope of this module:**
 * - Local variable → `LocalBinding` via `resolveLocalBinding` → `RubyTypeRef`.
 * - `@ivar` → {@link ivarTypeName}: `ctx.ivarTypes` (declared types, merged
 *   run-global by the codegraph provider — empty until a Sorbet/RBS source
 *   emits `kind:"ivar"` facts) then `ctx.classFieldTypes` (the live channel:
 *   walker AST inference over `@x = Const.new`).
 * - Dotted chain receiver (`a.b.c`) → multi-hop threading via {@link returnTypeOf}
 *   seeded from the head segment and walked left-to-right. Capped at
 *   `CODEGRAPH_RB_CHAIN_MAX_HOPS` (default 4).
 * - Constants / `self` / `super` → `undefined`. Index-access on a TYPED
 *   container yields the element type (Task 1.6); untyped index → `undefined`.
 *
 * **Wired.** Consumed by the ruby dynamic-dispatch, chain-type, and
 * union-dispatch strategies; the codegraph provider merges
 * `ctx.structuredReturnTypes` / `ctx.ivarTypes` run-global from the per-file
 * extractions (bd 9bliu) — whatever the type sources put there.
 *
 * **The fold moved; the vocabulary did not** (E1 seam 3). The dotted-chain walk
 * itself — hop cap, STOP-at-unknown, the receiver-form collapse — lives in
 * `kernel/receiver-type-propagation.ts` and is shared with every language. What
 * stays here is everything that names Ruby: `@ivar`, the `::`-scoped constant
 * head, the nullary self-call fallback, the gem catalogue, and the
 * `CODEGRAPH_RB_CHAIN_MAX_HOPS` cap — supplied to the fold as
 * {@link RUBY_RECEIVER_TYPE_PORTS}.
 *
 * **This file is the ADDRESS of the whole engine, not all of its code**
 * (bd tea-rags-mcp-uetqq). The channels it threads live in collaborator modules
 * beside it and are re-exported below the imports, so every consumer keeps
 * importing from here:
 * - `ruby-member-return-types.ts` — {@link returnTypeOf}, the five-channel
 *   authority for "what does calling `member` on this type yield", plus the
 *   container vocabularies;
 * - `ruby-return-facts.ts` — where a declared `<class>#<member>` return fact
 *   lives and how Ruby's MRO reaches it;
 * - `ruby-active-record-return-types.ts` — the AR query-interface vocabulary
 *   channel, consulted only after every declared fact;
 * - `ruby-unbound-receiver-types.ts` — nullary-self and naming-convention
 *   receiver typing;
 * - `ruby-bound-call-return-types.ts` — the `localCallBindings` channel.
 */

import { identifierEntry } from "../../../../../contracts/identifier-record.js";
import {
  resolveLocalBinding,
  type CallContext,
  type CallRef,
  type CallResultBinding,
} from "../../../../../contracts/types/codegraph.js";
import type { RubyTypeRef } from "../../../../../contracts/types/language.js";
import {
  CHAIN_MAX_HOPS_DEFAULT,
  propagateReceiverType,
  splitReceiverHops,
  stripCallArgs,
  type NominalTypeRef,
  type ReceiverTypePorts,
} from "../../../kernel/index.js";
import { catalogueFor, RAILS_RESIDUAL_FRAMEWORK_MEMBERS, RUBY_CORE_MEMBERS } from "../../dsl/index.js";
import { railsVocabularyActive } from "./rails-vocabulary-gate.js";
import {
  activeRecordQueryReturn,
  activeRecordRelationModel,
  createRubyTypeRefOverReceiver,
  isModuleOnlyConstant,
} from "./ruby-active-record-return-types.js";
import { isRubyArRelationBuilder } from "./ruby-ar-relation-guard.js";
import {
  boundCallReturnTypeVia,
  isProjectDeclaredConstant,
  qualifyFactTypeName,
  receiverWriteOf,
} from "./ruby-bound-call-return-types.js";
import { coalescedCallResultType } from "./ruby-coalesced-call-result.js";
import { rubyConsensusMemberType } from "./ruby-consensus-member-type.js";
import { RUBY_DUCK_VOCAB } from "./ruby-duck-vocabulary.js";
import { declaredReturnTypeOf, includerAgreement, returnTypeOf } from "./ruby-member-return-types.js";
import { declaredReturnType } from "./ruby-return-facts.js";
import { frameworkAnswersMember } from "./ruby-type-member-lookup.js";
import { conventionReceiverType, nullaryReceiverType, selfCallReceiverType } from "./ruby-unbound-receiver-types.js";
import {
  collectAncestorChain,
  lookupRubySymbolsByShortName,
  projectSubtypesOf,
  receiverChainTailMember,
  rubyConstantDeclarers,
} from "./shared.js";

export { isOwnAssignmentRightHandSide } from "./ruby-bound-call-return-types.js";
export { CHAIN_MAX_HOPS_DEFAULT } from "../../../kernel/index.js";
export {
  CONTAINER_BLOCK_ITERATION_METHODS,
  CONTAINER_ELEMENT_RETURNING_METHODS,
  returnTypeOf,
} from "./ruby-member-return-types.js";
export { conventionReceiverType } from "./ruby-unbound-receiver-types.js";

/** `@ivar` — a single leading `@` followed by word characters only. */
const IVAR_RECEIVER = /^@\w+$/;

/** A bare constant chain head: `Foo`, `Mod::Svc`. Capitalized, optional `::` scope. */
const CONST_HEAD = /^(?:::)?[A-Z]\w*(?:::[A-Z]\w*)*$/;

/**
 * Read the effective chain hop cap from env, falling back to `CHAIN_MAX_HOPS_DEFAULT`.
 * The `maxHops` port: the kernel fold calls it per chain so env-variable test
 * overrides take effect without needing a module reload.
 */
function chainMaxHops(): number {
  const raw = process.env.CODEGRAPH_RB_CHAIN_MAX_HOPS;
  if (raw === undefined) return CHAIN_MAX_HOPS_DEFAULT;
  const n = parseInt(raw, 10);
  return Number.isFinite(n) && n > 0 ? n : CHAIN_MAX_HOPS_DEFAULT;
}

/**
 * Ruby's answers for the shared chain fold
 * (`kernel/receiver-type-propagation.ts`). Frozen module-level singleton: the
 * fold threads `ctx` as an argument, so nothing is allocated per call site.
 */
export const RUBY_RECEIVER_TYPE_PORTS: ReceiverTypePorts = Object.freeze({
  singleHopType: rubySingleHopType,
  seedHead: rubySeedHead,
  memberTypeOf: (recv: RubyTypeRef, member: string, ctx: CallContext) => returnTypeOf(recv, member, ctx),
  // An untyped owner's link typed by what every candidate agrees on (bd tea-rags-mcp-2m83f.42).
  ownerIndependentMemberType: rubyConsensusMemberType,
  maxHops: chainMaxHops,
  // A dot inside a call's arguments is not a hop: `Serializer.new(result.data).as_json`
  // is two links, not three (bd tea-rags-mcp-2m83f.53 — 445 taxdome residual sites).
  splitReceiverHops,
});

/**
 * Resolve the static {@link RubyTypeRef} for a receiver — single-hop or
 * multi-hop dotted chain.
 *
 * @param receiver - Raw receiver text from the call site (e.g. `"user"`, `"@client"`, `"a.b.c"`).
 * @param atLine   - 1-based source line of the call; used for position-aware
 *                   local-binding lookup (`LocalBinding.line <= atLine`).
 * @param atColumn - 0-based column of the call when its site carries one
 *                   (`CallRef.startColumn`): a call inside a modifier condition
 *                   does not see the binding that modifier guards (bd
 *                   tea-rags-mcp-0qaht.55). Omitted, every binding reads as before.
 * @param ctx      - Per-call {@link CallContext} carrying `localBindings`,
 *                   `ivarTypes`, `classFieldTypes`, `associationTypes`,
 *                   `structuredReturnTypes`, `functionReturnTypes`,
 *                   `classAncestors`, and `callerScope`.
 * @returns A {@link RubyTypeRef} when the receiver's static type is known;
 *          `undefined` for unknowable receivers (constants, self, super,
 *          untyped index-access, unbound variables, or chains with an unknown hop).
 *
 * Every answer passes through {@link rubyReceiverForm}, so a NILABLE type
 * (bd tea-rags-mcp-27q0z) reaches callers as the one arm a call on it can
 * actually dispatch to. The fact channels keep stating `Firm|nil`; receiver
 * position is where that resolves to `Firm`, because `nil.foo` reaches no
 * in-project definition.
 */
export function typeOfReceiver(
  receiver: string,
  atLine: number,
  ctx: CallContext,
  atColumn?: number,
): RubyTypeRef | undefined {
  return propagateReceiverType(receiver, atLine, ctx, RUBY_RECEIVER_TYPE_PORTS, atColumn);
}

/**
 * {@link RUBY_RECEIVER_TYPE_PORTS} with the chain HEAD falling back to the naming
 * convention (`document` → the `Document` the caller's scope reaches) when no
 * fact types it (bd tea-rags-mcp-2m83f.32.5). Every later hop is still a fact.
 */
const RUBY_CONVENTION_ROOTED_RECEIVER_TYPE_PORTS: ReceiverTypePorts = Object.freeze({
  ...RUBY_RECEIVER_TYPE_PORTS,
  singleHopType: (receiver: string, atLine: number, ctx: CallContext, atColumn?: number) =>
    rubySingleHopType(receiver, atLine, ctx, atColumn) ?? conventionReceiverType(receiver, ctx),
});

/**
 * {@link typeOfReceiver} rooted on the naming convention when the head has no
 * fact. For strategies that demand a pinned member on the answer only — never
 * `chainType` or the dynamic-dispatch deferral, which treat a typed receiver as
 * a fact (see {@link conventionReceiverType}).
 */
export function typeOfConventionRootedReceiver(
  receiver: string,
  atLine: number,
  ctx: CallContext,
  atColumn?: number,
): RubyTypeRef | undefined {
  return propagateReceiverType(receiver, atLine, ctx, RUBY_CONVENTION_ROOTED_RECEIVER_TYPE_PORTS, atColumn);
}

/** Members every object or container answers (`dup`, `tap`, `fetch`, `name`): the value is the receiver's own. */
const CORE_ANSWERED_MEMBERS: ReadonlySet<string> = new Set([...RUBY_CORE_MEMBERS, ...RUBY_DUCK_VOCAB]);

/**
 * True when the chain receiver ends in a member NO Ruby file of the project
 * defines and no core class answers (bd tea-rags-mcp-m99j1.2.3): the framework
 * or a gem provides it (`account.errors`, `params.require(:x)`), so the class of
 * the value it returns is theirs to decide — positive evidence of an EXTERNAL
 * type, where a bare identifier carries none.
 *
 * Three exclusions keep it evidence rather than a guess:
 *
 *  - A member the walker synthesises is a definition — `attr_accessor :a`,
 *    `has_many :posts` and the other macros record the methods they declare — so
 *    a project-typed reader never reads as framework-provided.
 *  - A member every object answers ({@link CORE_ANSWERED_MEMBERS}) is left
 *    alone: its value is the receiver's own, which nothing here types.
 *  - A chain ROOTED in a type the project declares — a project constant, a
 *    typed local or `@ivar` — is left alone too: an undefined hop after it is a
 *    member the project's own class gained from a macro or a gem extension, and
 *    the class of its value is not the framework's to decide (bd
 *    tea-rags-mcp-2a5oo: a real miss stays a miss).
 *
 * Without a call position the root cannot be typed, so nothing is claimed.
 */
export function receiverChainTailIsFrameworkProvided(
  receiver: string,
  ctx: CallContext,
  atLine?: number,
  atColumn?: number,
): boolean {
  if (atLine === undefined) return false;
  const tail = receiverChainTailMember(receiver);
  if (
    tail === null ||
    CORE_ANSWERED_MEMBERS.has(tail) ||
    lookupRubySymbolsByShortName(ctx, tail, { role: "callee" }).length > 0
  ) {
    return false;
  }
  const root = stripCallArgs(splitReceiverHops(receiver)[0] ?? "")
    .trim()
    .replace(/&$/, "");
  if (root === "self" || isProjectDeclaredConstant(root, ctx)) return false;
  const rootType = typeOfReceiver(root, atLine, ctx, atColumn);
  return !(
    rootType !== undefined &&
    (rootType.form === "class" || rootType.form === "instance") &&
    isProjectDeclaredConstant(rootType.name, ctx)
  );
}

/**
 * Positive evidence that a chain ROOTED in a project-typed value leaves the
 * project (bd tea-rags-mcp-6vpb3 / mmre6): some hop of the chain is a member the
 * project DECLARES on the type(s) the root is known to hold, and every declared
 * value of that hop is outside the project — an external class, a container, nil.
 * `document.original_file.blob` with `document` a `TaxPreparation::Document`:
 * `has_one_attached :original_file` declares `#original_file`, and its value is
 * Active Storage's, so no in-project `#blob` is reachable — yet a name-matched
 * fan bound the call to every `#blob` the project spells, because the chain
 * typed to nothing (a union-typed root, a namesake of the hop elsewhere) and
 * the tail had project definitions. A typed root is where
 * {@link receiverChainTailIsFrameworkProvided} stops on purpose (bd
 * tea-rags-mcp-2a5oo); this continues from the declarations it left unread.
 *
 * The walk narrows as it goes: a hop with an in-project declared value keeps
 * that value's type for the next link and drops the arms that left. No
 * evidence without a declaration — a hop nothing declares on the current type's
 * chain has an unknown provider, and an unknown provider is no evidence (the
 * 2a5oo miss stays a miss); a member every object answers is skipped for the
 * same reason as above.
 */
/** One type the chain can stay on, and whether it was reached through a relation. */
interface ProjectArm {
  arm: NominalTypeRef;
  viaRelation: boolean;
}

/**
 * The project's own names for the owner of `type`: a BARE name's candidates in the
 * caller's nesting, widest enclosing scope inward, then the constant's full name
 * where the project declares it; the spelling as typed when none of these is
 * declared. A rescue clause, a parameter or an association spells a class bare
 * (`MarketplaceError`, `Bill`) while the facts and the ancestry record spell it
 * qualified (`Supporting::Marketplace::MarketplaceError`, `GettingPaid::Bill`);
 * asking for the bare name finds neither (bd tea-rags-mcp-6dbms,
 * tea-rags-mcp-j9thb).
 *
 * The nesting is one level per NAME. The walker records a compact declaration
 * (`class TaxPreparation::Documents::Duplicate`) as a single scope segment and a
 * nested one as several; a walk that takes a segment for a level tries only
 * `<class>::<name>` under a compact declaration and names nothing (bd
 * tea-rags-mcp-ag8ww, k7l81, j9thb — the trace of the monolith sites showed
 * `['TaxPreparation::Documents::Duplicate']` and a bare `Document` resolved to
 * the top-level namesake).
 */
export function canonicalOwners(type: NominalTypeRef, ctx: CallContext): string[] {
  const { name } = type;
  const owners: string[] = [];
  if (!name.includes("::")) {
    const nesting = ctx.callerScope.flatMap((segment) => segment.split("::"));
    for (let i = nesting.length; i > 0; i--) {
      const nested = `${nesting.slice(0, i).join("::")}::${name}`;
      if (!owners.includes(nested) && ctx.symbolTable.lookup(nested).length > 0) owners.push(nested);
    }
  }
  const declared = rubyConstantDeclarers(name, ctx)?.fq;
  if (declared !== undefined && !owners.includes(declared)) owners.push(declared);
  return owners.length > 0 ? owners : [name];
}

/**
 * True when every definition of `owner#member` the run holds is a column reader
 * the schema synthesises (`SymbolDefinition.isSchemaColumn`) and there is one.
 */
function schemaColumnReader(owners: readonly string[], member: string, ctx: CallContext): boolean {
  const ids = new Set(owners.map((owner) => `${owner}#${member}`));
  // Schema columns live beside the run's definitions and answer only this opt-in.
  const defs = ctx.symbolTable
    .lookupByShortName(member, { includeSchemaColumns: true })
    .filter((def) => ids.has(def.symbolId));
  return defs.length > 0 && defs.every((def) => def.isSchemaColumn === true);
}

/**
 * The class a YARD annotation gives a relation without its model —
 * `# @return [ActiveRecord::Relation]`. Such a receiver names no project class:
 * its scopes are the models' class methods, which the exact chain cannot walk
 * from the class alone (bd tea-rags-mcp-51j76: typing `invoices_of(firm)` by
 * that annotation dropped `Billing::Invoice.outstanding` with nothing in return).
 */
export function isRubyRelationClass(name: string): boolean {
  return name === "ActiveRecord::Relation" || name.endsWith("::Relation");
}

/** The first of {@link canonicalOwners}: the project's own name for the owner of `type`. */
export function canonicalOwner(type: NominalTypeRef, ctx: CallContext): string {
  return canonicalOwners(type, ctx)[0] ?? type.name;
}

export function typedChainLeavesProject(
  receiver: string,
  ctx: CallContext,
  atLine: number,
  atColumn?: number,
): boolean {
  const hops = splitReceiverHops(receiver);
  if (hops.length < 2) return false;
  const root = stripCallArgs(hops[0] ?? "")
    .trim()
    .replace(/&$/, "");
  if (root === "self") return false;
  let arms = rubyProjectArms(typeOfReceiver(root, atLine, ctx, atColumn), ctx);
  const links = hops.slice(1);
  for (const [index, link] of links.entries()) {
    const member = stripCallArgs(link).trim();
    if (member === "" || CORE_ANSWERED_MEMBERS.has(member) || arms.length === 0) {
      return false;
    }
    // A column reader the SCHEMA synthesises is ActiveRecord's own: through it no
    // project method is reachable, whether it is the called member or a hop before
    // it (bd tea-rags-mcp-uf3bo — `@actor.user.ga_client_id` reached a form's
    // namesake; `User#ga_client_id` is a column the schema declares, the project
    // never does). A real definition of the same reader on the same owner says the
    // model overrode the column, and the member stays the project's.
    if (
      schemaColumnReader(
        arms.flatMap(({ arm }) => canonicalOwners(arm, ctx)),
        member,
        ctx,
      )
    ) {
      return true;
    }
    // Each declared value with the type that declares it: a fact spells a nested class bare
    // (`@return [Payload]` on `OutboxEvent#payload`), and Ruby reads that from the DECLARING
    // scope, not the caller's (bd tea-rags-mcp-bafe8). Every name the project gives the arm's
    // class is asked: of two classes a bare spelling may denote, the one that DECLARES the
    // member is the one the chain is on.
    const declaredValues: { value: RubyTypeRef; owner: string }[] = [];
    for (const { arm } of arms) {
      for (const owner of canonicalOwners(arm, ctx)) {
        const value = declaredReturnTypeOf({ form: arm.form, name: owner }, member, ctx);
        if (value !== null) declaredValues.push({ value, owner });
      }
    }
    // Nothing declares the member on the current types' own chains.
    if (declaredValues.length === 0) {
      // Through a RELATION the member is the query interface's own when its name says
      // so (`exists?`, `pluck`: bd tea-rags-mcp-8s85u) and the chain leaves. Any other
      // member is a scope or a class method of the model, declared wherever it is — on
      // the model, on a concern it includes, on a parent (bd tea-rags-mcp-s4oiz: "not
      // declared on the model" lost `recurring_invoices.overdue.with_unprocessed_bills`)
      // — and the name match finds it; a scope answers the relation again, so the walk
      // goes on with the same arms and only the query interface can end it.
      if (arms.every(({ viaRelation }) => viaRelation)) {
        if (relationAnswersMember(member, ctx)) return true;
        continue;
      }
      // A SUBTYPE's declaration still says what it yields (bd tea-rags-mcp-j9thb — the root
      // typed as the base class, the attachment declared on a subclass).
      for (const { arm } of arms) {
        for (const owner of canonicalOwners(arm, ctx)) {
          for (const subtype of projectSubtypesOf(owner, ctx)) {
            const value = declaredReturnTypeOf({ form: arm.form, name: subtype }, member, ctx);
            if (value !== null) declaredValues.push({ value, owner: subtype });
          }
          // A MODULE's includers declare what the module only documents: a concern
          // annotated with `@return [User]` for a `user` its includers declare as
          // associations (bd tea-rags-mcp-uf3bo). The includers that declare the
          // member must agree.
          if (!isModuleOnlyConstant(owner, ctx)) continue;
          const agreed = includerAgreement(owner, arm.form, member, ctx);
          if (agreed !== null) declaredValues.push({ value: agreed, owner });
        }
      }
    }
    // No declaration anywhere below either: an unknown provider, no evidence.
    if (declaredValues.length === 0) return false;
    const staying = declaredValues.flatMap(({ value, owner }) =>
      rubyProjectArms(qualifyFactTypeName(value, owner, ctx), ctx),
    );
    if (staying.length === 0) {
      // A relation the walker typed by a class the project does not hold is
      // UNKNOWN, not leaving: `has_many … through:` gives the association's name
      // (`followers` → a `Follower` that exists nowhere) while the class it
      // ranges over is `Account` (bd tea-rags-mcp-e399r — `followers.local` lost
      // `Account.local`).
      if (declaredValues.every(({ value }) => value.form === "container")) return false;
      // The CALLED member is declared on a project type: it is reachable whatever
      // it answers — `event.payload.event_name` is `Payload#event_name` though the
      // attribute answers a String (bd tea-rags-mcp-bafe8). Only a hop BEFORE the
      // last one can take the chain out of the project.
      if (index === links.length - 1) return false;
      return true;
    }
    arms = staying;
  }
  return false;
}

const isNominal = (ref: RubyTypeRef): ref is NominalTypeRef => ref.form === "class" || ref.form === "instance";

/**
 * The ActiveRecord query interface as the relation's OWN members — what
 * `ActiveRecord::Relation` defines, so what no model's scope can be. The
 * residual taxonomy's list (`RAILS_RESIDUAL_FRAMEWORK_MEMBERS.relationMembers`)
 * plus the aggregations it leaves to the core vocabulary; a member every object
 * or container answers never reaches here (the walk skips it first).
 */
const RELATION_OWN_MEMBERS: ReadonlySet<string> = new Set([
  ...RAILS_RESIDUAL_FRAMEWORK_MEMBERS.relationMembers,
  "exists?",
  "none?",
  "one?",
  "many?",
  "calculate",
  "average",
  "minimum",
  "maximum",
  "sum",
  "update",
  "update!",
  "destroy",
  "find",
  "find_by",
  "find_by!",
  "first_or_create",
  "first_or_create!",
  "first_or_initialize",
  "find_or_create_by",
  "find_or_create_by!",
  "find_or_initialize_by",
  // The association's constructors, defined on the collection proxy itself.
  "build",
  "new",
  "create",
  "create!",
]);

export function relationAnswersMember(member: string, ctx: CallContext): boolean {
  if (!railsVocabularyActive(ctx)) return false;
  // A relation is also a collection and an Object: `present?`, `blank?`, `any?`
  // on it are the framework's as well, never a model's class method (bd
  // tea-rags-mcp-e399r: `package_services.present?` reached `DuplicatesMap`).
  return RELATION_OWN_MEMBERS.has(member) || frameworkAnswersMember(member, ctx);
}

/**
 * The types of `type` the project declares and a call can stay on — one, or
 * such arms of a union. A container of a project class stays as that class's
 * CLASS, marked as reached through a relation: a relation answers its model's
 * scopes and query methods, so a member on it is no evidence of leaving by
 * itself (bd tea-rags-mcp-51t5g: `payment.bills.by_recurring_invoices`). Any
 * other container, and nil, is nothing in-project to call on. A BARE name the
 * project holds only under a namespace is read lexically first, as
 * {@link canonicalOwner} does: the walker spells an association's class bare
 * (`Bill`) while the fact is keyed by the full name
 * (`GettingPaid::Bill.by_recurring_invoices`), and dropping the arm there read
 * the chain as untyped (bd tea-rags-mcp-ag8ww).
 */
function rubyProjectArms(type: RubyTypeRef | undefined, ctx: CallContext): ProjectArm[] {
  if (type === undefined) return [];
  const projectArms: ProjectArm[] = [];
  const names = new Set<string>();
  const keep = (arm: NominalTypeRef, viaRelation: boolean): void => {
    if (names.has(arm.name)) return;
    names.add(arm.name);
    projectArms.push({ arm, viaRelation });
  };
  const declared = (arm: NominalTypeRef): boolean =>
    isProjectDeclaredConstant(arm.name, ctx) || isProjectDeclaredConstant(canonicalOwner(arm, ctx), ctx);
  for (const arm of type.form === "union" ? type.members : [type]) {
    // A relation the annotation names without its model stays as a relation of an
    // unknown model: its scopes keep the relation, its query members are the
    // framework's (bd tea-rags-mcp-51j76 — `invoices_of(firm).outstanding.exists?`
    // reached four seed classes once the scope came back).
    if (isNominal(arm) && isRubyRelationClass(arm.name)) {
      keep({ form: "class", name: arm.name }, true);
    } else if (isNominal(arm) && declared(arm)) keep(arm, false);
    else if (arm.form === "container" && isNominal(arm.element) && declared(arm.element)) {
      keep({ form: "class", name: arm.element.name }, true);
    }
  }
  return projectArms;
}

/**
 * The type a receiver BOUND TO A METHOD CALL carries — the `localCallBindings`
 * channel ({@link boundCallReturnTypeVia}), with a written receiver of that
 * call typed by this engine's own {@link typeOfReceiver} (bd
 * tea-rags-mcp-0qaht.56).
 */
export function boundCallReturnType(
  receiver: string,
  ctx: CallContext,
  site?: Pick<CallRef, "startLine" | "startColumn">,
): RubyTypeRef | undefined {
  return boundCallReturnTypeVia(receiver, ctx, typeOfReceiver, site);
}

/**
 * Whatever a fact types a local the walker saw ASSIGNED from a call to: the
 * bound-call pass's answer, or else the type of the expression it was assigned
 * from (`bills = payment.bills` → the relation `payment.bills` types to). The
 * pass reads a relation answer as no single target on purpose — a relation
 * cannot be pinned — so {@link boundCallReturnType} says nothing for it; the
 * fan's typedness gate and the miss classifier still need the fact (bd
 * tea-rags-mcp-94b5a: `bills.present?` fanned to every `#present?`).
 */
export function boundCallValueType(
  receiver: string,
  ctx: CallContext,
  site: Pick<CallRef, "startLine" | "startColumn">,
): RubyTypeRef | undefined {
  const pinned = boundCallReturnType(receiver, ctx, site);
  if (pinned !== undefined) return pinned;
  const write = receiverWriteOf(receiver, identifierEntry(ctx.localCallBindings, receiver) ?? "", ctx, site);
  return write === undefined ? undefined : typeOfReceiver(write.receiver, write.line, ctx);
}

/** Ruby's `singleHopType` port: a receiver with no dot in it. */
/**
 * The model of the AR RELATION a call-result local holds at `site` (bd
 * tea-rags-mcp-89k7k.35.29) — `result = collection_items` then
 * `result.with_accounts` — or `undefined`.
 *
 * Read POSITIONALLY, through the same receiver fold `chainType` uses: the
 * binding visible above the call, so `scope = scope.not_excluded_by(x)` reads
 * the relation the right-hand side was sent to, never its own statement's
 * result. Only a local the walker recorded as a call result is asked — a
 * receiver bound any other way keeps every reading it had.
 */
export function callResultRelationModel(
  site: Pick<CallRef, "receiver" | "startLine" | "startColumn">,
  ctx: CallContext,
): string | undefined {
  const { receiver } = site;
  if (!receiver || identifierEntry(ctx.callResultBindings, receiver) === undefined) return undefined;
  return activeRecordRelationModel(typeOfReceiver(receiver, site.startLine, ctx, site.startColumn), ctx);
}

function rubySingleHopType(
  receiver: string,
  atLine: number,
  ctx: CallContext,
  atColumn?: number,
): RubyTypeRef | undefined {
  // ── Index-access on a typed container: `arr[i]` → element type (Task 1.6) ─
  // When the outermost operation is `[...]` and the base var has a container
  // binding, return the element type so call sites like `arr[0].title` can
  // resolve to the element class rather than being suppressed as untrackable.
  // UNTYPED containers (no binding or non-container typeRef) return `undefined`
  // — suppression is preserved as before.
  const trimmed = receiver.trimEnd();
  if (trimmed.endsWith("]") && trimmed.includes("[")) {
    const bracketIdx = trimmed.indexOf("[");
    const baseVar = bracketIdx > 0 ? trimmed.slice(0, bracketIdx) : "";
    if (baseVar && /^[a-z_]\w*$/.test(baseVar)) {
      const baseBinding = resolveLocalBinding(ctx.localBindings, baseVar, atLine, atColumn);
      if (baseBinding?.typeRef?.form === "container") {
        return baseBinding.typeRef.element;
      }
    }
    // Untyped index-access → undefined (suppression unchanged).
    return undefined;
  }

  // ── @ivar ───────────────────────────────────────────────────────────────
  if (IVAR_RECEIVER.test(receiver)) {
    return resolveIvarType(receiver, ctx);
  }

  // ── Local variable binding ───────────────────────────────────────────────
  // Only plain lowercase identifiers can be local variables in Ruby. A
  // capitalized identifier is a constant; `self`/`super` are keywords. We rely
  // on `resolveLocalBinding` returning `undefined` for constants/keywords (no
  // binding recorded), so no pre-filter on casing is strictly required — but
  // dotted receivers and ivars are already guarded above, and index-access
  // (`arr[0]`) is handled above. The explicit chain guard above is the only
  // structural guard needed.
  const coalesced = callResultBindingsEnabled()
    ? coalescedCallResultType(receiver, atLine, ctx, typeOfReceiver)
    : undefined;
  if (coalesced !== undefined) return coalesced.type;
  const binding = resolveLocalBinding(ctx.localBindings, receiver, atLine, atColumn);
  // ── Nullary self-call receiver (bd tea-rags-mcp-pr7fu) ───────────────────
  // An unbound lowercase identifier in receiver position is not a variable —
  // Ruby has no implicit declaration, so `current_client.foo` can only be a
  // ZERO-ARG method call on self or an ancestor. Its return fact types the
  // receiver exactly as a local binding would.
  if (!binding) {
    return (
      callResultLocalType(receiver, atLine, ctx) ??
      nullaryReceiverType(receiver, ctx) ??
      // A call WITH arguments on self: `current(id)` (bd tea-rags-mcp-qbc8x).
      selfCallReceiverType(receiver, ctx)
    );
  }

  // Prefer the richer typeRef (union / container) when present (INFRA-A);
  // fall back to reconstructing from type + valueKind for plain bindings.
  return (
    binding.typeRef ?? {
      form: binding.valueKind === "class" ? "class" : "instance",
      name: binding.type,
    }
  );
}

/**
 * Default of the call-result fold when `CODEGRAPH_RB_CALL_RESULT_BINDINGS` is
 * unset (bd tea-rags-mcp-m99j1.1.62). `0` / `false` turn it off.
 */
export const RUBY_CALL_RESULT_BINDINGS_DEFAULT = true;

function callResultBindingsEnabled(): boolean {
  const raw = process.env.CODEGRAPH_RB_CALL_RESULT_BINDINGS;
  if (raw === undefined) return RUBY_CALL_RESULT_BINDINGS_DEFAULT;
  return raw !== "0" && raw !== "false";
}

/**
 * The type of a local assigned from a call the walker could not type (bd
 * tea-rags-mcp-m99j1.1.62): the right-hand side's callee spelling
 * (`callResultBindings`, `filter = @account.custom_filters.create!(…)`) is
 * folded through this same receiver chain, as if it had been written at the
 * call site. The fold runs AT the assignment's line, so a root naming the
 * local itself (`scope = scope.filtered_for(x)`) reads the binding ABOVE it;
 * a binding is visible only after its statement (`endLine < atLine`), so each
 * nested fold asks about a strictly earlier line and the recursion ends.
 *
 * Asked only when the walker bound no type itself — a `localBindings` entry is
 * a type it READ, a fold is an inference — and ahead of the nullary self-call
 * reading, because a name the method assigns is a local, not a self-call.
 * When the fold types nothing the nullary reading still answers, exactly as
 * before this channel existed.
 *
 * Only a NOMINAL answer naming a class the run declares is kept. A container,
 * union or external type would make `chainType` CONTINUE or DROP a call an
 * older reading resolves, and a fact can name a class nobody declares
 * (`belongs_to :status` singularized to `Statu`) — measured on mastodon, that
 * phantom dropped three exact `status.*` edges the naming convention owned.
 * The one container kept is an AR RELATION over a project model (bd
 * tea-rags-mcp-89k7k.35.29): `chainType` still CONTINUEs on it, and the
 * bound-call reader is what pins its members on the model's class.
 */
function callResultLocalType(receiver: string, atLine: number, ctx: CallContext): RubyTypeRef | undefined {
  const bindings = identifierEntry(ctx.callResultBindings, receiver);
  if (bindings === undefined || !callResultBindingsEnabled()) return undefined;
  let nearest: CallResultBinding | undefined;
  for (const binding of bindings) {
    const visibleFrom = binding.endLine ?? binding.line;
    if (visibleFrom < atLine && (nearest === undefined || binding.line > nearest.line)) nearest = binding;
  }
  if (nearest === undefined) return undefined;
  const selfClassMember = nearest.callee.startsWith("self.class.")
    ? nearest.callee.slice("self.class.".length).split(".")[0]
    : undefined;
  const enclosingClass = ctx.callerScope.join("::");
  const anchored =
    selfClassMember !== undefined &&
    ctx.callerSymbolId?.includes("#") &&
    declaredReturnType(enclosingClass, selfClassMember, ctx) !== undefined;
  const callee = anchored ? `${enclosingClass}.${nearest.callee.slice("self.class.".length)}` : nearest.callee;
  const folded = typeOfReceiver(callee, nearest.line, ctx);
  if (activeRecordRelationModel(folded, ctx) !== undefined) return folded;
  if (folded === undefined || (folded.form !== "class" && folded.form !== "instance")) return undefined;
  if (folded.form === "instance" && isModuleOnlyConstant(folded.name, ctx)) return undefined;
  // A self.class call is anchored to the declaring class, unlike a bare
  // association's inferred spelling. Preserve its qualified external answer;
  // the dynamic gate must not replace that object with project namesakes.
  return isProjectDeclaredConstant(folded.name, ctx) || (anchored && folded.name.includes("::")) ? folded : undefined;
}

/** Framework ownership from a normalized binding; never a caller-parameter type fact. */
export function callResultRelationOwnsMember(call: CallRef, ctx: CallContext): boolean {
  const local = call.receiver;
  if (!local || !railsVocabularyActive(ctx) || !relationAnswersMember(call.member, ctx)) return false;
  if (typeOfReceiver(local, call.startLine, ctx, call.startColumn) !== undefined) return false;
  const writes = identifierEntry(ctx.localAssignmentLines, local);
  if (!writes) return false;
  const lastWrite = Math.max(...writes.filter((line) => line <= call.startLine));
  const binding = identifierEntry(ctx.callResultBindings, local)?.find(
    (entry) => !entry.coalesces && entry.line === lastWrite,
  );
  if (binding?.unconditionalUntilLine === undefined || (binding.endLine ?? binding.line) >= call.startLine) {
    return false;
  }
  if (call.startLine > (binding.scopeEndLine ?? binding.unconditionalUntilLine)) return false;
  if (typeOfReceiver(binding.callee, binding.line, ctx) !== undefined) return false;
  const segments = binding.callee.split(".");
  const catalogue = catalogueFor(ctx.declaredDependencies);
  const builderIndex = segments.findLastIndex(
    (member, index) => index > 0 && isRubyArRelationBuilder(member) && catalogue.relationReturning.has(member),
  );
  // Recover a composed relation suffix, not a lone Enumerable/Hash namesake.
  if (
    builderIndex < 0 ||
    builderIndex === segments.length - 1 ||
    !segments.slice(builderIndex).every((member) => catalogue.relationReturning.has(member))
  ) {
    return false;
  }
  const member = segments[builderIndex];
  const declarations = lookupRubySymbolsByShortName(ctx, member, { role: "callee" });
  if (
    declarations.some((definition) => {
      if (!definition.symbolId.endsWith(`.${member}`)) return true;
      const owner = definition.symbolId.slice(0, -member.length - 1);
      return (
        activeRecordRelationModel({ form: "container", element: { form: "instance", name: owner } }, ctx) === undefined
      );
    })
  ) {
    return false;
  }
  const receiver = segments.slice(0, builderIndex).join(".");
  const type = typeOfReceiver(receiver, binding.line, ctx);
  return (
    type === undefined ||
    activeRecordRelationModel(type, ctx) !== undefined ||
    ((type.form === "instance" || type.form === "class") && isRubyRelationClass(type.name))
  );
}

/**
 * A bare-constant chain head. Two ways the first link can be typed, declared
 * facts FIRST:
 *
 *  1. DECLARED (bd tea-rags-mcp-6zpds) — the project itself states what the
 *     member returns on that constant (`scope :without_deleted` →
 *     `container(Owner)`, a YARD `@return`, an inherited fact). Custom scopes
 *     live only here; the generic vocabulary cannot know them.
 *  2. VOCABULARY (rvw34 gap b) — a framework/Ruby instance-returning verb
 *     (`new`/`find`/`create!`…) makes the chain an instance of the constant:
 *     `PostStatusService.new` is definitionally a PostStatusService. So does the
 *     stdlib's `Singleton` on a class that includes it: `TagManager.instance` is
 *     the one TagManager there is.
 *  3. RELATION (bd tea-rags-mcp-2m83f.32.3) — an ActiveRecord query method on an
 *     AR model (`Message.select(1)`, `Firm.where(…)`) is a relation of it.
 *
 * A root-anchored head (`::Firm`) names the same constant as `Firm`.
 *
 * Both are zero-fabrication. A bare-const head that is neither declared nor
 * vocabulary (`Config.value`) is still NOT typed.
 */
function rubySeedHead(
  head: string,
  firstLink: string | undefined,
  ctx: CallContext,
): { type: RubyTypeRef; consumedMembers: 0 | 1 } | undefined {
  if (firstLink === undefined || !CONST_HEAD.test(head)) return undefined;
  const constant = head.startsWith("::") ? head.slice(2) : head;
  const firstMember = stripCallArgs(firstLink);
  const declared = declaredReturnType(constant, firstMember, ctx);
  if (declared !== undefined) {
    return { type: createRubyTypeRefOverReceiver(declared, constant, ctx), consumedMembers: 1 };
  }
  if (catalogueFor(ctx.declaredDependencies).instanceReturning.has(firstMember)) {
    return { type: { form: "instance", name: constant }, consumedMembers: 1 };
  }
  // A class that includes `Singleton` answers `instance` with its one instance, as it
  // answers `new` with a fresh one. Untyped, `ActivityPub::TagManager.instance.uri_for(x)`
  // reached every `#uri_for` — `OStatus::TagManager#uri_for` among them (the probe of the
  // live mastodon graph). A class without the module is not typed: an `instance` of its
  // own is its own to declare, and a declared fact above already won.
  if (firstMember === "instance" && collectAncestorChain(constant, ctx).includes("Singleton")) {
    return { type: { form: "instance", name: constant }, consumedMembers: 1 };
  }
  const relation = activeRecordQueryReturn(constant, firstMember, ctx);
  return relation === undefined ? undefined : { type: relation, consumedMembers: 1 };
}

/**
 * The ONE authority for "what type does `@ivar` hold inside the caller's class"
 * (bd tea-rags-mcp-wr7ku). Two channels carry ivar types and every reader must
 * consult both, in this order:
 *
 *  1. `ctx.ivarTypes` — type-SOURCE facts (`RubyTypeFact` of `kind:"ivar"`,
 *     merged run-global by the codegraph provider). Declared types win.
 *  2. `ctx.classFieldTypes` — the walker's AST inference over `@x = Const.new`
 *     assignments (`collectRubyIvarFieldTypes`), per-file. The channel that
 *     actually carries facts today: no INLINE type source emits `kind:"ivar"`
 *     yet, so (1) stays empty until a sidecar/Sorbet source lands.
 *
 * The enclosing-class key is `ctx.callerScope.join("::")` — the same key
 * `collectRubyClassAncestors` / `collectRubyIvarFieldTypes` produce. Unknown
 * ivar → `undefined`; callers own the resulting silence.
 */
export function ivarTypeName(ivar: string, ctx: CallContext): string | undefined {
  if (ctx.callerScope.length === 0) return undefined;
  const scopeKey = ctx.callerScope.join("::");
  return (
    identifierEntry(identifierEntry(ctx.ivarTypes, scopeKey), ivar) ??
    identifierEntry(identifierEntry(ctx.classFieldTypes, scopeKey), ivar)
  );
}

/** {@link ivarTypeName} lifted to the engine's structured ref (always instance form). */
export function resolveIvarType(ivar: string, ctx: CallContext): RubyTypeRef | undefined {
  const name = ivarTypeName(ivar, ctx);
  return name === undefined
    ? identifierEntry(identifierEntry(ctx.classFieldUnionTypes, ctx.callerScope.join("::")), ivar)
    : { form: "instance", name };
}
