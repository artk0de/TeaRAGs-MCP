/**
 * Quick/Nimble scope chunker — turns one `describe` / `context` tree into one
 * chunk per scenario, so `find_symbol` can address a single Quick scope and
 * search can rank one context over another. Without it a spec file is ONE
 * chunk: the whole `spec()` method.
 *
 * Emission rules, `symbolId` format and the own-lines-only line-range rule are
 * owned by `.claude/rules/test-spec-chunking.md`; this file is Swift's
 * adaptation of it and deliberately produces the same chunk shape as
 * `ruby/chunking/rspec-scope-chunker.ts` and
 * `typescript/chunking/test-scope-chunker.ts`.
 *
 * ── Language-list pointer (MANDATORY) ────────────────────────────────
 * This hook emits `chunkType: "test"` / `"test_setup"` for Swift Quick.
 * The list of languages that support DSL test chunks is published in
 * three skill files that consumers read; when you ADD a new language
 * (or REMOVE one) you MUST update ALL of them in the same commit:
 *
 *   - plugins/dinopowers/skills/test-driven-development/SKILL.md
 *     (Iron Rule fallback paragraph — supported-languages list)
 *   - plugins/tea-rags/skills/tests-as-context/SKILL.md
 *     (Step 0 SKIP block — currently-supported parenthesis)
 *   - plugins/tea-rags/skills/filter-building/SKILL.md
 *     (chunkType section — supported-languages table)
 *
 * ── What the hook claims, and why it is the TYPE ─────────────────────
 *
 * The scope tree is rooted at `spec()`, but the container this hook CLAIMS is
 * the `QuickSpec` subclass that declares it. That is not a preference — it is
 * the only context the engine offers in time. `processChildren` tests a child
 * for oversize BEFORE it tests whether the child is a container, so a `spec()`
 * longer than `maxChunkSize` (2500 by default; a 60-line spec clears it) is
 * character-split and never yields a hook context at all. Claiming at the type
 * keeps the behaviour size-independent: `chunkWithChildExtraction` builds the
 * type's context unconditionally, before any child is routed.
 *
 * The consequence is `ctx.skipChildren`, which suppresses EVERY member of the
 * suite, not just the one holding the DSL — the engine has no per-child drop
 * lever. So the claim also has to account for the rest of the type body, which
 * `suiteResidueChunk` does: one `test_setup` chunk carrying the header rows,
 * every member that is not a `spec()`, and every row of a `spec()` no scope
 * chunk carries (bd tea-rags-mcp-4k9m0) — left un-symbolId'd so the engine names
 * it after the class exactly as it names the type-level chunk of an unclaimed
 * container. Nothing in the file stops being searchable; what a Quick suite
 * gives up is per-member addressability for its static helpers, which Quick 7's
 * `class func spec()` shape makes rare.
 *
 * ── How this composes with the engine's container remainder ──────────
 *
 * A container nobody claims gets its type-level chunk from the ENGINE: the
 * remainder of rows no member carries (bd tea-rags-mcp-deoki). A claim sets
 * `skipChildren`, and the engine then adds nothing to the container — so when
 * this hook claims, the residue chunk stands in for that remainder. The hook
 * abstains on everything that is not a Quick suite with a `spec()` method; an
 * XCTest class, a protocol, a production type — none of them reach a single
 * line of scope-tree work.
 *
 * ── The Swift wrinkle: trailing closures ─────────────────────────────
 *
 * `describe("X") { … }` parses as `call_expression > call_suffix >
 * (value_arguments, lambda_literal)` — the closure is a SIBLING of the argument
 * list inside `call_suffix`, not an argument of the call, so TypeScript's "scan
 * the `arguments` field for an arrow_function" does not port. The body hangs off
 * the closure as a `statements` node which, like Ruby's `body_statement` and
 * unlike TS's `statement_block`, excludes the braces — except that it ends at
 * the INDENT column of the closing brace's row rather than before it, which is
 * why `otherLines` collection stops at `lastCoveredRow` and not at the node's
 * own end row.
 */

