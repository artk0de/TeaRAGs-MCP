/**
 * The path each `source` / `.` statement names (bd tea-rags-mcp-d9z2r.3) — the
 * `FileExtraction.sourcedScriptPaths` channel, from which the resolver draws the
 * file edges.
 *
 * A path is read only when the text gives it. It may be plain text, or start
 * with one of two things:
 *
 *   - the script's own directory: `$(dirname "$0")`, `${BASH_SOURCE%/*}`,
 *     `$(cd <such a directory> && pwd)`, or a variable set to one of these;
 *   - variables, each a whole path segment (`$ROOT/$LIB_DIR/x.sh`), whose value
 *     stays unknown.
 *
 * Any other expansion, a `~`, a glob, a brace list, an absolute path and process
 * substitution leave the statement without an entry.
 *
 * Assignments count file-wide, in any order: a variable is the script's
 * directory only when every value the script gives it says the same.
 */

import { posix } from "node:path";

import { createIdentifierRecord } from "../../../../../contracts/identifier-record.js";
import { isSameAstNode, type AstNode } from "../../../../../contracts/types/ast.js";
import type { SourcedScriptPath } from "../../../../../contracts/types/codegraph.js";
import type { ExtractionFacetPass } from "../../../kernel/index.js";
import { bashSourceStatement, walk, type BashSourceStatement } from "../walker.js";

/** One word of the shell: literal text with its quotes and escapes undone, and the expansions between. */
type BashWordPart = string | AstNode;

/** Variables set to the script's directory, each with the path from there; undefined = its values disagree. */
type ScriptDirectoryVariables = ReadonlyMap<string, string | undefined>;

const NO_VARIABLES: ScriptDirectoryVariables = new Map();

const EXPANSION_NODE_TYPES: ReadonlySet<string> = new Set(["simple_expansion", "expansion", "command_substitution"]);
/** A leading `~`, or an unescaped glob or brace character: the shell rewrites the word. */
const REWRITTEN_WORD = /^~|(?<!\\)[*?[\]{}]/;
/** `$X`, `${X}`, and `${X:?message}`, which is `X` or an exit. */
const PLAIN_VARIABLE = /^\$(?:([A-Za-z_]\w*)|\{([A-Za-z_]\w*)(?::?\?[^}]*)?\})$/;
/** `$0`, `$BASH_SOURCE`, `${BASH_SOURCE[0]}`, each also with `$0` as its default. */
const SCRIPT_FILE = /^"?\$(?:0|BASH_SOURCE|\{(?:0|BASH_SOURCE(?:\[0\])?)(?::?-\$(?:0|\{0\}))?\})"?$/;
/** `${BASH_SOURCE%/*}`: the script's path without its last segment. */
const SCRIPT_FILE_TRIMMED = /^\$\{(?:0|BASH_SOURCE(?:\[0\])?)%\/\*\}$/;
/** What stands around the commands of a substitution without changing what it prints. */
const SUBSTITUTION_PUNCTUATION: ReadonlySet<string> = new Set(["$(", "`", ")", ";", "&&", "\n"]);
/** Options of `cd`, `pwd` and `dirname` that keep the directory. */
const DIRECTORY_COMMAND_OPTION = /^-[LP-]$/;

