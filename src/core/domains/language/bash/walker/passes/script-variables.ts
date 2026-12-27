/**
 * The directory a variable of a Bash script holds (bd tea-rags-mcp-d9z2r.3).
 *
 * Values count in any order: a variable is the script's directory only when
 * every value it may hold says the same. An empty value and one that keeps the
 * variable (`DIR="$(cd "$DIR" && pwd)"`) say nothing. A loop, `read`, `mapfile`,
 * `printf -v` and `getopts` give a value nobody can read.
 *
 * A `local` variable belongs to its function. The shell also shows it to the
 * functions called from there, so a function that declares no variable of that
 * name counts as able to read and set it.
 */

import type { AstNode } from "../../../../../contracts/types/ast.js";
import { walk } from "../walker.js";
import { variablesStoredByBuiltin } from "./env-variable-reads.js";
import {
  readBashPath,
  RULED_OUT_DIRECTORY,
  UNREAD_DIRECTORY,
  type BashDirectoryReading,
  type BashVariableDirectory,
} from "./script-directory-paths.js";

/** One place that sets a variable. */
interface BashVariableValue {
  readonly place: AstNode;
  /** The word assigned; undefined when the script does not write the value down. */
  readonly word?: AstNode;
  /** `+=` adds the word, a loop list holds it among others. */
  readonly role: "assigned" | "appended" | "listed";
}

