/**
 * Env variable reads of a shell script (bd tea-rags-mcp-rgogz). The shell has
 * no environment object, so the shared rule in `kernel/env-variable-reads.ts`
 * has nothing to match: `$X` / `${X:-d}` reads the environment exactly when the
 * script never gave `X` a value itself.
 *
 * What gives a value: an assignment, a `for` / `select` variable, `read`,
 * `mapfile`, `getopts`, `printf -v`, and a `local` / `declare` without one. What
 * does not: `export X` (passes on an inherited variable), `${X:=d}` (only fills
 * a missing one), and `X=${X:-d}` — the idiom that reads the environment and
 * keeps the result under the same name. An array element (`${X[@]}`) is never an
 * env variable: arrays cannot be exported.
 */

import type { AstNode } from "../../../../../contracts/types/ast.js";
import { isEnvVariableName, toEnvVariableReadFact, type ExtractionFacetPass } from "../../../kernel/index.js";

/** All-caps variables the shell itself maintains. */
const SHELL_MAINTAINED_VARIABLES: ReadonlySet<string> = new Set([
  "BASHPID",
  "BASH_REMATCH",
  "BASH_SOURCE",
  "BASH_VERSION",
  "COMP_CWORD",
  "COMP_WORDS",
  "COMPREPLY",
  "EUID",
  "FUNCNAME",
  "HOSTNAME",
  "HOSTTYPE",
  "IFS",
  "LINENO",
  "MACHTYPE",
  "OLDPWD",
  "OPTARG",
  "OPTERR",
  "OPTIND",
  "OSTYPE",
  "PIPESTATUS",
  "PPID",
  "PWD",
  "RANDOM",
  "REPLY",
  "SECONDS",
  "SHLVL",
  "UID",
]);

const EXPANSIONS: readonly string[] = ["expansion", "simple_expansion"];
/** Builtins that store into the variables their words name. */
const STORING_BUILTINS: ReadonlySet<string> = new Set(["getopts", "mapfile", "printf", "read", "readarray"]);
/** Declarations that hand on an existing variable instead of introducing one. */
const PASSING_DECLARATIONS: ReadonlySet<string> = new Set(["export", "readonly"]);

function descendantsOf(root: AstNode): AstNode[] {
  const nodes: AstNode[] = [];
  const stack: AstNode[] = [root];
  for (let node = stack.pop(); node !== undefined; node = stack.pop()) {
    nodes.push(node);
    for (const child of node.namedChildren) stack.push(child);
  }
  return nodes;
}

/** The plain variable an expansion reads; an array element sits in a `subscript` and yields none. */
function expandedVariable(node: AstNode): AstNode | undefined {
  if (!EXPANSIONS.includes(node.type)) return undefined;
  return node.namedChildren.find((child) => child.type === "variable_name");
}

function assignedNames(node: AstNode): string[] {
  const [first] = node.namedChildren;
  if (node.type === "variable_assignment") {
    const name = first.type === "subscript" ? (first.namedChildren[0]?.text ?? "") : first.text;
    const readsItself = descendantsOf(node).some((inner) => expandedVariable(inner)?.text === name);
    return readsItself ? [] : [name];
  }
  if (node.type === "for_statement") return first.type === "variable_name" ? [first.text] : [];
  if (node.type === "declaration_command") {
    if (PASSING_DECLARATIONS.has(node.children[0].type)) return [];
    return node.namedChildren.filter((child) => child.type === "variable_name").map((child) => child.text);
  }
  return node.type === "command" ? variablesStoredByBuiltin(node) : [];
}

/** The words `read`, `mapfile`, `getopts` and their like may store into; `IFS= read X` included. */
export function variablesStoredByBuiltin(command: AstNode): string[] {
  const nameAt = command.namedChildren.findIndex((child) => child.type === "command_name");
  if (nameAt < 0 || !STORING_BUILTINS.has(command.namedChildren[nameAt].text)) return [];
  return command.namedChildren.slice(nameAt + 1).map((word) => word.text);
}

export const BASH_ENV_VARIABLE_READ_PASS: ExtractionFacetPass = {
  run: (root, ctx) => {
    if (!/\$\{?[!#]?[A-Z]/.test(ctx.code)) return {};
    const nodes = descendantsOf(root);
    const assigned = new Set(nodes.flatMap(assignedNames));
    const envVariableReads = nodes
      .flatMap((node) => {
        const keyNode = expandedVariable(node);
        const name = keyNode?.text ?? "";
        if (keyNode === undefined || !isEnvVariableName(name)) return [];
        if (assigned.has(name) || SHELL_MAINTAINED_VARIABLES.has(name)) return [];
        return [{ keyNode, name, isAlias: false, expression: node.text }];
      })
      .sort((a, b) => a.keyNode.startIndex - b.keyNode.startIndex)
      .map((read) => toEnvVariableReadFact(read.keyNode, read, ctx.chunks));
    return envVariableReads.length === 0 ? {} : { envVariableReads };
  },
};
