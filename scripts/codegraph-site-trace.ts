#!/usr/bin/env -S npx tsx
/**
 * codegraph-site-trace — the resolver's evidence for a few call sites of a corpus.
 *
 * The chain-tally harness scores every site and keeps only the answer; when a site's
 * answer is wrong, the rows say what it is, not why. This runs the same harness with
 * its `onSite` observer and, for every site at the given file and line, prints one
 * JSON line with the facts the Ruby resolver decided on:
 *
 *   - the context the site was resolved against (caller scope, the root's binding);
 *   - what `typeOfReceiver` says for the root and for every prefix of the chain;
 *   - the "chain leaves the project" walk hop by hop: each arm's canonical owner,
 *     the value the project declares for the hop, the arms that stay — the same
 *     reads `typedChainLeavesProject` makes (a mirror for diagnosis, not the rule
 *     itself, whose verdict is printed beside them);
 *   - the facts the walk could have read: every return fact whose key ends in the
 *     hop's member, the ancestry record of each owner, the name-matched candidates.
 *
 * Ruby. One corpus walk, the caller-parameter pass on (as the monolith runs have it).
 *
 *   npx tsx scripts/codegraph-site-trace.ts --corpus <root> \
 *     --site app/lib/tech/event_dispatcher/stream.rb:87 --site app/models/x.rb:12
 */
import { DEFAULT_AMBIGUOUS_RESOLVE_MODE, type CallContext } from "../src/core/contracts/types/codegraph.js";
import type { RubyTypeRef } from "../src/core/contracts/types/language.js";
import { splitReceiverHops, stripCallArgs, type NominalTypeRef } from "../src/core/domains/language/kernel/index.js";
import { activeRecordRelationModel } from "../src/core/domains/language/ruby/resolver/strategies/ruby-active-record-return-types.js";
import {
  isProjectDeclaredConstant,
  qualifyFactTypeName,
  receiverWriteOf,
} from "../src/core/domains/language/ruby/resolver/strategies/ruby-bound-call-return-types.js";
import { resolveConventionReceiverTarget } from "../src/core/domains/language/ruby/resolver/strategies/ruby-convention-receiver.js";
import { declaredReturnTypeOf } from "../src/core/domains/language/ruby/resolver/strategies/ruby-member-return-types.js";
import { selfMemberReturnType } from "../src/core/domains/language/ruby/resolver/strategies/ruby-return-facts.js";
import {
  lookupRubySymbolsByShortName,
  rubyMemberLookupRole,
} from "../src/core/domains/language/ruby/resolver/strategies/short-name-lookup.js";
import {
  boundCallReturnType,
  canonicalOwner,
  receiverChainTailIsFrameworkProvided,
  relationAnswersMember,
  typedChainLeavesProject,
  typeOfReceiver,
} from "../src/core/domains/language/ruby/resolver/strategies/type-propagation.js";
import { run, type TallySite } from "./codegraph-chain-tally.js";

interface SiteKey {
  relPath: string;
  line: number;
}

const read = (argv: readonly string[], flag: string): string | undefined => {
  const index = argv.indexOf(flag);
  return index >= 0 ? argv[index + 1] : undefined;
};
const readAll = (argv: readonly string[], flag: string): string[] =>
  argv.flatMap((arg, index) => (arg === flag && argv[index + 1] !== undefined ? [argv[index + 1]] : []));

const parseSite = (text: string): SiteKey => {
  const cut = text.lastIndexOf(":");
  if (cut <= 0) throw new Error(`--site expects <file>:<line>, got "${text}"`);
  return { relPath: text.slice(0, cut), line: Number(text.slice(cut + 1)) };
};

const describe = (ref: RubyTypeRef | undefined): unknown =>
  ref === undefined ? null : ref.form === "container" ? { container: ref.element } : ref;

