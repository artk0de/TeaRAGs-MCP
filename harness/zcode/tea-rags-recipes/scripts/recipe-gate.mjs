#!/usr/bin/env node
// Recipe gate hook (Claude Code, Codex, Cursor, ZCode, Qwen Code): the first edit an agent makes in a
// folder it never looked recipes up for is denied ONCE, with the find_recipe call to make. A recipe is a
// project rule under `recipes/`; nothing but this hook reminds an agent that a rule may govern its edit.
//
// Events (all on this one script, `--harness claude|codex|cursor|zcode|qwen`, default claude):
//   before an edit    → deny when the file's own folder is neither covered nor denied yet. The repeated
//                       edit passes, call or no call.
//   find_recipe ran   → its relativePath folder is covered, the folders below it are not: the answer is
//                       ranked by one step of the task, and the step in another folder needs other rules.
//                       No relativePath, or a failed call → nothing.
//   kind of change    → `create` = the target does not exist yet (or this agent created it), else `edit`.
//                       An answer with `appliedMode` withheld rules for the other kind, so it covers only
//                       its own; the other kind in that folder is denied once more. Without it: both.
//   context lost      → compacted or cleared: the rules read before are gone from the conversation, so every folder is
//                       asked about once more. The files edited and created stay, as recipe-check.mjs reads them.
//                       SessionStart `source` compact | clear; Cursor preCompact, as its sessionStart never says why.
//   claude, zcode  PreToolUse Edit | Write | MultiEdit | NotebookEdit; deny = permissionDecision JSON
//   qwen           PreToolUse edit | write_file | notebook_edit; the same JSON
//   codex          PreToolUse apply_patch, paths from the patch text; deny = exit 2, reason on stderr.
//                  A model without the apply_patch tool sends the patch through the shell (tool Bash).
//   cursor         preToolUse Write; deny = {"permission":"deny",…}. The lookup arrives at
//                  afterMCPExecution. Cursor blocks a permission hook whose stdout is not schema-valid
//                  JSON, so every Cursor exit prints JSON.
//
// Silent unless the nearest `.tea-rags/collections.yml` above the file declares a `type: recipes`
// collection, and always for Markdown / plain text, `recipes/`, `.git` and `node_modules`.
//
// Markers of this agent (state: recipe-hook.mjs): `covered-<kind>`, `denied[-<kind>]`, `created`, and `edited`, the files
// of the edits let through: recipe-check.mjs judges them when the turn ends. A `review_changes` answer holding the section
// `recipeTriggers` settles them, as the agent has read the verdict itself.
//
// Fail open, always: unreadable input, no session id, unwritable state — the edit proceeds.
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, extname, isAbsolute, resolve, sep } from "node:path";

import {
  agentStateOf,
  canonicalPath,
  declaresRecipes,
  EDIT_TOOLS,
  editedFiles,
  eventOf,
  gatedFile,
  harnessArgument,
  isObject,
  parsedJson,
  pathInside,
  printJson,
  projectRootAbove,
  text,
} from "./recipe-hook.mjs";

const CHANGE_KINDS = ["create", "edit"];
// `mcp__tea-rags__`, Codex code mode's `mcp__tea_rags__`, ZCode's display spelling, a plugin prefix.
const TEA_RAGS_TOOL = /^mcp__.*tea[-_]?rags.*__(find_recipe|review_changes)$/i;
const BARE_TOOL = /^(?:MCP:)?(find_recipe|review_changes)$/;
const TEA_RAGS_SERVER = /tea[-_]?rags/i;

/** Whether `file` was looked up for `kind`: its folder, or its own path when that has no extension to tell it from one. */
const isCovered = (state, { file }, kind) => [file, dirname(file)].some((at) => state.has(`covered-${kind}`, at));

/** The find_recipe argument that differs per file. */
const lookupArguments = ({ rel, kind }) => `relativePath: ${JSON.stringify(rel)}, mode: "${kind}"`;

/**
 * Denies once: the reason naming the first uncovered file, or null when every folder is covered or was denied. A folder
 * looked up for the other kind only is denied once for this kind, whatever was denied in it before.
 */
function denyReason(state, files) {
  const governed = files
    .filter(({ root }) => declaresRecipes(root))
    .map((entry) => ({ ...entry, kind: state.has("created", entry.file) ? "create" : entry.kind }));
  const gated = governed
    .filter((entry) => !isCovered(state, entry, entry.kind))
    .map((entry) => ({ ...entry, halfCovered: CHANGE_KINDS.some((kind) => isCovered(state, entry, kind)) }));
  const denialOf = ({ file, kind, halfCovered }) => [halfCovered ? `denied-${kind}` : "denied", dirname(file)];
  const denials = new Map(gated.map((entry) => [denialOf(entry).join("\0"), denialOf(entry)]));
  const claimed = new Set([...denials].filter(([, denial]) => state.claim(...denial)).map(([key]) => key));
  const uncovered = gated.filter((entry) => claimed.has(denialOf(entry).join("\0")));
  if (!uncovered.length) {
    for (const { file, kind } of governed) {
      if (kind === "create" && !existsSync(file)) state.claim("created", file);
      state.claim("edited", file);
    }
    return null;
  }
  const [first] = uncovered;
  const otherKind = uncovered.find(({ kind }) => kind !== first.kind);
  const more =
    uncovered.length > 1
      ? ` This patch edits ${uncovered.length} files in folders without a lookup: call it for the first, ` +
        `${otherKind ? `once more with ${lookupArguments(otherKind)}, ` : ""}and again for each other folder with what you change there.`
      : "";
  const missing = first.halfCovered
    ? `the lookup for the folder of ${first.rel} was for ${first.kind === "edit" ? "new files; rules for changing an existing file" : "existing files; rules for adding a new file"} were left out. `
    : `none was looked up for the folder of ${first.rel}. `;
  return (
    `This project keeps rules for writing code as recipes, and ${missing}` +
    `Call find_recipe(project: "<alias>", path: ${JSON.stringify(first.root)}, ` +
    `intent: "<what you change in this folder, not the whole task, in English, in your own words>", ${lookupArguments(first)}), ` +
    "go through every row and keep EVERY rule with a `when` line true of this edit, or none when no rule has one; " +
    "if a line depends on a fact you cannot find out, ask the user; then repeat the edit — " +
    `it will not be blocked again.${more}`
  );
}

