/**
 * Env variable reads (bd tea-rags-mcp-rgogz) — `FileExtraction.envVariableReads`,
 * collected once for every language by `composeExtractionWalker`.
 *
 * One reading serves all grammars. A key — `^[A-Z][A-Z0-9_]{2,}$` — is read
 * when it is
 *
 *   - a string argument of a call whose callee chain has an env word
 *     (`os.Getenv("X")`, `ENV.fetch("X")`, `positiveIntFromEnv("X")`);
 *   - the index of an env object (`os.environ["X"]`, `System.getenv()["X"]`);
 *   - a property of an env VALUE (`process.env.X`), destructuring included.
 *
 * What differs between grammars is the spelling of those shapes, so it is held
 * in the node-type tables below, never in a branch on the language. A language
 * whose environment has an exception of its own (Rack's `env`, a Rust builder's
 * `.env(k, v)`) injects an {@link EnvVariableAccessVeto} from its directory; a
 * syntax with no receiver at all (shell `$X`) is that language's own pass, built
 * on {@link toEnvVariableReadFact}.
 *
 * Children are read by POSITION, not by field name: materialization keeps one
 * field name per child, so a field a grammar registers twice would read nothing
 * on a real index (`domains/language/CLAUDE.md`, Gotchas).
 */

import type { AstNode } from "../../../contracts/types/ast.js";
import type { EnvVariableReadFact } from "../../../contracts/types/codegraph.js";
import type { WalkContext } from "../../../contracts/types/language.js";
import { innermostChunkSymbolId } from "./innermost-chunk.js";

const EXPRESSION_LIMIT = 200;

/** One candidate read, as an {@link EnvVariableAccessVeto} judges it. */
export interface EnvVariableAccess {
  readonly name: string;
  readonly form: "call" | "index" | "property";
  /** Names of the callee / receiver chain, outermost first: `os.environ.get` → `os`, `environ`, `get`. */
  readonly segments: readonly string[];
  /** Arguments of the call; 0 for the other forms. */
  readonly argumentCount: number;
}

/** `true` when a language knows the access is no read of the process environment. */
export type EnvVariableAccessVeto = (access: EnvVariableAccess) => boolean;

/** The spelling an env variable name must have to count. */
export function isEnvVariableName(text: string): boolean {
  return /^[A-Z][A-Z0-9_]{2,}$/.test(text);
}

const ENV_WORDS: ReadonlySet<string> = new Set(["env", "envs", "environ", "environment", "getenv", "envvar"]);
/** `request.env` is what the HTTP server handed over, not the process environment. */
const REQUEST_WORDS: ReadonlySet<string> = new Set(["request", "req"]);
/** First word of a callee that changes the environment instead of reading it. */
const MUTATOR_WORDS: ReadonlySet<string> = new Set([
  "add",
  "clear",
  "del",
  "delenv",
  "delete",
  "put",
  "putenv",
  "remove",
  "set",
  "setenv",
  "store",
  "stub",
  "unset",
  "unsetenv",
  "with",
]);
/** `Environment.valueOf("PRODUCTION")` looks up a constant of a type, not a variable. */
const ENUM_LOOKUPS: ReadonlySet<string> = new Set(["from", "fromValue", "tryFrom", "valueOf"]);
/** The bare type names whose call is a constructor: `Environment("PRODUCTION")`. */
const ENV_TYPE_NAMES: ReadonlySet<string> = new Set(["Env", "Environ", "Environment"]);