import type { AstNode } from "../../../../contracts/types/ast.js";
import type { BodyChunkResult, ChunkingHook, ChunkType, HookContext } from "../../../../contracts/types/chunker.js";
import {
  getSwiftCallName,
  isQuickSpecFile,
  QUICK_CONTAINER_METHODS,
  QUICK_EXAMPLE_METHODS,
  QUICK_SETUP_METHODS,
} from "./quick-dsl.js";
import { isQuickSuite, quickSpecMethods } from "./suite-recognition.js";

// ── Types ────────────────────────────────────────────────────────────

/** One setup / non-DSL statement, addressed by its 1-based FIRST source line. */
export interface QuickSetupLine {
  text: string;
  sourceLine: number;
}

/** One example call, with the 1-based line range it spans. */
export interface QuickItBlock {
  text: string;
  startLine: number;
  endLine: number;
}

/**
 * One node of the scope tree. Same field set as Ruby's `RSpecScope` and
 * TypeScript's `TestScope` — the canonical shape — with the Swift-specific
 * detail that the ROOT scope's `node` is a `function_declaration` (`spec()`)
 * while every descendant's is a `call_expression`.
 */
export interface QuickTestScope {
  name: string;
  node: AstNode;
  isLeaf: boolean;
  setupLines: QuickSetupLine[];
  ownItBlocks: QuickItBlock[];
  children: QuickTestScope[];
  otherLines: QuickSetupLine[];
}

/**
 * A scope chunk shorter than this carries no searchable context of its own —
 * the engine's floor. Its rows are not dropped: the suite residue carries them.
 */
const MIN_CHUNK_CONTENT_LENGTH = 50;

// ── AST helpers ──────────────────────────────────────────────────────

/** The `statements` list of a `function_body` or a `lambda_literal`, or null. */
function statementsOf(bodyNode: AstNode | null): AstNode | null {
  return bodyNode?.namedChildren.find((c) => c.type === "statements") ?? null;
}

/** The body statements of a `func` declaration. */
function methodStatements(methodNode: AstNode): AstNode | null {
  return statementsOf(methodNode.namedChildren.find((c) => c.type === "function_body") ?? null);
}

/**
 * The body statements of a DSL call's trailing closure. The closure is a child
 * of `call_suffix`, NOT an argument — `describe("X") { … }` has a
 * `value_arguments` sibling holding only the description string.
 */
function trailingClosureStatements(callNode: AstNode): AstNode | null {
  const suffix = callNode.namedChildren.find((c) => c.type === "call_suffix");
  return statementsOf(suffix?.namedChildren.find((c) => c.type === "lambda_literal") ?? null);
}

/** The first argument node of a call (`describe("X")` → the `"X"` argument). */
function firstArgument(callNode: AstNode): AstNode | null {
  const suffix = callNode.namedChildren.find((c) => c.type === "call_suffix");
  const args = suffix?.namedChildren.find((c) => c.type === "value_arguments");
  return args?.namedChildren[0] ?? null;
}

/** `describe "Invoice"` — the call name plus its first argument, verbatim. */
function scopeNameOf(callNode: AstNode, code: string): string {
  const callName = getSwiftCallName(callNode, code) ?? "unknown";
  const arg = firstArgument(callNode);
  return arg ? `${callName} ${code.substring(arg.startIndex, arg.endIndex)}` : callName;
}

/**
 * The symbol a scope tree hangs off: the first argument of its root `describe`,
 * stripped of quotes. `describe(Invoice.self)` and other non-literal arguments
 * are used verbatim; a describe with no argument falls back to the scope name.
 */