/** Whether an MCP result reports a failure, through the harness's own wrapping. */
function failedResult(result) {
  const value = parsedJson(result);
  if (!isObject(value)) return false;
  return (
    Boolean(value.isError || value.is_error || value.error || value.success === false) || failedResult(value.output)
  );
}

const resultText = (result) => (typeof result === "string" ? result : (JSON.stringify(result) ?? ""));

/**
 * Kinds of change a find_recipe answer covers: the one it names as `appliedMode`, else both. The answer is searched as
 * text, since each harness wraps the tool's JSON in its own layers of JSON strings.
 */
function coveredKinds(result) {
  const applied = /\\*"appliedMode\\*"\s*:\s*\\*"(create|edit)\\*"/.exec(resultText(result))?.[1];
  return applied ? [applied] : CHANGE_KINDS;
}

/** Folder (or not yet existing path) a find_recipe call asked about, or null. */
function lookedUpPath(input, cwd) {
  const asked = text(input.relativePath);
  const from = text(Array.isArray(input.path) ? input.path[0] : input.path) ?? cwd;
  if (!asked || !from || (!isAbsolute(from) && !cwd)) return null;
  const base = canonicalPath(resolve(cwd ?? sep, from));
  const root = projectRootAbove(base) ?? base;
  const target = canonicalPath(resolve(root, asked));
  if (pathInside(root, target) === null) return null;
  const stat = statSync(target, { throwIfNoEntry: false });
  const isFile = stat ? stat.isFile() : extname(target) !== "" && !/[\\/]$/.test(asked);
  return isFile ? dirname(target) : target;
}

/** Whether the event says that the conversation lost the text of the rules looked up so far. */
const losesContext = (event, payload) =>
  event === "precompact" || (event === "sessionstart" && ["compact", "clear"].includes(payload.source));

/** Runs one hook event; returns the deny reason of an edit, else null. */
function runGate(harness, payload) {
  const event = eventOf(payload);
  const state = agentStateOf(harness, payload);
  if (state && losesContext(event, payload)) {
    state.clear("covered");
    state.clear("denied");
    return null;
  }
  const input = parsedJson(payload.tool_input);
  if (!state || !isObject(input)) return null;
  const cwd = text(payload.cwd) ?? text(payload.workspace_roots?.[0]);
  const tool = String(payload.tool_name ?? "");

  if (event === "pretooluse") {
    if (!EDIT_TOOLS[harness].has(tool)) return null;
    const files = editedFiles(harness, tool, input).map((edited) => gatedFile(edited, cwd));
    return denyReason(state, files.filter(Boolean));
  }
  if (event === "posttooluse" || event === "aftermcpexecution") {
    const bareTool = TEA_RAGS_SERVER.test(String(payload.mcp_server_name ?? "")) ? BARE_TOOL.exec(tool) : null;
    const named = (TEA_RAGS_TOOL.exec(tool) ?? bareTool)?.[1];
    const result = payload.result_json ?? payload.tool_response;
    if (!named || failedResult(result)) return null;
    if (named === "review_changes") {
      if (resultText(result).includes("recipeTriggers")) state.clear("edited");
      return null;
    }
    const folder = lookedUpPath(input, cwd);
    for (const kind of folder ? coveredKinds(result) : []) {
      if (!state.has(`covered-${kind}`, folder)) state.claim(`covered-${kind}`, folder);
    }
  }
  return null;
}

/** Prints the harness's answer; exit code 2 is the Codex deny. */
function answer(harness, event, reason) {
  if (harness === "cursor") {
    if (reason) {
      printJson({
        permission: "deny",
        user_message: "tea-rags: no recipe looked up for this folder yet",
        agent_message: reason,
      });
    } else printJson(["aftermcpexecution", "precompact"].includes(event) ? {} : { permission: "allow" });
  } else if (reason && harness === "codex") {
    process.stderr.write(`${reason}\n`);
    process.exitCode = 2;
  } else if (reason) {
    printJson({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: reason,
      },
    });
  }
}

const harness = harnessArgument();
let payload = null;
let reason = null;
try {
  payload = JSON.parse(readFileSync(0, "utf8"));
  reason = runGate(harness, payload);
} catch {
  // fail open: the edit proceeds
}
answer(harness, eventOf(payload), reason);