const STRING_LITERALS: ReadonlySet<string> = new Set([
  "encapsed_string",
  "interpreted_string_literal",
  "line_string_literal",
  "raw_string_literal",
  "string",
  "string_literal",
  "template_string",
]);
/** Wrappers a grammar puts between an argument list and the argument. */
const ARGUMENT_WRAPPERS: ReadonlySet<string> = new Set(["argument", "value_argument"]);
const ARGUMENT_LISTS: ReadonlySet<string> = new Set(["argument_list", "arguments", "value_arguments"]);
const INDEXES: ReadonlySet<string> = new Set([
  "element_reference",
  "index_expression",
  "subscript",
  "subscript_expression",
]);
const PROPERTIES: ReadonlySet<string> = new Set([
  "attribute",
  "field_access",
  "field_expression",
  "member_access_expression",
  "member_expression",
  "navigation_expression",
  "nullsafe_member_access_expression",
  "selector_expression",
]);
/** Node types whose named children are the links of one chain. */
const CHAIN_LINKS: ReadonlySet<string> = new Set([
  ...PROPERTIES,
  "call",
  "call_expression",
  "call_suffix",
  "function_call_expression",
  "generic_function",
  "macro_invocation",
  "member_call_expression",
  "message_expression",
  "method_invocation",
  "navigation_suffix",
  "new_expression",
  "nullsafe_member_call_expression",
  "object_creation_expression",
  "scoped_call_expression",
  "scoped_identifier",
]);
/** Node types that are their first named child, as far as a chain is concerned. */
const FIRST_CHILD_WRAPPERS: ReadonlySet<string> = new Set([
  "as_expression",
  "non_null_expression",
  "parenthesized_expression",
  "satisfies_expression",
]);
const CHAIN_NOISE: ReadonlySet<string> = new Set(["comment", "optional_chain", "type_arguments"]);
/** Wrappers between a write target and its assignment. */
const TARGET_WRAPPERS: ReadonlySet<string> = new Set([
  "directly_assignable_expression",
  "expression_list",
  "left_assignment_list",
  "parenthesized_expression",
  "pattern_list",
]);
const DELETE_KEYWORDS: ReadonlySet<string> = new Set(["del", "delete", "unset"]);
const FALLBACK_OPERATORS: ReadonlySet<string> = new Set(["??", "||", "or", "?:"]);

/**
 * A cheap superset of {@link ENV_WORDS} over raw text: an env word on its own,
 * or as a camelCase hump — never the tail of another word (`prevent`, `Denver`).
 */
const ENV_WORD_IN_TEXT =
  /(?<![A-Za-z])env(?:s|iron|ironment|var)?(?![a-z])|Env(?:s|iron|ironment|var)?(?![a-z])|(?<![A-Z])ENV(?:S|IRON|IRONMENT|VAR)?(?![A-Z])|[Gg]etenv|GETENV/;
const KEY_IN_TEXT = /[A-Z][A-Z0-9_]{2}/;

/** Native trees hand out a fresh wrapper per access, so identity is the span and the type. */
function sameNode(a: AstNode, b: AstNode): boolean {
  return a.startIndex === b.startIndex && a.endIndex === b.endIndex && a.type === b.type;
}

function wordsOf(segment: string): string[] {
  return segment
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z])([A-Z][a-z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word !== "");
}

/**
 * The names of a callee or receiver, outermost first. A link that takes
 * arguments or an index yields a DERIVED value — `process.env.X.split("ABC")`
 * asks a string, not the environment — so only the segments from `origin` on
 * describe what the read is made on; the earlier ones stay as its context.
 */
interface AccessChain {
  readonly segments: string[];
  origin: number;
}

function appendToChain(node: AstNode, chain: AccessChain): void {
  if (CHAIN_NOISE.has(node.type)) return;
  if (ARGUMENT_LISTS.has(node.type)) {
    if (node.namedChildCount > 0) chain.origin = chain.segments.length;
    return;
  }
  if (CHAIN_LINKS.has(node.type)) {
    for (const link of node.namedChildren) appendToChain(link, chain);
    return;
  }
  const isIndex = INDEXES.has(node.type);
  if (isIndex || FIRST_CHILD_WRAPPERS.has(node.type)) {
    const inner = node.namedChildren.find((child) => !CHAIN_NOISE.has(child.type));
    if (inner !== undefined) appendToChain(inner, chain);
    if (isIndex) chain.origin = chain.segments.length;
    return;
  }
  // A PHP variable is `$` plus a name node: its own text is the segment.
  if (node.type === "variable_name" || (node.namedChildCount === 0 && !STRING_LITERALS.has(node.type))) {
    chain.segments.push(node.text);
    return;
  }
  chain.origin = chain.segments.length;
}