function topLevelNameOf(scope: QuickTestScope, code: string): string {
  const arg = firstArgument(scope.node);
  if (!arg) return scope.name;
  return code.substring(arg.startIndex, arg.endIndex).replace(/^["']|["']$/g, "");
}

/**
 * The last row carrying any of `node`'s text.
 *
 * A `statements` node ends just short of its closing brace — at the INDENT
 * column of that row, not at column 0 — so its end row is the brace's row and
 * reading `endPosition.row` verbatim would pull a stray `}` into `otherLines`.
 * Checking whether anything but whitespace precedes the end column answers it
 * for both that shape and a node that ends at a line break.
 */
function lastCoveredRow(node: AstNode, codeLines: string[]): number {
  const { row, column } = node.endPosition;
  const tail = codeLines[row]?.slice(0, column) ?? "";
  return tail.trim().length === 0 ? row - 1 : row;
}

/** The body a scope's node opens: `spec()`'s function body, or a DSL call's trailing closure. */
function scopeBodyOf(scopeNode: AstNode): AstNode | null {
  const functionBody = scopeNode.namedChildren.find((c) => c.type === "function_body");
  if (functionBody) return functionBody;
  const suffix = scopeNode.namedChildren.find((c) => c.type === "call_suffix");
  return suffix?.namedChildren.find((c) => c.type === "lambda_literal") ?? null;
}

/** Mark every row a node covers as claimed. */
function claimRows(node: AstNode, claimed: Set<number>): void {
  for (let { row } = node.startPosition; row <= node.endPosition.row; row++) claimed.add(row);
}

// ── Core: buildQuickScopeTree ────────────────────────────────────────

function emptyScope(name: string, node: AstNode): QuickTestScope {
  return { name, node, isLeaf: true, setupLines: [], ownItBlocks: [], children: [], otherLines: [] };
}

/**
 * Fill `scope` from the statements of its body: nested containers recurse,
 * examples and setup are collected verbatim, and every remaining non-blank row
 * inside the body becomes an `otherLine`.
 */
function populateScope(scope: QuickTestScope, statements: AstNode | null, code: string): void {
  if (!statements) return;
  const codeLines = code.split("\n");
  const claimed = new Set<number>();

  for (const child of statements.namedChildren) {
    if (child.type !== "call_expression") continue;
    const callName = getSwiftCallName(child, code);
    if (!callName) continue;

    const text = codeLines.slice(child.startPosition.row, child.endPosition.row + 1).join("\n");

    if (QUICK_CONTAINER_METHODS.has(callName)) {
      scope.children.push(buildContainerScope(child, code));
      scope.isLeaf = false;
      claimRows(child, claimed);
    } else if (QUICK_EXAMPLE_METHODS.has(callName)) {
      scope.ownItBlocks.push({
        text,
        startLine: child.startPosition.row + 1,
        endLine: child.endPosition.row + 1,
      });
      claimRows(child, claimed);
    } else if (QUICK_SETUP_METHODS.has(callName)) {
      scope.setupLines.push({ text, sourceLine: child.startPosition.row + 1 });
      claimRows(child, claimed);
    }
  }

  const bodyEndRow = lastCoveredRow(statements, codeLines);
  for (let { row } = statements.startPosition; row <= bodyEndRow; row++) {
    if (claimed.has(row)) continue;
    const lineText = codeLines[row];
    if (lineText !== undefined && lineText.trim().length > 0) {
      scope.otherLines.push({ text: lineText, sourceLine: row + 1 });
    }
  }
}

function buildContainerScope(callNode: AstNode, code: string): QuickTestScope {
  const scope = emptyScope(scopeNameOf(callNode, code), callNode);
  populateScope(scope, trailingClosureStatements(callNode), code);
  return scope;
}

/**
 * The scope tree of one Quick `spec()` method. The root carries the method's
 * own name, so an example declared straight in `spec()` composes
 * `InvoiceSpec.spec` — the same id the engine would compose for the method.
 */
export function buildQuickScopeTree(methodNode: AstNode, code: string): QuickTestScope {
  const name = methodNode.childForFieldName("name")?.text ?? "spec";
  const scope = emptyScope(name, methodNode);
  populateScope(scope, methodStatements(methodNode), code);
  return scope;
}

// ── Core: produceQuickScopeChunks ────────────────────────────────────

/** What one `spec()` method produced: its chunks, and the 0-based rows their content carries. */
interface QuickScopeEmission {
  chunks: BodyChunkResult[];
  carriedRows: Set<number>;
}

function carrySetup(scope: QuickTestScope, carriedRows: Set<number>): void {
  for (const { text, sourceLine } of scope.setupLines) {
    const rowCount = text.split("\n").length;
    for (let row = sourceLine - 1; row < sourceLine - 1 + rowCount; row++) carriedRows.add(row);
  }
}

function carryExamples(examples: QuickItBlock[], carriedRows: Set<number>): void {
  for (const { startLine, endLine } of examples) {
    for (let row = startLine - 1; row < endLine; row++) carriedRows.add(row);
  }
}

/** Every row a scope's own setup, examples and loose statements cover — no child scope's. */
function carryOwnRows(scope: QuickTestScope, carriedRows: Set<number>): void {
  carrySetup(scope, carriedRows);
  carryExamples(scope.ownItBlocks, carriedRows);
  for (const { sourceLine } of scope.otherLines) carriedRows.add(sourceLine - 1);
}

/** The 1-based range a scope's OWN lines cover — never an ancestor's. */
function ownLineRange(scope: QuickTestScope): { startLine: number; endLine: number } {
  const lines = [
    ...scope.setupLines.map((s) => s.sourceLine),
    ...scope.otherLines.map((o) => o.sourceLine),
    ...scope.ownItBlocks.flatMap((b) => [b.startLine, b.endLine]),
  ];
  if (lines.length === 0) {
    return { startLine: scope.node.startPosition.row + 1, endLine: scope.node.endPosition.row + 1 };
  }
  return { startLine: Math.min(...lines), endLine: Math.max(...lines) };
}

function scopeChunk(
  scope: QuickTestScope,
  topLevelName: string,
  chunkType: ChunkType,
  contentParts: string[],
): BodyChunkResult | null {
  const content = contentParts.join("\n").trim();
  if (content.length < MIN_CHUNK_CONTENT_LENGTH) return null;
  return {
    content,
    ...ownLineRange(scope),
    chunkType,
    symbolId: `${topLevelName}.${scope.name}`,
    name: scope.name,
    parentSymbolId: topLevelName,
  };
}

/**
 * One chunk per example, each carrying the shared setup — the oversized-leaf
 * split. Every part keeps the leaf's `symbolId`; only the line range narrows. An
 * example still under the floor with the setup joins the one after it, the last
 * ones the part before them, so none is left out. No part at all when the whole
 * leaf stays under the floor.
 */
function splitOversizedLeaf(scope: QuickTestScope, topLevelName: string, sharedParts: string[]): BodyChunkResult[] {
  const sharedSetup = sharedParts.join("\n").trim();
  const contentOf = (examples: QuickItBlock[]): string =>
    [...(sharedSetup ? [sharedSetup] : []), ...examples.map((e) => e.text)].join("\n").trim();

  const parts: QuickItBlock[][] = [];
  let pendingExamples: QuickItBlock[] = [];
  for (const example of scope.ownItBlocks) {
    pendingExamples.push(example);
    if (contentOf(pendingExamples).length < MIN_CHUNK_CONTENT_LENGTH) continue;
    parts.push(pendingExamples);
    pendingExamples = [];
  }
  parts.at(-1)?.push(...pendingExamples);

  return parts.map((examples) => ({
    content: contentOf(examples),
    startLine: examples[0].startLine,
    endLine: examples[examples.length - 1].endLine,
    chunkType: "test",
    symbolId: `${topLevelName}.${scope.name}`,
    name: scope.name,
    parentSymbolId: topLevelName,
  }));
}

function setupTexts(scopes: QuickTestScope[]): string[] {
  return scopes.flatMap((scope) => scope.setupLines.map((s) => s.text));
}

/**
 * Walk one scope tree, emitting per the canonical table: a leaf with examples
 * is a `test` chunk carrying ancestor setup, a leaf without them is
 * `test_setup`, an intermediate scope with its own examples gets one extra
 * `test_setup` chunk, and an empty scope emits nothing.
 */
function walkScope(
  scope: QuickTestScope,
  ancestors: QuickTestScope[],
  topLevelName: string,
  config: { maxChunkSize: number },
  emission: QuickScopeEmission,
): void {
  const { chunks, carriedRows } = emission;
  const ownSetup = scope.setupLines.map((s) => s.text);
  const otherParts = scope.otherLines.map((o) => o.text);
  const itParts = scope.ownItBlocks.map((b) => b.text);

  if (!scope.isLeaf) {
    for (const child of scope.children) {
      walkScope(child, [...ancestors, scope], topLevelName, config, emission);
    }
    if (itParts.length > 0) {
      const chunk = scopeChunk(scope, topLevelName, "test_setup", [...ownSetup, ...otherParts, ...itParts]);
      if (chunk) {
        chunks.push(chunk);
        carryOwnRows(scope, carriedRows);
      }
    }
    return;
  }

  if (itParts.length === 0) {
    if (ownSetup.length === 0 && otherParts.length === 0) return;
    const chunk = scopeChunk(scope, topLevelName, "test_setup", [...ownSetup, ...otherParts]);
    if (chunk) {
      chunks.push(chunk);
      carryOwnRows(scope, carriedRows);
    }
    return;
  }

  // A leaf's examples read as self-contained only with the setup every ancestor
  // scope contributes, so that setup is spliced into the CONTENT — while
  // `ownLineRange` keeps the range on this scope's own lines.
  const setupParts = [...setupTexts(ancestors), ...ownSetup];
  const content = [...setupParts, ...otherParts, ...itParts].join("\n").trim();
  if (content.length < MIN_CHUNK_CONTENT_LENGTH) return;

  const leafChunks =
    content.length > config.maxChunkSize && scope.ownItBlocks.length > 1
      ? splitOversizedLeaf(scope, topLevelName, [...setupParts, ...otherParts])
      : [scopeChunk(scope, topLevelName, "test", [...setupParts, ...otherParts, ...itParts])];
  for (const chunk of leafChunks) {
    if (!chunk) continue;
    chunks.push(chunk);
    for (const ancestor of ancestors) carrySetup(ancestor, carriedRows);
    carryOwnRows(scope, carriedRows);
  }
}

/**
 * Every chunk one `spec()` method produces.
 *
 * Each top-level `describe` roots its own `symbolId` namespace, taken from its
 * description (`describe("Invoice")` → `Invoice.context "when overdue"`), which
 * is what keeps Swift's ids interchangeable with Ruby's and TypeScript's. Only
 * examples declared directly in `spec()` — outside any describe — fall back to
 * the suite type's own name, composing `InvoiceSpec.spec`.
 */
export function produceQuickScopeChunks(
  rootScope: QuickTestScope,
  suiteName: string,
  code: string,
  config: { maxChunkSize: number },
): BodyChunkResult[] {
  return emitQuickScopeChunks(rootScope, suiteName, code, config).chunks;
}

function emitQuickScopeChunks(
  rootScope: QuickTestScope,
  suiteName: string,
  code: string,
  config: { maxChunkSize: number },
): QuickScopeEmission {
  const emission: QuickScopeEmission = { chunks: [], carriedRows: new Set() };

  for (const child of rootScope.children) {
    walkScope(child, [rootScope], topLevelNameOf(child, code), config, emission);
  }

  if (rootScope.ownItBlocks.length > 0) {
    const chunk = scopeChunk(rootScope, suiteName, rootScope.isLeaf ? "test" : "test_setup", [
      ...rootScope.setupLines.map((s) => s.text),
      ...rootScope.otherLines.map((o) => o.text),
      ...rootScope.ownItBlocks.map((b) => b.text),
    ]);
    if (chunk) {
      emission.chunks.push(chunk);
      carryOwnRows(rootScope, emission.carriedRows);
    }
  }

  return emission;
}

// ── The type body the claim would otherwise swallow ──────────────────

/**
 * The rows of one scope tree no scope chunk carries (bd tea-rags-mcp-4k9m0): the
 * declarations of a scope whose examples all sit in child scopes, a scope whose
 * content fell under the floor, a comment outside the body's statements.
 *
 * A scope's scaffolding — the rows up to its opening brace, and its closing one —
 * is not lost text while the scope's content is in a chunk: the name rides that
 * chunk's `symbolId`. A leaf with no content in any chunk has no such chunk, so
 * its scaffolding stays with the rows it names.
 */
function uncarriedRows(scope: QuickTestScope, carriedRows: Set<number>, codeLines: string[]): number[] {
  const ownContentRows = new Set<number>();
  carryOwnRows(scope, ownContentRows);
  const childRows = new Set<number>();
  for (const child of scope.children) claimRows(child.node, childRows);

  const body = scopeBodyOf(scope.node);
  const firstRow = scope.node.startPosition.row;
  const lastRow = scope.node.endPosition.row;
  const isScaffolding = (row: number): boolean =>
    body !== null && !ownContentRows.has(row) && (row <= body.startPosition.row || row === lastRow);

  const contentRows: number[] = [];
  const scaffoldingRows: number[] = [];
  for (let row = firstRow; row <= lastRow; row++) {
    if (carriedRows.has(row) || childRows.has(row) || !codeLines[row]?.trim()) continue;
    (isScaffolding(row) ? scaffoldingRows : contentRows).push(row);
  }

  const isUnnamedLeaf = scope.isLeaf && contentRows.length > 0 && ![...ownContentRows].some((r) => carriedRows.has(r));
  return [
    ...contentRows,
    ...(isUnnamedLeaf ? scaffoldingRows : []),
    ...scope.children.flatMap((child) => uncarriedRows(child, carriedRows, codeLines)),
  ];
}

/**
 * Everything in the suite's body no scope chunk carries, as one `test_setup`
 * chunk — stored fixtures, static helpers, nested types, and the
 * `uncarriedSpecRows` of its `spec()` methods.
 *
 * Not the engine's container remainder: that one excludes every extracted
 * member, which is correct when the members are emitted separately and wrong
 * here, where `skipChildren` means they are not. For the same reason it has no
 * size floor: a short residue has no other chunk to land in. No `symbolId` is
 * set, so the engine names this chunk after the class exactly as it names the
 * remainder.
 */
function suiteResidueChunk(
  ctx: HookContext,
  specMethods: AstNode[],
  uncarriedSpecRows: number[],
): BodyChunkResult | null {
  const body = ctx.containerNode.childForFieldName("body");
  if (!body) return null;

  const claimed = new Set<number>();
  for (const method of specMethods) claimRows(method, claimed);
  for (const row of uncarriedSpecRows) claimed.delete(row);

  const rows: number[] = [];
  for (let row = body.startPosition.row + 1; row <= lastCoveredRow(body, ctx.codeLines) - 1; row++) {
    if (claimed.has(row)) continue;
    if (ctx.codeLines[row]?.trim().length) rows.push(row);
  }
  if (rows.length === 0) return null;

  return {
    content: rows
      .map((row) => ctx.codeLines[row])
      .join("\n")
      .trimEnd(),
    startLine: rows[0] + 1,
    endLine: rows[rows.length - 1] + 1,
    chunkType: "test_setup",
    lineRanges: toLineRanges(rows),
  };
}

/**
 * Collapse sorted 0-based rows into contiguous 1-based ranges — the residue
 * chunk is non-contiguous because the claimed `spec()` rows sit in the middle
 * of the body.
 */
export function toLineRanges(rows: number[]): { start: number; end: number }[] {
  const sorted = [...rows].sort((a, b) => a - b);
  const ranges: { start: number; end: number }[] = [];
  for (const row of sorted) {
    const line = row + 1;
    const last = ranges[ranges.length - 1];
    if (last && line === last.end + 1) {
      last.end = line;
    } else {
      ranges.push({ start: line, end: line });
    }
  }
  return ranges;
}

// ── Hook export ──────────────────────────────────────────────────────

/**
 * Scope chunker (chain position 4) — after every filter and metadata hook, per
 * `.claude/rules/test-spec-chunking.md`.
 * Claims the suite by writing `ctx.bodyChunks`, and sets `skipChildren` so the
 * engine does not also emit the `spec()` method it just flattened.
 */
export const swiftQuickScopeChunkerHook: ChunkingHook = {
  name: "swiftQuickScopeChunker",

  process(ctx: HookContext): void {
    if (!isQuickSpecFile(ctx.filePath)) return;
    if (!isQuickSuite(ctx.containerNode)) return;

    const specMethods = quickSpecMethods(ctx.containerNode);
    if (specMethods.length === 0) return;

    const suiteName = ctx.containerNode.childForFieldName("name")?.text ?? "";
    const scopeChunks: BodyChunkResult[] = [];
    const uncarriedSpecRows: number[] = [];
    for (const method of specMethods) {
      const rootScope = buildQuickScopeTree(method, ctx.code);
      const { chunks, carriedRows } = emitQuickScopeChunks(rootScope, suiteName, ctx.code, ctx.config);
      scopeChunks.push(...chunks);
      uncarriedSpecRows.push(...uncarriedRows(rootScope, carriedRows, ctx.codeLines));
    }
    // Unclaimed: the engine then chunks `spec()` as a plain method, whole.
    if (scopeChunks.length === 0) return;

    const residue = suiteResidueChunk(ctx, specMethods, uncarriedSpecRows);
    ctx.bodyChunks = residue ? [residue, ...scopeChunks] : scopeChunks;
    ctx.skipChildren = true;
  },
};