/** The arms `typedChainLeavesProject` keeps for `type` — its `rubyProjectArms`, mirrored. */
interface Arm {
  arm: NominalTypeRef;
  viaRelation: boolean;
}
const isNominal = (ref: RubyTypeRef): ref is NominalTypeRef => ref.form === "class" || ref.form === "instance";
function projectArms(type: RubyTypeRef | undefined, ctx: CallContext): Arm[] {
  if (type === undefined) return [];
  const arms: Arm[] = [];
  const names = new Set<string>();
  const declared = (arm: NominalTypeRef): boolean =>
    isProjectDeclaredConstant(arm.name, ctx) || isProjectDeclaredConstant(canonicalOwner(arm, ctx), ctx);
  for (const ref of type.form === "union" ? type.members : [type]) {
    const kept: Arm | null =
      isNominal(ref) && declared(ref)
        ? { arm: ref, viaRelation: false }
        : ref.form === "container" && isNominal(ref.element) && declared(ref.element)
          ? { arm: { form: "class", name: ref.element.name }, viaRelation: true }
          : null;
    if (kept === null || names.has(kept.arm.name)) continue;
    names.add(kept.arm.name);
    arms.push(kept);
  }
  return arms;
}

/** What `boundCallReturnType` read for a local: the write, its receiver's type, the flat fact. */
function boundCallWriteOf(receiver: string, ctx: CallContext, atLine: number, atColumn?: number): unknown {
  const spelling = ctx.localCallBindings?.[receiver];
  if (spelling === undefined) return { spelling: undefined };
  const write = receiverWriteOf(receiver, spelling, ctx, { startLine: atLine, startColumn: atColumn });
  const positioned = (ctx.callResultBindings?.[receiver] ?? []).map((entry) => ({
    line: entry.line,
    callee: entry.callee,
  }));
  return {
    spelling,
    write: write && {
      line: write.line,
      receiver: write.receiver,
      receiverType: describe(typeOfReceiver(write.receiver, write.line, ctx)),
    },
    positioned,
    flatFact: ctx.functionReturnTypes?.[spelling] ?? null,
    selfMember: describe(selfMemberReturnType(spelling, ctx)),
  };
}

/** The hop-by-hop walk of `typedChainLeavesProject`, recorded. */
function walk(hops: readonly string[], ctx: CallContext, atLine: number, atColumn?: number): unknown[] {
  const steps: unknown[] = [];
  const root = hops[0] ?? "";
  let arms = projectArms(typeOfReceiver(root, atLine, ctx, atColumn), ctx);
  for (const member of hops.slice(1)) {
    const armsBefore = arms.map(({ arm, viaRelation }) => ({
      type: describe(arm),
      owner: canonicalOwner(arm, ctx),
      viaRelation,
      ancestors: ctx.classAncestors?.[canonicalOwner(arm, ctx)] ?? null,
      declared: describe(
        declaredReturnTypeOf({ form: arm.form, name: canonicalOwner(arm, ctx) }, member, ctx) ?? undefined,
      ),
    }));
    const declaredValues: { value: RubyTypeRef; owner: string; qualified: RubyTypeRef | undefined }[] = [];
    for (const { arm } of arms) {
      const owner = canonicalOwner(arm, ctx);
      const value = declaredReturnTypeOf({ form: arm.form, name: owner }, member, ctx);
      if (value !== null) declaredValues.push({ value, owner, qualified: qualifyFactTypeName(value, owner, ctx) });
    }
    const staying = declaredValues.flatMap(({ value, owner }) =>
      projectArms(qualifyFactTypeName(value, owner, ctx), ctx),
    );
    steps.push({
      member,
      arms: armsBefore,
      declaredValues,
      staying: staying.map(({ arm, viaRelation }) => ({ type: describe(arm), viaRelation })),
      factsEndingInMember: Object.entries(ctx.structuredReturnTypes ?? {})
        .filter(([key]) => key.endsWith(`#${member}`) || key.endsWith(`.${member}`))
        .slice(0, 12)
        .map(([key, value]) => ({ key, value: describe(value) })),
      relationAnswersMember:
        arms.length > 0 && arms.every(({ viaRelation }) => viaRelation) ? relationAnswersMember(member, ctx) : null,
    });
    if (declaredValues.length === 0 || staying.length === 0) break;
    arms = staying;
  }
  return steps;
}

