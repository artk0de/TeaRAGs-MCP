/**
 * The path each `source` / `.` statement names (bd tea-rags-mcp-d9z2r.3) — the
 * `FileExtraction.sourcedScriptPaths` channel, from which the resolver draws the
 * file edges. Which words give a path: `script-directory-paths.ts`; what a
 * variable holds: `script-variables.ts`.
 *
 * A plain relative path depends on the working directory, so the script is
 * followed in the order it runs: a `cd` moves the statements after it, a called
 * function runs where it is called, and a subshell keeps its `cd` to itself. A
 * function the script never calls starts where the script ends. After a `cd` to
 * a directory other than the script's own (or a path from there), a plain
 * relative path has no entry.
 *
 * A script that defines a function named `source` has no entry for `source`;
 * `.` stays the shell's own.
 */

import { posix } from "node:path";

import { createIdentifierRecord } from "../../../../../contracts/identifier-record.js";
import type { AstNode } from "../../../../../contracts/types/ast.js";
import type { SourcedScriptPath } from "../../../../../contracts/types/codegraph.js";
import type { ExtractionFacetPass } from "../../../kernel/index.js";
import { bashSourceStatement, walk } from "../walker.js";
import {
  directoryEntered,
  readBashPath,
  UNREAD_DIRECTORY,
  type BashDirectoryReading,
} from "./script-directory-paths.js";
import { agreedDirectory, BashScriptVariables } from "./script-variables.js";

/** What runs in a process of its own: a `cd` inside ends with it. */
const OWN_PROCESS_NODE_TYPES: ReadonlySet<string> = new Set([
  "command_substitution",
  "pipeline",
  "process_substitution",
  "subshell",
]);
/** The parts of an `if` or `case` of which one runs. */
const BRANCH_NODE_TYPES: ReadonlySet<string> = new Set(["case_item", "elif_clause", "else_clause"]);

/** Commands that leave the directory in a way this pass does not follow: a relative path after one names no file. */
const UNFOLLOWED_DIRECTORY_CHANGE = /^(?:(?:builtin|command)\s+(?:cd|pushd|popd)|pushd|popd)(?:\s|$)/;

/** Follows one script and records the path of each statement it meets. */
class BashScriptRun {
  readonly sourcedScriptPaths = createIdentifierRecord<SourcedScriptPath>();
  private workingDirectory: BashDirectoryReading = UNREAD_DIRECTORY;
  private readonly variables: BashScriptVariables;
  private readonly functions: AstNode[] = [];
  private readonly functionsByName = new Map<string, AstNode>();
  /** Where each function leaves the script, by the function and where it was called. */
  private readonly leftByCall = new Map<string, BashDirectoryReading>();
  private readonly calledFunctions = new Set<number>();

  constructor(root: AstNode) {
    this.variables = new BashScriptVariables(root);
    walk(root, (node) => {
      if (node.type !== "function_definition") return;
      this.functions.push(node);
      this.functionsByName.set(node.childForFieldName("name")?.text ?? "", node);
    });
    this.run(root);
    const end = this.workingDirectory;
    for (const definition of this.functions) {
      this.workingDirectory = end;
      if (!this.calledFunctions.has(definition.startIndex)) this.call(definition);
    }
  }

  private run(node: AstNode): void {
    if (node.type === "function_definition") return;
    const start = this.workingDirectory;
    this.runChildren(node);
    if (OWN_PROCESS_NODE_TYPES.has(node.type)) this.workingDirectory = start;
    if (node.type === "command") this.runCommand(node);
  }

  private runChildren(node: AstNode): void {
    const start = this.workingDirectory;
    for (const child of node.children) {
      if (!BRANCH_NODE_TYPES.has(child.type)) {
        this.run(child);
        continue;
      }
      const otherwise = this.workingDirectory;
      this.workingDirectory = start;
      this.run(child);
      this.workingDirectory = directoryAfterBranches(otherwise, this.workingDirectory);
    }
  }

  private runCommand(command: AstNode): void {
    const name = command.childForFieldName("name")?.text ?? "";
    if (name === "cd") {
      this.workingDirectory = directoryEntered(command, this.variables.directoryAt);
      return;
    }
    if (UNFOLLOWED_DIRECTORY_CHANGE.test(command.text)) {
      this.workingDirectory = { kind: "ruledOut" };
      return;
    }
    const called = this.functionsByName.get(name);
    if (called === undefined) this.recordStatement(command);
    else this.call(called);
  }

  private call(definition: AstNode): void {
    const call = JSON.stringify([definition.startIndex, this.workingDirectory]);
    const left = this.leftByCall.get(call);
    if (left !== undefined) {
      this.workingDirectory = left;
      return;
    }
    this.calledFunctions.add(definition.startIndex);
    // A function that calls itself is taken to stay where it is.
    this.leftByCall.set(call, this.workingDirectory);
    this.runChildren(definition);
    this.leftByCall.set(call, this.workingDirectory);
  }

  private recordStatement(command: AstNode): void {
    const statement = bashSourceStatement(command);
    if (statement === null) return;
    const path = this.fromWorkingDirectory(readBashPath(statement.pathNode, this.variables.directoryAt));
    if (path !== undefined) this.sourcedScriptPaths[statement.importText] ??= path;
  }

  /** A plain relative path from the directory the script went to; any other path as it is. */
  private fromWorkingDirectory(sourced: SourcedScriptPath | undefined): SourcedScriptPath | undefined {
    if (sourced?.origin !== "unstated" || this.workingDirectory.kind === "unread") return sourced;
    if (this.workingDirectory.kind === "ruledOut") return undefined;
    return { origin: "scriptDirectory", path: posix.join(this.workingDirectory.path, sourced.path) };
  }
}

/** Where the script is after one of two branches ran; a branch that went nowhere has no say. */
function directoryAfterBranches(one: BashDirectoryReading, other: BashDirectoryReading): BashDirectoryReading {
  if (one.kind === "unread") return other;
  return other.kind === "unread" ? one : agreedDirectory(one, other);
}

export const BASH_SOURCED_SCRIPT_PATH_PASS: ExtractionFacetPass = {
  run: (root) => {
    let hasStatement = false;
    walk(root, (node) => {
      hasStatement ||= bashSourceStatement(node) !== null;
    });
    if (!hasStatement) return {};
    const { sourcedScriptPaths } = new BashScriptRun(root);
    return Object.keys(sourcedScriptPaths).length === 0 ? {} : { sourcedScriptPaths };
  },
};