function chainOf(links: readonly AstNode[]): AccessChain {
  const chain: AccessChain = { segments: [], origin: 0 };
  for (const link of links) appendToChain(link, chain);
  return chain;
}

/** Whether segment `at` names an environment that is not a request's. */
function namesEnvironment(segments: readonly string[], at: number): boolean {
  const words = wordsOf(segments[at]);
  const wordAt = words.findIndex((word) => ENV_WORDS.has(word));
  if (wordAt === -1) return false;
  const before = wordAt > 0 ? words[wordAt - 1] : at > 0 ? wordsOf(segments[at - 1]).at(-1) : undefined;
  return before === undefined || !REQUEST_WORDS.has(before);
}

function callReadsEnvironment({ segments, origin }: AccessChain): boolean {
  const last = segments.length - 1;
  if (last < origin) return false;
  if (MUTATOR_WORDS.has(wordsOf(segments[last])[0])) return false;
  for (let at = origin; at <= last; at++) {
    if (!namesEnvironment(segments, at)) continue;
    if (at === last) return !ENV_TYPE_NAMES.has(segments[at]);
    // `env.DB.prepare("SELECT")`: the call is made on the variable's value.
    if (/^[A-Z][A-Z0-9_]*$/.test(segments[at + 1])) continue;
    if (/^[A-Z][a-z]/.test(segments[at]) && ENUM_LOOKUPS.has(segments[last])) continue;
    return true;
  }
  return false;
}

/** The object of an index or a property must itself be the environment. */
function objectIsEnvironment({ segments, origin }: AccessChain, form: "index" | "property"): boolean {
  const last = segments.length - 1;
  if (last < origin || !namesEnvironment(segments, last)) return false;
  // A capitalised object is a type: `Environment.PRODUCTION`, `EnvName["PRODUCTION"]`.
  // A property also declines an all-caps object, a constant the project declares.
  return form === "property" ? !/^[^A-Za-z]*[A-Z]/.test(segments[last]) : !/^[A-Z]+[a-z]/.test(segments[last]);
}

