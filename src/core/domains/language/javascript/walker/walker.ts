/**
 * JavaScript extraction walker. Relocated from
 * `domains/ingest/pipeline/chunker/extraction/javascript-walker.ts` into the
 * native JavaScript language provider per the `domains/language` consolidation
 * (spec §3; bd tea-rags-mcp-cen6, following the ruby + typescript verticals).
 * Behaviour-preserving: the node-shape detection and `FileExtraction` emission
 * are identical to the former chunker-local walker.
 *
 * tree-sitter-javascript shares its core node types with
 * tree-sitter-typescript for the constructs codegraph cares about
 * (import_statement, call_expression, function_declaration,
 * method_definition, class_declaration), but it carries JS-specific shapes the
 * TS walker does not: CommonJS `require`, dynamic `import()`,
 * `Object.defineProperty` accessor symbols, and class_heritage without an
 * `extends_clause` wrapper. Those live here so future JS quirks have a dedicated
 * home.
 *
 * CommonJS support: `require('./foo')` parses as a `call_expression`
 * with function = identifier "require" and a string argument. We
 * extend the import collection here to capture those alongside ES
 * module `import` statements. ES module `import()` (dynamic import)
 * appears as `call_expression` with function = `import` keyword —
 * also handled below.
 */

import { createIdentifierRecord } from "../../../../contracts/identifier-record.js";
import type { AstNode, MaterializedTree } from "../../../../contracts/types/ast.js";
import type {
  CallRef,
  ChunkExtraction,
  DispatchRef,
  FileExtraction,
  ImportRef,
} from "../../../../contracts/types/codegraph.js";
import { assignCallsToInnermostChunks } from "../../kernel/index.js";
import {
  esmImportExportNames,
  esmReexportImportRef,
  exportNamesField,
  moduleCallExportNames,
} from "../../shared/ecmascript-export-names.js";
import {
  collectObjectLiteralDeclarators,
  objectLiteralDeclaratorKind,
} from "../../typescript/walker/structural-contracts.js";
import {
  bindJsDispatchLocals,
  collectJsCallbackParams,
  collectJsDispatchTables,
  collectJsModuleBindingNames,
  isJsFunctionLike,
  jsExprToDispatchRef,
  type JsDispatchScope,
} from "./dispatch-tables.js";

export interface JsExtractInput {
  tree: MaterializedTree;
  code: string;
  relPath: string;
  language: string;
  chunks: { symbolId: string; startLine: number; endLine: number; scope: string[] }[];
}

export function extractFromJavascriptFile(input: JsExtractInput): FileExtraction {
  const imports = collectJsImports(input.tree.rootNode);
  // bd tea-rags-mcp-hkj8 — lookup-table dispatch (port of n0zj). Module-level
  // const tables are collected first so the call walk knows which subscript
  // receivers are real dispatch tables. The gate unions in-file tables with the
  // names the file binds to other modules (ES imports + CommonJS requires): an
  // imported table is tagged here and the resolver picks its defining file,
  // while `arr[i].push()` on a plain local is never tagged.
  const dispatchTables = collectJsDispatchTables(input.tree.rootNode);
  const dispatchTableNames = collectJsModuleBindingNames(input.tree.rootNode);
  for (const name of Object.keys(dispatchTables)) dispatchTableNames.add(name);
  const calls = collectJsCalls(input.tree.rootNode, dispatchTableNames);
  // Callback params keyed by the symbolId of the chunk that owns each function
  // body — feeds the resolver's bounded inter-procedural join.
  const callbackParams = collectJsCallbackParams(input.tree.rootNode, input.chunks);
  const classExtends = collectJsClassExtends(input.tree.rootNode);
  const fileScope = collectJsDefinePropertySymbols(input.tree.rootNode);
  // Innermost-chunk attribution: assign each call to ONE chunk only — the
  // smallest containing range, ties broken by deeper scope length. Without
  // this guard, a call inside `class C { m() { foo() } }` lands on BOTH the
  // class chunk and the method chunk and inflates caller-edge counts by the
  // nesting depth (bd tea-rags-mcp-otjs — mirrors ruby tea-rags-mcp-8fnu).
  const callOwnership = assignCallsToInnermostChunks(calls, input.chunks);
  // bd tea-rags-mcp-39xca.19 — the TypeScript walker's object-literal declarator
  // fact, through the same gate `jsNameOf` delegates to.
  const objectLiteralDeclarators = collectObjectLiteralDeclarators(input.tree.rootNode);
  const byChunk: ChunkExtraction[] = input.chunks.map((c, chunkIndex) => {
    const chunk: ChunkExtraction = {
      symbolId: c.symbolId,
      scope: c.scope,
      startLine: c.startLine,
      endLine: c.endLine,
      calls: callOwnership.get(chunkIndex) ?? [],
    };
    const symbolKind = objectLiteralDeclaratorKind(objectLiteralDeclarators, c);
    if (symbolKind !== undefined) chunk.symbolKind = symbolKind;
    return chunk;
  });
  const out: FileExtraction = {
    relPath: input.relPath,
    language: input.language,
    imports,
    chunks: byChunk,
    fileScope,
  };
  if (classExtends.size > 0) {
    // Convert Map → Record so the field round-trips through the NDJSON
    // spill in the codegraph provider. Mirrors typescript-walker's
    // discipline (bd tea-rags-mcp-d29r).
    const classExtendsRecord: Record<string, string> = createIdentifierRecord();
    for (const [cls, parent] of classExtends) classExtendsRecord[cls] = parent;
    out.classExtends = classExtendsRecord;
  }
  if (Object.keys(dispatchTables).length > 0) out.dispatchTables = dispatchTables;
  if (Object.keys(callbackParams).length > 0) out.callbackParams = callbackParams;
  return out;
}