function traceOf(site: TallySite): unknown {
  const { call, ctx } = site;
  const atLine = call.startLine;
  const atColumn = call.startColumn;
  const chain = call.receiver === null ? call.member : `${call.receiver}.${call.member}`;
  const rawHops = splitReceiverHops(chain);
  const hops = rawHops.map((hop) => stripCallArgs(hop).trim().replace(/&$/, ""));
  const root = hops[0] ?? "";
  const receiverType = call.receiver === null ? undefined : typeOfReceiver(call.receiver, atLine, ctx, atColumn);
  return {
    site: `${site.relPath}:${atLine}`,
    call: call.callText.slice(0, 240),
    receiver: call.receiver,
    member: call.member,
    callerScope: ctx.callerScope,
    callerSymbolId: ctx.callerSymbolId ?? null,
    ctxKeys: Object.keys(ctx),
    hops,
    root: {
      name: root,
      binding: ctx.localBindings?.[root] ?? null,
      callBinding: ctx.localCallBindings?.[root] ?? null,
      type: describe(typeOfReceiver(root, atLine, ctx, atColumn)),
      projectConstant: isProjectDeclaredConstant(root, ctx),
    },
    typeOfPrefix: rawHops
      .slice(1)
      .map((_, index) => describe(typeOfReceiver(rawHops.slice(0, index + 2).join("."), atLine, ctx, atColumn))),
    receiverType: describe(receiverType),
    boundCallType:
      call.receiver === null
        ? null
        : describe(boundCallReturnType(call.receiver, ctx, { startLine: atLine, startColumn: atColumn })),
    // A local bound to a call: the positioned write the binding reads — its receiver, that
    // receiver's type at the write, and the flat fact that answers when the receiver is untyped
    // (bd tea-rags-mcp-2h59t: a flat fact of another owner's `mapping` typed the local).
    boundCallWrite: boundCallWriteOf(call.receiver ?? "", ctx, atLine, atColumn),
    relationModel: receiverType === undefined ? null : activeRecordRelationModel(receiverType, ctx),
    tailFrameworkProvided:
      call.receiver === null ? null : receiverChainTailIsFrameworkProvided(call.receiver, ctx, atLine, atColumn),
    leaves: typedChainLeavesProject(chain, ctx, atLine, atColumn),
    // `leavesUpTo[k]`: true when hop k (1-based) takes the chain out — the same walk with a
    // link after it, so the called member's own declaration is not the last one.
    leavesUpTo: hops
      .slice(1)
      .map((_, index) =>
        typedChainLeavesProject(`${hops.slice(0, index + 2).join(".")}.__trace__`, ctx, atLine, atColumn),
      ),
    walk: walk(hops, ctx, atLine, atColumn),
    namesakes: lookupRubySymbolsByShortName(ctx, call.member, { role: rubyMemberLookupRole(call) })
      .slice(0, 12)
      .map((def) => def.symbolId),
    // The convention pass's one target for this receiver (its three gates, the default mode),
    // and the schema column readers of the member — definitions the typed path joins only
    // behind the opt-in lookup (bd tea-rags-mcp-sbewi: `mention.silent` reached the scope).
    convention:
      call.receiver === null
        ? null
        : (resolveConventionReceiverTarget(call, ctx, DEFAULT_AMBIGUOUS_RESOLVE_MODE)?.targetSymbolId ?? null),
    schemaColumns: lookupRubySymbolsByShortName(ctx, call.member, {
      role: rubyMemberLookupRole(call),
      includeSchemaColumns: true,
    })
      .filter((def) => def.isSchemaColumn === true)
      .slice(0, 12)
      .map((def) => def.symbolId),
    verdict: {
      outcome: site.verdict.outcome,
      missBucket: site.verdict.missBucket ?? null,
      edges: site.verdict.edges.map((edge) => edge.targetSymbolId ?? `(file) ${edge.targetRelPath}`),
    },
  };
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const sites = readAll(argv, "--site").map(parseSite);
  if (sites.length === 0) throw new Error("give at least one --site <file>:<line>");
  const wanted = new Set(sites.map((site) => `${site.relPath}:${site.line}`));
  const result = await run(
    read(argv, "--corpus") ?? process.cwd(),
    read(argv, "--lang") ?? "ruby",
    null,
    Number.MAX_SAFE_INTEGER,
    true,
    true,
    {
      timeOnly: true,
      callerParams: true,
      onSite: (site) => {
        if (!wanted.has(`${site.relPath}:${site.call.startLine}`)) return;
        process.stdout.write(`${JSON.stringify(traceOf(site))}\n`);
      },
    },
  );
  process.stderr.write(`${result.rows.length} rows scored; traced ${sites.length} site(s)\n`);
}

main().catch((error: unknown) => {
  process.stderr.write(`${String(error)}\n`);
  process.exitCode = 1;
});