/** The parts of a `"…"` string; undefined when it holds an expansion this pass does not read. */
function quotedStringParts(node: AstNode): BashWordPart[] | undefined {
  const parts: BashWordPart[] = [];
  const pushText = (from: number, to: number): void => {
    parts.push(node.text.slice(from - node.startIndex, to - node.startIndex).replace(/\\([$`"\\])/g, "$1"));
  };
  let textStart = node.startIndex + 1;
  for (const child of node.namedChildren) {
    if (child.type === "string_content") continue;
    if (!EXPANSION_NODE_TYPES.has(child.type)) return undefined;
    pushText(textStart, child.startIndex);
    parts.push(child);
    textStart = child.endIndex;
  }
  pushText(textStart, node.endIndex - 1);
  return parts;
}

function wordParts(node: AstNode): BashWordPart[] | undefined {
  if (EXPANSION_NODE_TYPES.has(node.type)) return [node];
  if (node.type === "string") return quotedStringParts(node);
  if (node.type === "raw_string") return [node.text.slice(1, -1)];
  if (node.type === "word") {
    return REWRITTEN_WORD.test(node.text) ? undefined : [node.text.replace(/\\([^])/g, "$1")];
  }
  if (node.type !== "concatenation") return undefined;
  const parts: BashWordPart[] = [];
  for (const child of node.namedChildren) {
    const inner = wordParts(child);
    if (inner === undefined) return undefined;
    parts.push(...inner);
  }
  return parts;
}

/** `parts` with neighbouring text joined and empty text dropped. */
function joinedText(parts: readonly BashWordPart[]): BashWordPart[] {
  const joined: BashWordPart[] = [];
  for (const part of parts) {
    const last = joined[joined.length - 1];
    if (part === "") continue;
    if (typeof part === "string" && typeof last === "string") joined[joined.length - 1] = last + part;
    else joined.push(part);
  }
  return joined;
}

function readSourcedPath(node: AstNode, variables: ScriptDirectoryVariables): SourcedScriptPath | undefined {
  const parts = joinedText(wordParts(node) ?? []);
  const [first, ...rest] = parts;
  if (first === undefined) return undefined;
  if (typeof first === "string") {
    if (rest.length > 0 || first.startsWith("/")) return undefined;
    return { origin: "unstated", path: posix.normalize(first) };
  }
  const directory = scriptDirectoryOf(first, variables);
  if (directory !== undefined) {
    const [below = "", ...more] = rest;
    if (typeof below !== "string" || more.length > 0 || (below !== "" && !below.startsWith("/"))) return undefined;
    return { origin: "scriptDirectory", path: posix.join(directory, below) };
  }
  const path = pathAfterVariables(parts);
  return path === undefined ? undefined : { origin: "unreadVariable", path };
}

/** `lib/x.sh` of `$A/$B/lib/x.sh`; undefined unless every variable is a whole leading segment. */
function pathAfterVariables(parts: readonly BashWordPart[]): string | undefined {
  const text = parts[parts.length - 1];
  if (typeof text !== "string" || !text.startsWith("/")) return undefined;
  const leading = parts.slice(0, -1);
  const areSegments = leading.every((part, position) =>
    position % 2 === 0 ? typeof part !== "string" && PLAIN_VARIABLE.test(part.text) : part === "/",
  );
  return areSegments ? posix.normalize(text.replace(/^\/+/, "")) : undefined;
}

/** The directory an expansion yields, as a path from the script's directory; undefined for any other value. */
function scriptDirectoryOf(expansion: AstNode, variables: ScriptDirectoryVariables): string | undefined {
  if (expansion.type === "command_substitution") return printedScriptDirectory(expansion, variables);
  if (SCRIPT_FILE_TRIMMED.test(expansion.text)) return ".";
  const plain = PLAIN_VARIABLE.exec(expansion.text);
  return plain === null ? undefined : variables.get(plain[1] ?? plain[2]);
}

/** `$(dirname <script file>)` and `$(cd <script directory> && pwd)`. */
function printedScriptDirectory(substitution: AstNode, variables: ScriptDirectoryVariables): string | undefined {
  const commands = commandsInOrder(substitution);
  if (commands === undefined) return undefined;
  const [{ name, args } = { name: "", args: [] }, printing, ...more] = commands.map(directoryCommand);
  const [target] = args;
  if (args.length !== 1 || more.length > 0) return undefined;
  if (name === "dirname" && printing === undefined) return SCRIPT_FILE.test(target.text) ? "." : undefined;
  if (name !== "cd" || printing?.name !== "pwd" || printing.args.length > 0) return undefined;
  const entered = readSourcedPath(target, variables);
  return entered?.origin === "scriptDirectory" ? entered.path : undefined;
}

/** The commands run one after another; undefined when anything else (a pipe, `||`) shapes the output. */
function commandsInOrder(node: AstNode): AstNode[] | undefined {
  const commands: AstNode[] = [];
  for (const child of node.children) {
    if (SUBSTITUTION_PUNCTUATION.has(child.type)) continue;
    const statement = child.type === "redirected_statement" ? child.namedChildren[0] : child;
    const inner = statement.type === "command" ? [statement] : statement.type === "list" && commandsInOrder(statement);
    if (!inner) return undefined;
    commands.push(...inner);
  }
  return commands;
}

function directoryCommand(command: AstNode): { name: string; args: AstNode[] } {
  const nameNode = command.childForFieldName("name");
  const args = command.namedChildren.filter(
    (child) =>
      !isSameAstNode(child, nameNode) &&
      child.type !== "variable_assignment" &&
      !DIRECTORY_COMMAND_OPTION.test(child.text),
  );
  return { name: nameNode?.text ?? "", args };
}

function scriptDirectoryVariables(assignments: readonly AstNode[]): ScriptDirectoryVariables {
  const variables = new Map<string, string | undefined>();
  for (const assignment of assignments) {
    const name = assignment.childForFieldName("name")?.text ?? "";
    const value = assignment.childForFieldName("value");
    const appends = assignment.children.some((child) => child.type === "+=");
    const read = value === null || appends ? undefined : readSourcedPath(value, NO_VARIABLES);
    const directory = read?.origin === "scriptDirectory" ? read.path : undefined;
    variables.set(name, variables.has(name) && variables.get(name) !== directory ? undefined : directory);
  }
  return variables;
}

export const BASH_SOURCED_SCRIPT_PATH_PASS: ExtractionFacetPass = {
  run: (root) => {
    const statements: BashSourceStatement[] = [];
    const assignments: AstNode[] = [];
    walk(root, (node) => {
      const statement = bashSourceStatement(node);
      if (statement !== null) statements.push(statement);
      if (node.type === "variable_assignment") assignments.push(node);
    });
    if (statements.length === 0) return {};
    const variables = scriptDirectoryVariables(assignments);
    const sourcedScriptPaths = createIdentifierRecord<SourcedScriptPath>();
    for (const { pathNode, importText } of statements) {
      const sourced = readSourcedPath(pathNode, variables);
      if (sourced !== undefined) sourcedScriptPaths[importText] ??= sourced;
    }
    return Object.keys(sourcedScriptPaths).length === 0 ? {} : { sourcedScriptPaths };
  },
};
