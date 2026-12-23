#!/usr/bin/env node
// Recipe gate hook (Claude Code, Codex, Cursor, ZCode, Qwen Code): the first edit an agent makes in a
// folder it never looked recipes up for is denied ONCE, with the find_recipe call to make. A recipe is a
// project rule under `recipes/`; nothing but this hook reminds an agent that a rule may govern its edit.
//
// Events (all on this one script, `--harness claude|codex|cursor|zcode|qwen`, default claude):
//   before an edit    → deny when no folder from the file up to the project root is covered and the
//                       file's own folder was not denied yet. The repeated edit passes, call or no call.
//   find_recipe ran   → its relativePath folder is covered, with everything below. No relativePath, or a
//                       failed call → nothing.
//   kind of change    → `create` = the target does not exist yet (or this agent created it), else `edit`.
//                       An answer with `appliedMode` withheld rules for the other kind, so it covers only
//                       its own; the other kind in that folder is denied once more. Without it: both.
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
// State: $TEA_RAGS_HOOK_STATE_DIR (default: the plugin-data dir, else $TMPDIR/tea-rags-hooks), one
// directory `recipe-gate-<harness>-<session>[~<agent>]` of empty marker files: `covered-<kind>-<hash>`,
// `denied[-<kind>]-<hash>`, `created-<hash>`. A marker is created with O_EXCL, so of two simultaneous hook processes one denies.
// ≤ MAX_MARKERS per agent (past it: silent); directories idle for 7 days go when a new one is created.
//
// Fail open, always: unreadable input, no session id, unwritable state — the edit proceeds.
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";

const STATE_PREFIX = "recipe-gate-";
const CHANGE_KINDS = ["create", "edit"];
const MAX_MARKERS = 1024;
const IDLE_STATE_MS = 7 * 24 * 3600 * 1000;
const COLLECTIONS_FILE = join(".tea-rags", "collections.yml");
const PROSE_FILE = /\.(md|mdx|txt)$/i;
const CLAUDE_EDIT_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);
const CODEX_SHELL_TOOLS = new Set(["Bash", "shell", "exec_command"]);
const EDIT_TOOLS = {
  claude: CLAUDE_EDIT_TOOLS,
  zcode: CLAUDE_EDIT_TOOLS,
  qwen: new Set(["edit", "write_file", "notebook_edit"]),
  codex: new Set(["apply_patch", "Edit", "Write", ...CODEX_SHELL_TOOLS]),
  cursor: new Set(["Write"]),
};
// `mcp__tea-rags__`, Codex code mode's `mcp__tea_rags__`, ZCode's display spelling, a plugin prefix.
const FIND_RECIPE_TOOL = /^mcp__.*tea[-_]?rags.*__find_recipe$/i;
const TEA_RAGS_SERVER = /tea[-_]?rags/i;

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const text = (value) => (typeof value === "string" && value !== "" ? value : null);

