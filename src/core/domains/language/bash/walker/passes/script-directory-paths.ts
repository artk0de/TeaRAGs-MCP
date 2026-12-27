/**
 * Reads the path one word of a Bash script names (bd tea-rags-mcp-d9z2r.3).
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
 * substitution give no path. What a variable holds is the caller's to say.
 */

import { posix } from "node:path";

import { isSameAstNode, type AstNode } from "../../../../../contracts/types/ast.js";
import type { SourcedScriptPath } from "../../../../../contracts/types/codegraph.js";

/**
 * What the script shows of a directory, held by a variable or being the working one:
 *
 *   - `scriptDirectory`: the script's own, or `path` from there;
 *   - `unread`: nothing, so it may be any directory;
 *   - `ruledOut`: a place outside the project, or places that disagree. No file
 *     is drawn from it.
 */
export type BashDirectoryReading =
  | { readonly kind: "scriptDirectory"; readonly path: string }
  | { readonly kind: "unread" }
  | { readonly kind: "ruledOut" };

export const UNREAD_DIRECTORY: BashDirectoryReading = { kind: "unread" };
export const RULED_OUT_DIRECTORY: BashDirectoryReading = { kind: "ruledOut" };

/** The directory variable `name` holds at `place`, a node of the script. */
export type BashVariableDirectory = (name: string, place: AstNode) => BashDirectoryReading;

/** One word of the shell: literal text with its quotes and escapes undone, and the expansions between. */
type BashWordPart = string | AstNode;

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
/** `exit`, `return 1`: after `||` they print nothing. */
const LEAVING_COMMAND = /^(?:exit|return)(?:\s+\d+)?$/;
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

/** The path `node` names; undefined when the text does not give one. */
export function readBashPath(node: AstNode, variableDirectory: BashVariableDirectory): SourcedScriptPath | undefined {
  const parts = joinedText(wordParts(node) ?? []);
  const [first, ...rest] = parts;
  if (first === undefined) return undefined;
  if (typeof first === "string") {
    if (rest.length > 0 || first.startsWith("/")) return undefined;
    return { origin: "unstated", path: posix.normalize(first) };
  }
  const directory = scriptDirectoryOf(first, variableDirectory);
  if (directory !== undefined) {
    const [below = "", ...more] = rest;
    if (typeof below !== "string" || more.length > 0 || (below !== "" && !below.startsWith("/"))) return undefined;
    return { origin: "scriptDirectory", path: posix.join(directory, below) };
  }
  const path = pathAfterVariables(parts, variableDirectory);
  return path === undefined ? undefined : { origin: "unreadVariable", path };
}

/** `lib/x.sh` of `$A/$B/lib/x.sh`; undefined unless every variable is a whole leading segment that may lie in the project. */
function pathAfterVariables(
  parts: readonly BashWordPart[],
  variableDirectory: BashVariableDirectory,
): string | undefined {
  const text = parts[parts.length - 1];
  if (typeof text !== "string" || !text.startsWith("/")) return undefined;
  const leading = parts.slice(0, -1);
  const areSegments = leading.every((part, position) => {
    if (position % 2 === 1) return part === "/";
    const name = typeof part === "string" ? undefined : plainVariableName(part);
    return name !== undefined && variableDirectory(name, part as AstNode).kind !== "ruledOut";
  });
  return areSegments ? posix.normalize(text.replace(/^\/+/, "")) : undefined;
}

/** The directory an expansion yields, as a path from the script's directory; undefined for any other value. */
function scriptDirectoryOf(expansion: AstNode, variableDirectory: BashVariableDirectory): string | undefined {
  if (expansion.type === "command_substitution") return printedScriptDirectory(expansion, variableDirectory);
  if (SCRIPT_FILE_TRIMMED.test(expansion.text)) return ".";
  const name = plainVariableName(expansion);
  const held = name === undefined ? UNREAD_DIRECTORY : variableDirectory(name, expansion);
  return held.kind === "scriptDirectory" ? held.path : undefined;
}

function plainVariableName(expansion: AstNode): string | undefined {
  const plain = PLAIN_VARIABLE.exec(expansion.text);
  return plain?.[1] ?? plain?.[2];
}

/** `$(dirname <script file>)` and `$(cd <script directory> && pwd)`. */
function printedScriptDirectory(substitution: AstNode, variableDirectory: BashVariableDirectory): string | undefined {
  const commands = commandsInOrder(substitution);
  if (commands === undefined) return undefined;
  const [first, printing, ...more] = commands;
  if (first === undefined || more.length > 0) return undefined;
  const { name, args } = directoryCommand(first);
  if (name === "dirname" && printing === undefined) {
    return args.length === 1 && SCRIPT_FILE.test(args[0].text) ? "." : undefined;
  }
  if (name !== "cd" || printing === undefined) return undefined;
  const printed = directoryCommand(printing);
  if (printed.name !== "pwd" || printed.args.length > 0) return undefined;
  const entered = directoryEntered(first, variableDirectory);
  return entered.kind === "scriptDirectory" ? entered.path : undefined;
}

/** The directory a `cd` command goes to; ruled out unless it is the script's own, or a path from there. */
export function directoryEntered(cd: AstNode, variableDirectory: BashVariableDirectory): BashDirectoryReading {
  const { args } = directoryCommand(cd);
  const target = args.length === 1 ? readBashPath(args[0], variableDirectory) : undefined;
  return target?.origin === "scriptDirectory" ? { kind: "scriptDirectory", path: target.path } : RULED_OUT_DIRECTORY;
}

/**
 * The commands run one after another, `|| exit` and `|| return` left out;
 * undefined when anything else (a pipe, another `||`) shapes the output.
 */
function commandsInOrder(node: AstNode): AstNode[] | undefined {
  const commands: AstNode[] = [];
  let isFallback = false;
  for (const child of node.children) {
    if (child.type === "||") {
      isFallback = true;
      continue;
    }
    if (isFallback) {
      if (!LEAVING_COMMAND.test(child.text)) return undefined;
      isFallback = false;
      continue;
    }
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