function collectJsImports(root: AstNode): ImportRef[] {
  const out: ImportRef[] = [];
  walk(root, (node) => {
    if (node.type === "import_statement") {
      const src = node.children.find((c) => c.type === "string");
      if (!src) return;
      const text = src.text.replace(/^["']|["']$/g, "");
      out.push({
        importText: text,
        startLine: node.startPosition.row + 1,
        ...exportNamesField("importedExportNames", esmImportExportNames(node)),
      });
      return;
    }
    // `export … from './foo'` loads its source like an import (bd tea-rags-mcp-js2s9).
    // `export {} from` forwards no name; the empty list still marks a re-export.
    if (node.type === "export_statement") {
      const reexport = esmReexportImportRef(node);
      if (reexport) out.push({ reexportedExportNames: [], ...reexport });
      return;
    }
    // CommonJS `require('./foo')` + dynamic `import('./foo')`. Both are
    // call_expression nodes with a string argument. The function child
    // distinguishes them — `require` (identifier) or `import` (keyword).
    if (node.type === "call_expression") {
      const fn = node.childForFieldName("function");
      if (!fn) return;
      const fnName = fn.type === "identifier" || fn.type === "import" ? fn.text : null;
      if (fnName !== "require" && fnName !== "import") return;
      const args = node.childForFieldName("arguments");
      if (!args) return;
      const stringArg = args.namedChildren.find((c) => c.type === "string");
      if (!stringArg) return;
      const text = stringArg.text.replace(/^["']|["']$/g, "");
      out.push({
        importText: text,
        startLine: node.startPosition.row + 1,
        ...exportNamesField("importedExportNames", moduleCallExportNames(node)),
      });
    }
  });
  return out;
}

/**
 * Scope-aware call collection. A pre-order recursive walk — the same visiting
 * order the flat walk had — that keeps a stack of dispatch-bound `const`
 * locals per function body, so dispatch composes through
 * `subscript → member → binding → call` (bd tea-rags-mcp-hkj8). Calls with no
 * dispatch shape are emitted exactly as before.
 */
function collectJsCalls(root: AstNode, tableNames: ReadonlySet<string>): CallRef[] {
  const out: CallRef[] = [];
  walkJsCalls(root, [new Map()], tableNames, out);
  return out;
}

function walkJsCalls(
  node: AstNode,
  scopes: readonly JsDispatchScope[],
  tableNames: ReadonlySet<string>,
  out: CallRef[],
): void {
  // Function-like nodes open a fresh binding scope; blocks and statements share
  // the enclosing function's — function-scoped tracking is the real dispatcher
  // shape. A declaration registers BEFORE its later siblings are visited.
  const localScopes = isJsFunctionLike(node) ? [...scopes, new Map()] : scopes;
  bindJsDispatchLocals(node, localScopes, tableNames);
  emitJsCall(node, localScopes, tableNames, out);
  for (const child of node.children) walkJsCalls(child, localScopes, tableNames, out);
}

function emitJsCall(
  node: AstNode,
  scopes: readonly JsDispatchScope[],
  tableNames: ReadonlySet<string>,
  out: CallRef[],
): void {
  // `new ClassName(args)` (bd tea-rags-mcp-i252). Same shape as the TS
  // walker — `new_expression` with `constructor` field. JS parser
  // shares this node type with tree-sitter-typescript.
  if (node.type === "new_expression") {
    const shape = javascriptCallSiteShape(node);
    if (!shape) return;
    out.push({
      callText: node.text,
      receiver: shape.receiver,
      member: shape.member,
      startLine: node.startPosition.row + 1,
    });
    return;
  }
  if (node.type !== "call_expression") return;
  const callee = node.childForFieldName("function");
  if (!callee) return;
  const startLine = node.startPosition.row + 1;

  // Dispatch call: the callee itself resolves to a candidate set (`TABLE[k](x)`,
  // `TABLE[k].field(x)`, a field-bound local `f(x)`, or an entry-bound
  // `e.field(x)`). The resolver fans it out and SKIPS normal receiver
  // resolution, so receiver/member are best-effort only.
  const dispatch = jsExprToDispatchRef(callee, scopes, tableNames);
  if (dispatch) {
    out.push({ callText: node.text, receiver: null, member: dispatch.field ?? dispatch.table, startLine, dispatch });
    return;
  }

  const shape = javascriptCallSiteShape(node);
  if (!shape) return;
  const ref: CallRef = { callText: node.text, receiver: shape.receiver, member: shape.member, startLine };

  // A dispatch candidate-set passed positionally — the callback-param channel
  // the resolver joins against the callee's invoked parameters.
  const argsNode = node.childForFieldName("arguments");
  if (argsNode) {
    const dispatchArgs: { argIndex: number; candidate: DispatchRef }[] = [];
    argsNode.namedChildren.forEach((arg, i) => {
      const candidate = jsExprToDispatchRef(arg, scopes, tableNames);
      if (candidate) dispatchArgs.push({ argIndex: i, candidate });
    });
    if (dispatchArgs.length > 0) ref.dispatchArgs = dispatchArgs;
  }
  out.push(ref);
}

/** The `{ receiver, member }` pair a JavaScript `CallRef` carries. */
export interface JavascriptCallShape {
  receiver: string | null;
  member: string;
}

/**
 * The `{ receiver, member }` of the `CallRef` {@link emitJsCall} puts on a
 * `new_expression` or on a `call_expression` whose callee is no dispatch
 * candidate set — null when it emits none. Read by the identifier-declaration
 * pass so a declaration's bound callee matches that `CallRef` by construction
 * (bd tea-rags-mcp-4p3sb.16); a dispatch call needs the file's dispatch scopes
 * and is not reproduced.
 *
 * `new X()` → `{ "X", "constructor" }` (bd tea-rags-mcp-i252). A bare
 * `super(arg)` is re-shaped to the super-method form so js-resolver's `super`
 * branch routes it to the PARENT class's constructor via classExtends (bd
 * tea-rags-mcp-3a84), mirroring the TypeScript walker. `require` / `import`
 * are tracked as imports, not calls; any other callee shape emits nothing.
 */
export function javascriptCallSiteShape(node: AstNode): JavascriptCallShape | null {
  if (node.type === "new_expression") {
    const ctorNode = node.childForFieldName("constructor");
    return ctorNode ? { receiver: ctorNode.text, member: "constructor" } : null;
  }
  if (node.type !== "call_expression") return null;
  const callee = node.childForFieldName("function");
  if (callee?.type === "member_expression") {
    const obj = callee.childForFieldName("object");
    const prop = callee.childForFieldName("property");
    return obj && prop ? { receiver: obj.text, member: prop.text } : null;
  }
  if (callee?.type === "super") return { receiver: "super", member: "constructor" };
  if (callee?.type === "identifier" && callee.text !== "require" && callee.text !== "import") {
    return { receiver: null, member: callee.text };
  }
  return null;
}

/**
 * Collect accessor symbols declared via `Object.defineProperty` and
 * `Object.defineProperties` (bd tea-rags-mcp-k05k). Express relies on this
 * pattern heavily — `app.router`, `trustProxyDefaultSymbol`, etc. are defined
 * as getters/setters on a prototype rather than as `method_definition`s, so
 * without this pass they never enter `fileScope`, the codegraph has no node
 * for them, and any call routed through the accessor is unresolvable.
 *
 * Two grammar shapes, both `call_expression` with a `member_expression`
 * callee whose `.text` is `"Object.defineProperty"` / `"Object.defineProperties"`:
 *
 *   Object.defineProperty(receiver, 'name', { get, set })
 *     arguments → [ <receiver-expr>, string('name'), object{ descriptor } ]
 *
 *   Object.defineProperties(receiver, { name: { get, set }, ... })
 *     arguments → [ <receiver-expr>, object{ pair(name → object{descriptor}) } ]
 *
 * A descriptor counts as an accessor when it declares `get` or `set` either as
 * a `pair` (`{ get: fn }`) or as a method shorthand `method_definition`
 * (`{ get() {} }`). Data descriptors (`{ value, writable }`) declare a plain
 * data property — no accessor symbol is emitted. The receiver text is taken
 * verbatim from the first argument so qualified receivers (`app.proto`) stay
 * intact; symbols are emitted as `<receiverText>.<propertyName>`.
 *
 * Computed property names (Symbol / variable keys) are skipped — they're not
 * statically resolvable to a name.
 */
function collectJsDefinePropertySymbols(root: AstNode): string[] {
  const out: string[] = [];
  walk(root, (node) => {
    if (node.type !== "call_expression") return;
    const callee = node.childForFieldName("function");
    if (callee?.type !== "member_expression") return;
    const calleeText = callee.text;
    const isSingular = calleeText === "Object.defineProperty";
    const isPlural = calleeText === "Object.defineProperties";
    if (!isSingular && !isPlural) return;
    const args = node.childForFieldName("arguments");
    if (!args) return;
    const argNodes = args.namedChildren;
    const receiver = argNodes[0];
    if (!receiver) return;
    const receiverText = receiver.text;

    if (isSingular) {
      // arguments → [ receiver, string('name'), object{ descriptor } ]
      const nameNode = argNodes[1];
      if (nameNode?.type !== "string") return;
      const propName = stripStringQuotes(nameNode);
      if (!propName) return;
      const descriptor = argNodes[2];
      if (descriptor?.type !== "object") return;
      if (descriptorHasAccessor(descriptor)) out.push(`${receiverText}.${propName}`);
      return;
    }

    // Plural: arguments → [ receiver, object{ pair(name → descriptor) } ]
    const propsObject = argNodes[1];
    if (propsObject?.type !== "object") return;
    for (const pair of propsObject.namedChildren) {
      if (pair.type !== "pair") continue;
      const keyNode = pair.childForFieldName("key");
      if (!keyNode) continue;
      const propName =
        keyNode.type === "property_identifier"
          ? keyNode.text
          : keyNode.type === "string"
            ? stripStringQuotes(keyNode)
            : null;
      if (!propName) continue;
      const descriptor = pair.childForFieldName("value");
      if (descriptor?.type !== "object") continue;
      if (descriptorHasAccessor(descriptor)) out.push(`${receiverText}.${propName}`);
    }
  });
  return out;
}

/**
 * A property descriptor is an *accessor* descriptor when it declares a `get`
 * or `set` member. Both grammar forms are recognised:
 *   - `pair` with a `get`/`set` `property_identifier` key (`{ get: fn }`)
 *   - `method_definition` named `get`/`set` (shorthand `{ get() {} }`)
 */
function descriptorHasAccessor(descriptor: AstNode): boolean {
  for (const member of descriptor.namedChildren) {
    if (member.type === "pair") {
      const key = member.childForFieldName("key");
      if (key && (key.text === "get" || key.text === "set")) return true;
    } else if (member.type === "method_definition") {
      const name = member.childForFieldName("name");
      if (name && (name.text === "get" || name.text === "set")) return true;
    }
  }
  return false;
}

/** Strip the surrounding quotes from a `string` literal node. */
function stripStringQuotes(stringNode: AstNode): string {
  return stringNode.text.replace(/^["']|["']$/g, "");
}

/**
 * Collect `class Child extends Parent` relationships: `className → parent`.
 * JS mirror of typescript-walker's `collectClassExtends`. The
 * tree-sitter-javascript grammar shares the class_declaration /
 * class_heritage / extends_clause shape with tree-sitter-typescript, but
 * lacks the abstract_class_declaration node type and `implements`
 * clauses (JS has no static types).
 *
 * Tree-sitter-javascript shape for `class B extends A {}`:
 *
 *   class_declaration
 *     identifier "B"
 *     class_heritage
 *       "extends"
 *       identifier "A"            // OR member_expression "A.B.C"
 *     class_body
 *
 * Note: unlike TS, JS class_heritage does NOT wrap the parent in an
 * `extends_clause` sub-node — the `extends` keyword and the parent
 * reference are direct children of class_heritage. The walker reads the
 * first identifier / member_expression child as the parent reference.
 *
 * Bug `tea-rags-mcp-d29r` (JS port): without this map, the JS resolver's
 * super branch has no way to find the parent class and self-loops to
 * the enclosing class's own method.
 */
function collectJsClassExtends(root: AstNode): ReadonlyMap<string, string> {
  const result = new Map<string, string>();
  walk(root, (node) => {
    if (node.type !== "class_declaration") return;
    const nameNode = node.childForFieldName("name");
    if (!nameNode) return;
    const className = nameNode.text;
    const heritage = node.children.find((c) => c.type === "class_heritage");
    if (!heritage) return;
    // First identifier / member_expression child of class_heritage is the
    // parent class reference (the `extends` keyword sits at index 0).
    // Qualified parents like `extends A.B.C` arrive as a member_expression
    // whose `.text` is the full chain — keep intact for resolver lookup.
    const parentNode = heritage.children.find((c) => c.type === "identifier" || c.type === "member_expression");
    if (!parentNode) return;
    const parentText = parentNode.text;
    if (parentText.length > 0) result.set(className, parentText);
  });
  return result;
}

function walk(node: AstNode, visit: (n: AstNode) => void): void {
  visit(node);
  for (const child of node.children) walk(child, visit);
}