/** `value` itself, or what its JSON text holds; null when it is neither an object nor JSON. */
function parsedJson(value) {
  if (typeof value !== "string") return value ?? null;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

/** Real path of `path`, a not yet existing tail kept as written (macOS /var ↔ /private/var). */
function canonicalPath(path) {
  const tail = [];
  for (let head = path; ; head = dirname(head)) {
    try {
      return join(realpathSync.native(head), ...tail);
    } catch {
      if (dirname(head) === head) return path;
      tail.unshift(basename(head));
    }
  }
}

/** The nearest folder at or above `dir` holding `.tea-rags/collections.yml`, or null. */
function projectRootAbove(dir) {
  for (let at = dir; ; at = dirname(at)) {
    if (existsSync(join(at, COLLECTIONS_FILE))) return at;
    if (dirname(at) === at) return null;
  }
}

/** Whether the project's collections file declares a `type: recipes` collection — a line scan, no YAML parser. */
function declaresRecipes(root) {
  let inCollections = false;
  for (const line of readFileSync(join(root, COLLECTIONS_FILE), "utf8").split(/\r?\n/)) {
    if (/^\s*(#|$)/.test(line)) continue;
    if (/^\S/.test(line)) inCollections = /^["']?collections["']?\s*:/.test(line);
    if (inCollections && /(?:^\s+|[{,]\s*)["']?type["']?\s*:\s*(["']?)recipes\1\s*(?:[,}#]|$)/.test(line)) return true;
  }
  return false;
}

/** Path of `path` below `root` (`""` = root itself), or null when it lies outside. */
function pathInside(root, path) {
  const rel = relative(root, path);
  return rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel) ? null : rel;
}

/**
 * Files an edit writes, as `{ path, kind }` in the harness's own spelling; `kind` only where the edit states it, as a
 * Codex patch does. A patch: added, updated and move-target files; a Codex shell command counts only when it carries one.
 */
function editedFiles(harness, tool, input) {
  if (harness !== "codex") {
    const path = text(input.file_path) ?? text(input.absolute_path) ?? text(input.notebook_path);
    return path ? [{ path }] : [];
  }
  const raw = input.command ?? input.patch ?? input.input;
  const patch = Array.isArray(raw) ? raw.join("\n") : text(raw);
  if (CODEX_SHELL_TOOLS.has(tool) && !/^\*\*\* Begin Patch\s*$/m.test(patch ?? "")) return [];
  if (!patch) return text(input.file_path) ? [{ path: input.file_path }] : [];
  return [...patch.matchAll(/^\*\*\* (Add File|Update File|Move to): (.+?)\s*$/gm)].map(([, action, path]) => ({
    path,
    kind: action === "Add File" ? "create" : "edit",
  }));
}

/** `{ file, root, rel, kind }` when recipes may govern the file, else null. */
function gatedFile({ path, kind }, cwd) {
  if (PROSE_FILE.test(path) || (!isAbsolute(path) && !cwd)) return null;
  const file = canonicalPath(resolve(cwd ?? sep, path));
  const root = projectRootAbove(dirname(file));
  if (!root) return null;
  const rel = pathInside(root, file);
  if (!rel) return null;
  const segments = rel.split(sep);
  if (segments[0] === "recipes" || segments.includes(".git") || segments.includes("node_modules")) return null;
  return { file, root, rel, kind: kind ?? (existsSync(file) ? "edit" : "create") };
}

/** Marker files of one agent in one session. */
class GateState {
  constructor(stateDir, harness, session, agent) {
    const safe = (id) => id.replace(/[^A-Za-z0-9_.-]/g, "_");
    this.stateDir = stateDir;
    this.dir = join(stateDir, `${STATE_PREFIX}${harness}-${safe(session)}${agent ? `~${safe(agent)}` : ""}`);
  }

  #marker(kind, path) {
    return join(this.dir, `${kind}-${createHash("sha1").update(path).digest("hex")}`);
  }

  has(kind, path) {
    return existsSync(this.#marker(kind, path));
  }

  /** Creates the marker; false when it exists already or the agent's marker cap is reached. Throws when unwritable. */
  claim(kind, path) {
    if (!existsSync(this.dir)) {
      mkdirSync(this.dir, { recursive: true });
      this.#pruneIdle();
    }
    if (readdirSync(this.dir).length >= MAX_MARKERS) return false;
    try {
      writeFileSync(this.#marker(kind, path), "", { flag: "wx" });
      return true;
    } catch (error) {
      if (error?.code === "EEXIST") return false;
      throw error;
    }
  }

  #pruneIdle() {
    for (const name of readdirSync(this.stateDir)) {
      if (!name.startsWith(STATE_PREFIX)) continue;
      const dir = join(this.stateDir, name);
      try {
        if (Date.now() - statSync(dir).mtimeMs > IDLE_STATE_MS) rmSync(dir, { recursive: true, force: true });
      } catch {
        // another session pruned it first
      }
    }
  }
}

/** Whether a folder looked up for `kind` holds `file`: the file's own path, its folder, or one above up to `root`. */
function isCovered(state, { file, root }, kind) {
  for (let at = file; ; at = dirname(at)) {
    if (state.has(`covered-${kind}`, at)) return true;
    if (at === root || dirname(at) === at) return false;
  }
}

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
    for (const { file, kind } of governed) if (kind === "create" && !existsSync(file)) state.claim("created", file);
    return null;
  }
  const [first] = uncovered;
  const otherKind = uncovered.find(({ kind }) => kind !== first.kind);
  const more =
    uncovered.length > 1
      ? ` This patch edits ${uncovered.length} files in folders without a lookup: call it for the first, ` +
        `${otherKind ? `once more with ${lookupArguments(otherKind)}, ` : ""}and again for a file another rule may govern.`
      : "";
  const missing = first.halfCovered
    ? `the lookup for the folder of ${first.rel} was for ${first.kind === "edit" ? "new files; rules for changing an existing file" : "existing files; rules for adding a new file"} were left out. `
    : `none was looked up for the folder of ${first.rel}. `;
  return (
    `This project keeps rules for writing code as recipes, and ${missing}` +
    `Call find_recipe(project: "<alias>", path: ${JSON.stringify(first.root)}, ` +
    `intent: "<the task, in English, in your own words>", ${lookupArguments(first)}), ` +
    "keep the ONE rule that governs this edit, or none when none does, then repeat the edit — " +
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

/**
 * Kinds of change a find_recipe answer covers: the one it names as `appliedMode`, else both. The answer is searched as
 * text, since each harness wraps the tool's JSON in its own layers of JSON strings.
 */
function coveredKinds(result) {
  const answer = typeof result === "string" ? result : (JSON.stringify(result) ?? "");
  const applied = /\\*"appliedMode\\*"\s*:\s*\\*"(create|edit)\\*"/.exec(answer)?.[1];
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

/** Runs one hook event; returns the deny reason of an edit, else null. */
function runGate(harness, payload, stateDir) {
  const event = String(payload.hook_event_name ?? "").toLowerCase();
  const session = text(payload.session_id) ?? text(payload.conversation_id);
  const input = parsedJson(payload.tool_input);
  if (!session || !isObject(input)) return null;
  const state = new GateState(stateDir, harness, session, text(payload.agent_id));
  const cwd = text(payload.cwd) ?? text(payload.workspace_roots?.[0]);
  const tool = String(payload.tool_name ?? "");

  if (event === "pretooluse") {
    if (!EDIT_TOOLS[harness].has(tool)) return null;
    const files = editedFiles(harness, tool, input).map((edited) => gatedFile(edited, cwd));
    return denyReason(state, files.filter(Boolean));
  }
  if (event === "posttooluse" || event === "aftermcpexecution") {
    const named =
      FIND_RECIPE_TOOL.test(tool) ||
      (/^(MCP:)?find_recipe$/.test(tool) && TEA_RAGS_SERVER.test(String(payload.mcp_server_name ?? "")));
    const result = payload.result_json ?? payload.tool_response;
    if (!named || failedResult(result)) return null;
    const folder = lookedUpPath(input, cwd);
    for (const kind of folder ? coveredKinds(result) : []) {
      if (!state.has(`covered-${kind}`, folder)) state.claim(`covered-${kind}`, folder);
    }
  }
  return null;
}

/** Prints the harness's answer; exit code 2 is the Codex deny. */
function answer(harness, event, reason) {
  const print = (value) => process.stdout.write(`${JSON.stringify(value)}\n`);
  if (harness === "cursor") {
    if (reason) {
      print({
        permission: "deny",
        user_message: "tea-rags: no recipe looked up for this folder yet",
        agent_message: reason,
      });
    } else print(event === "aftermcpexecution" ? {} : { permission: "allow" });
  } else if (reason && harness === "codex") {
    process.stderr.write(`${reason}\n`);
    process.exitCode = 2;
  } else if (reason) {
    print({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: reason,
      },
    });
  }
}

const flag = process.argv.indexOf("--harness");
const harness = flag >= 0 && Object.hasOwn(EDIT_TOOLS, process.argv[flag + 1]) ? process.argv[flag + 1] : "claude";
let payload = null;
let reason = null;
try {
  payload = JSON.parse(readFileSync(0, "utf8"));
  const stateDir =
    process.env.TEA_RAGS_HOOK_STATE_DIR ||
    process.env.CLAUDE_PLUGIN_DATA ||
    process.env.PLUGIN_DATA ||
    join(process.env.TMPDIR || "/tmp", "tea-rags-hooks");
  reason = runGate(harness, payload, stateDir);
} catch {
  // fail open: the edit proceeds
}
answer(harness, String(payload?.hook_event_name ?? "").toLowerCase(), reason);