/** `/x`, `~/x`, `$HOME/x`, quoted or not: a place no repository path leads to. */
const OUTSIDE_PROJECT = /^["']?(?:\/|~|\$HOME\b|\$\{HOME\b)/;
const EMPTY_VALUE = /^(?:""|'')?$/;
/** The variable a value starts with. */
const LEADING_VARIABLE = /^"?\$(?:([A-Za-z_]\w*)|\{([A-Za-z_]\w*)\})/;
const LOCAL_DECLARATIONS: ReadonlySet<string> = new Set(["local", "declare", "typeset"]);
/** `declare -g`: the variable is global although a function declares it. */
const GLOBAL_OPTION = /^-[A-Za-z]*g/;

const HOLDS_NOTHING_READ: BashVariableDirectory = () => UNREAD_DIRECTORY;

export class BashScriptVariables {
  private readonly valuesByName = new Map<string, BashVariableValue[]>();
  /** The names each function declares for itself, by where the function starts. */
  private readonly localNames = new Map<number, Set<string>>();

  constructor(root: AstNode) {
    walk(root, (node) => {
      this.collect(node);
    });
  }

  readonly directoryAt: BashVariableDirectory = (name, place) => this.directoryOf(name, place, []);

  private collect(node: AstNode): void {
    if (node.type === "variable_assignment") {
      const appends = node.children.some((child) => child.type === "+=");
      const word = node.childForFieldName("value") ?? undefined;
      // `DIR=` holds nothing, like `DIR=""`.
      if (word === undefined && !appends) return;
      this.add(node.childForFieldName("name")?.text ?? "", {
        place: node,
        word,
        role: appends ? "appended" : "assigned",
      });
    } else if (node.type === "for_statement") {
      this.collectLoop(node);
    } else if (node.type === "declaration_command") {
      this.collectDeclaration(node);
    } else if (node.type === "command") {
      for (const name of variablesStoredByBuiltin(node)) this.add(name, { place: node, role: "assigned" });
    }
  }

  private collectLoop(loop: AstNode): void {
    const [variable, ...others] = loop.namedChildren;
    if (variable?.type !== "variable_name") return;
    this.add(variable.text, { place: loop, role: "listed" });
    for (const word of others) {
      if (word.type !== "do_group") this.add(variable.text, { place: loop, word, role: "listed" });
    }
  }

  private collectDeclaration(declaration: AstNode): void {
    const owner = enclosingFunction(declaration);
    if (owner === undefined || !LOCAL_DECLARATIONS.has(declaration.children[0]?.type ?? "")) return;
    if (declaration.namedChildren.some((child) => child.type === "word" && GLOBAL_OPTION.test(child.text))) return;
    const names = this.localNames.get(owner) ?? new Set<string>();
    this.localNames.set(owner, names);
    for (const child of declaration.namedChildren) {
      const name = child.type === "variable_assignment" ? child.childForFieldName("name") : child;
      if (name?.type === "variable_name") names.add(name.text);
    }
  }

  private add(name: string, value: BashVariableValue): void {
    const values = this.valuesByName.get(name);
    if (values === undefined) this.valuesByName.set(name, [value]);
    else values.push(value);
  }

  /** `reading`: the variables whose values are being read, so two that name each other end. */
  private directoryOf(name: string, place: AstNode, reading: readonly string[]): BashDirectoryReading {
    if (name === "HOME") return RULED_OUT_DIRECTORY;
    if (reading.includes(name)) return UNREAD_DIRECTORY;
    const held = (this.valuesByName.get(name) ?? [])
      .filter((value) => this.mayHold(name, value.place, place))
      .flatMap((value) => this.directoryOfValue(name, value, [...reading, name]));
    return held.length === 0 ? UNREAD_DIRECTORY : held.reduce(agreedDirectory);
  }

  /** Whether a value set at `setAt` may be the one read at `readAt`. */
  private mayHold(name: string, setAt: AstNode, readAt: AstNode): boolean {
    const [setter, reader] = [enclosingFunction(setAt), enclosingFunction(readAt)];
    const setterOwns = setter !== undefined && this.localNames.get(setter)?.has(name) === true;
    const readerOwns = reader !== undefined && this.localNames.get(reader)?.has(name) === true;
    if (setterOwns && readerOwns) return setter === reader;
    if (setterOwns) return reader !== undefined;
    return !readerOwns || setter !== undefined;
  }

  private directoryOfValue(
    name: string,
    { place, word, role }: BashVariableValue,
    reading: readonly string[],
  ): BashDirectoryReading[] {
    if (role === "appended") return [RULED_OUT_DIRECTORY];
    if (word === undefined) return [UNREAD_DIRECTORY];
    if (role === "assigned") {
      if (EMPTY_VALUE.test(word.text)) return [];
      const path = readBashPath(word, HOLDS_NOTHING_READ);
      if (path?.origin === "scriptDirectory") return [{ kind: "scriptDirectory", path: path.path }];
      if (keepsVariable(name, word)) return [];
    }
    if (OUTSIDE_PROJECT.test(word.text)) return [RULED_OUT_DIRECTORY];
    const leading = LEADING_VARIABLE.exec(word.text);
    if (leading === null) return [UNREAD_DIRECTORY];
    const start = this.directoryOf(leading[1] ?? leading[2], place, reading);
    return [start.kind === "ruledOut" ? RULED_OUT_DIRECTORY : UNREAD_DIRECTORY];
  }
}

/** `$DIR` or `$(cd "$DIR" && pwd)` assigned to `DIR`: read with `DIR` as the start, the path goes nowhere. */
function keepsVariable(name: string, word: AstNode): boolean {
  const path = readBashPath(word, (other) =>
    other === name ? { kind: "scriptDirectory", path: "." } : UNREAD_DIRECTORY,
  );
  return path?.origin === "scriptDirectory" && path.path === ".";
}

/** The one directory two readings agree on; ruled out when they do not. */
export function agreedDirectory(one: BashDirectoryReading, other: BashDirectoryReading): BashDirectoryReading {
  if (one.kind === "scriptDirectory" && other.kind === "scriptDirectory") {
    return one.path === other.path ? one : RULED_OUT_DIRECTORY;
  }
  return one.kind === other.kind ? one : RULED_OUT_DIRECTORY;
}

/** Where the innermost function around `node` starts. */
function enclosingFunction(node: AstNode): number | undefined {
  for (let current = node.parent; current !== null; current = current.parent) {
    if (current.type === "function_definition") return current.startIndex;
  }
  return undefined;
}