/** The env name a string literal spells, or `undefined`. */
function keyOfLiteral(node: AstNode): string | undefined {
  if (!STRING_LITERALS.has(node.type) || node.endIndex - node.startIndex > EXPRESSION_LIMIT) return undefined;
  const name = /^@?[A-Za-z]?(["'`])(\w+)\1$/.exec(node.text)?.[2];
  return name !== undefined && isEnvVariableName(name) ? name : undefined;
}

function unwrapArgument(node: AstNode): AstNode {
  const inner = node.namedChildren.at(-1);
  return ARGUMENT_WRAPPERS.has(node.type) && inner !== undefined ? unwrapArgument(inner) : node;
}

/** `x = …` and `delete x` do not read `x`; `x ||= …` does. */
function isWriteTarget(access: AstNode): boolean {
  let target = access;
  let { parent } = access;
  while (parent !== null && TARGET_WRAPPERS.has(parent.type)) {
    target = parent;
    ({ parent } = parent);
  }
  if (parent === null) return false;
  if (DELETE_KEYWORDS.has(parent.children[0]?.type)) return true;
  return (
    parent.type.includes("assignment") &&
    sameNode(parent.namedChildren[0], target) &&
    parent.children.some((child) => child.type === "=")
  );
}

/** The access, or the outermost fallback expression it is the left side of. */
function widenToFallback(access: AstNode): AstNode {
  let widest = access;
  for (let node = access; node.parent !== null; node = node.parent) {
    const { parent } = node;
    if (!sameNode(parent.namedChildren[0], node)) break;
    if (parent.children.some((child) => FALLBACK_OPERATORS.has(child.type))) widest = parent;
    else if (!FIRST_CHILD_WRAPPERS.has(parent.type)) break;
  }
  return widest;
}

/** Build the fact of one read; shared with a language pass that has its own read syntax. */
export function toEnvVariableReadFact(
  keyNode: AstNode,
  read: Pick<EnvVariableReadFact, "name" | "isAlias" | "expression">,
  chunks: WalkContext["chunks"],
): EnvVariableReadFact {
  const line = keyNode.startPosition.row + 1;
  const symbolId = innermostChunkSymbolId(line, chunks);
  return {
    name: read.name,
    isAlias: read.isAlias,
    line,
    ...(symbolId === undefined ? {} : { symbolId }),
    expression: read.expression.replace(/\s+/g, " ").trim().slice(0, EXPRESSION_LIMIT),
  };
}

/** A key found under an environment access, before it becomes a fact. */
interface KeyRead {
  readonly keyNode: AstNode;
  readonly name: string;
  readonly isAlias: boolean;
  readonly expression: string;
}

/** The access a container node makes: what it is made on, and the keys it asks for. */
interface AccessSite {
  readonly form: EnvVariableAccess["form"];
  readonly chain: AccessChain;
  readonly keyNodes: readonly AstNode[];
  readonly argumentCount: number;
  /** The whole access expression; a macro's tokens have none and give their text instead. */
  readonly access: AstNode | string;
}

function callSite(argumentList: AstNode): AccessSite | null {
  const { parent } = argumentList;
  if (parent === null) return null;
  const access = parent.type === "call_suffix" ? parent.parent : parent;
  if (access === null) return null;
  const callee = access.namedChildren.filter((child) => child.endIndex <= argumentList.startIndex);
  const args = argumentList.namedChildren.filter((child) => child.type !== "comment");
  // Swift spells `env["X"]` as a call whose argument list opens with a bracket.
  const form = argumentList.children[0]?.type === "[" ? "index" : "call";
  return { form, chain: chainOf(callee), keyNodes: args.map(unwrapArgument), argumentCount: args.length, access };
}

function indexSite(access: AstNode): AccessSite | null {
  const links = access.namedChildren.filter((child) => !CHAIN_NOISE.has(child.type));
  if (links.length !== 2) return null;
  return { form: "index", chain: chainOf([links[0]]), keyNodes: [links[1]], argumentCount: 0, access };
}

/** `[env objectForKey:@"X"]` — receiver, then the first selector part. */
function messageSite(access: AstNode): AccessSite {
  const args = access.namedChildren.filter((child) => STRING_LITERALS.has(child.type));
  return {
    form: "call",
    chain: chainOf(access.namedChildren.slice(0, 2)),
    keyNodes: args,
    argumentCount: args.length,
    access,
  };
}

/**
 * A macro's arguments are unparsed tokens: `env!("X")` names its callee in the
 * macro, `println!("{}", env::var("X"))` in the tokens before the inner group.
 */
function tokenTreeSite(tokens: AstNode, code: string): AccessSite | null {
  const { parent } = tokens;
  if (parent === null) return null;
  const args = tokens.namedChildren;
  const argumentCount = tokens.children.filter((child) => child.type === ",").length + 1;
  if (parent.type !== "token_tree") {
    const callee = parent.namedChildren.filter((child) => child.endIndex <= tokens.startIndex);
    return { form: "call", chain: chainOf(callee), keyNodes: args, argumentCount, access: parent };
  }
  const siblings = parent.children;
  let at = siblings.findIndex((sibling) => sameNode(sibling, tokens)) - 1;
  if (siblings[at]?.type === "!") at--;
  const chain: AccessChain = { segments: [], origin: 0 };
  let start = tokens.startIndex;
  while (at >= 0 && siblings[at].isNamed) {
    start = siblings[at].startIndex;
    if (siblings[at].type === "token_tree") {
      // An earlier call of the chain: it keeps the callee qualified, nothing more.
      chain.segments.unshift("");
      break;
    }
    chain.segments.unshift(siblings[at].text);
    if (siblings[at - 1]?.type !== "::" && siblings[at - 1]?.type !== ".") break;
    at -= 2;
  }
  return { form: "call", chain, keyNodes: args, argumentCount, access: code.slice(start, tokens.endIndex) };
}

function siteOf(node: AstNode, code: string): AccessSite | null {
  if (ARGUMENT_LISTS.has(node.type)) return callSite(node);
  if (INDEXES.has(node.type)) return indexSite(node);
  if (node.type === "message_expression") return messageSite(node);
  if (node.type === "token_tree") return tokenTreeSite(node, code);
  return null;
}

function literalKeyReads(node: AstNode, code: string, veto: EnvVariableAccessVeto | undefined): KeyRead[] {
  const site = siteOf(node, code);
  if (site === null) return [];
  const { form, chain, argumentCount, access } = site;
  const keys = site.keyNodes.flatMap((keyNode) => {
    const name = keyOfLiteral(keyNode);
    return name === undefined ? [] : [{ keyNode, name }];
  });
  if (keys.length === 0) return [];
  if (form === "index" ? !objectIsEnvironment(chain, form) : !callReadsEnvironment(chain)) return [];
  if (veto?.({ name: keys[0].name, form, segments: chain.segments, argumentCount })) return [];
  if (typeof access !== "string" && isWriteTarget(access)) return [];
  const expression = typeof access === "string" ? access : widenToFallback(access).text;
  return keys.map((key, position) => ({ ...key, isAlias: position > 0, expression }));
}

function propertyKeyReads(node: AstNode, veto: EnvVariableAccessVeto | undefined): KeyRead[] {
  const links = node.namedChildren.filter((child) => !CHAIN_NOISE.has(child.type));
  if (links.length !== 2) return [];
  // Swift wraps the member in a `navigation_suffix`.
  const keyNode = links[1].namedChildren.at(-1) ?? links[1];
  const name = keyNode.text;
  if (!isEnvVariableName(name)) return [];
  const chain = chainOf([links[0]]);
  if (!objectIsEnvironment(chain, "property")) return [];
  if (veto?.({ name, form: "property", segments: chain.segments, argumentCount: 0 })) return [];
  if (isWriteTarget(node)) return [];
  return [{ keyNode, name, isAlias: false, expression: widenToFallback(node).text }];
}

/** `const { X, Y: y, Z = 1 } = process.env` — each key with its own default only. */
function destructuredKeyReads(pattern: AstNode): KeyRead[] {
  const value = pattern.parent?.childForFieldName("value") ?? pattern.parent?.childForFieldName("right");
  if (value === null || value === undefined || value.startIndex < pattern.endIndex) return [];
  // `= process.env ?? {}` destructures the left side.
  const source = value.type === "binary_expression" ? value.namedChildren[0] : value;
  if (!objectIsEnvironment(chainOf([source]), "property")) return [];
  return pattern.namedChildren.flatMap((element) => {
    const keyNode = element.namedChildren[0] ?? element;
    const name = keyOfLiteral(keyNode) ?? keyNode.text;
    if (!isEnvVariableName(name)) return [];
    return [{ keyNode, name, isAlias: false, expression: `{ ${element.text} } = ${value.text}` }];
  });
}

/**
 * Every env variable read under `root`, in source order. Text that names no
 * environment or no key answers without a single node visited, so a file that
 * reads none costs two regex scans.
 */
export function collectEnvVariableReads(
  root: () => AstNode,
  ctx: Pick<WalkContext, "code" | "chunks">,
  veto?: EnvVariableAccessVeto,
): EnvVariableReadFact[] {
  if (!ENV_WORD_IN_TEXT.test(ctx.code) || !KEY_IN_TEXT.test(ctx.code)) return [];
  const reads: KeyRead[] = [];
  const stack: AstNode[] = [root()];
  for (let node = stack.pop(); node !== undefined; node = stack.pop()) {
    if (PROPERTIES.has(node.type)) reads.push(...propertyKeyReads(node, veto));
    else if (node.type === "object_pattern") reads.push(...destructuredKeyReads(node));
    else reads.push(...literalKeyReads(node, ctx.code, veto));
    for (const child of node.namedChildren) stack.push(child);
  }
  return reads
    .sort((a, b) => a.keyNode.startIndex - b.keyNode.startIndex)
    .map((read) => toEnvVariableReadFact(read.keyNode, read, ctx.chunks));
}
