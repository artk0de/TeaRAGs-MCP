// What the recipe hooks share: which files an edit writes, whether recipes govern them, and what one agent has done so far.
//
// State: $TEA_RAGS_HOOK_STATE_DIR (default: the plugin-data dir, else $TMPDIR/tea-rags-hooks), one directory
// `recipe-gate-<harness>-<session>[~<agent>]` of marker files `<kind>-<hash of a path>`, each holding its path. A marker
// is created with O_EXCL, so of two simultaneous hook processes one gets it. ≤ MAX_MARKERS per agent (past it: silent);
// directories idle for 7 days go when a new one is created.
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
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

const STATE_PREFIX = "recipe-gate-";
const MAX_MARKERS = 1024;
const IDLE_STATE_MS = 7 * 24 * 3600 * 1000;
const COLLECTIONS_FILE = join(".tea-rags", "collections.yml");
const PROSE_FILE = /\.(md|mdx|txt)$/i;
const CLAUDE_EDIT_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);
const CODEX_SHELL_TOOLS = new Set(["Bash", "shell", "exec_command"]);
/** Tools that write files, by harness. */
export const EDIT_TOOLS = {
  claude: CLAUDE_EDIT_TOOLS,
  zcode: CLAUDE_EDIT_TOOLS,
  qwen: new Set(["edit", "write_file", "notebook_edit"]),
  codex: new Set(["apply_patch", "Edit", "Write", ...CODEX_SHELL_TOOLS]),
  cursor: new Set(["Write"]),
};

export const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
export const text = (value) => (typeof value === "string" && value !== "" ? value : null);

/** `value` itself, or what its JSON text holds; null when it is neither an object nor JSON. */
export function parsedJson(value) {
  if (typeof value !== "string") return value ?? null;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

/** Real path of `path`, a not yet existing tail kept as written (macOS /var ↔ /private/var). */
export function canonicalPath(path) {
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
export function projectRootAbove(dir) {
  for (let at = dir; ; at = dirname(at)) {
    if (existsSync(join(at, COLLECTIONS_FILE))) return at;
    if (dirname(at) === at) return null;
  }
}

/** Whether the project's collections file declares a `type: recipes` collection — a line scan, no YAML parser. */
export function declaresRecipes(root) {
  let inCollections = false;
  for (const line of readFileSync(join(root, COLLECTIONS_FILE), "utf8").split(/\r?\n/)) {
    if (/^\s*(#|$)/.test(line)) continue;
    if (/^\S/.test(line)) inCollections = /^["']?collections["']?\s*:/.test(line);
    if (inCollections && /(?:^\s+|[{,]\s*)["']?type["']?\s*:\s*(["']?)recipes\1\s*(?:[,}#]|$)/.test(line)) return true;
  }
  return false;
}

/** Path of `path` below `root` (`""` = root itself), or null when it lies outside. */
export function pathInside(root, path) {
  const rel = relative(root, path);
  return rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel) ? null : rel;
}

/**
 * Files an edit writes, as `{ path, kind }` in the harness's own spelling; `kind` only where the edit states it, as a
 * Codex patch does. A patch: added, updated and move-target files; a Codex shell command counts only when it carries one.
 */
export function editedFiles(harness, tool, input) {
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
export function gatedFile({ path, kind }, cwd) {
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
export class GateState {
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
      writeFileSync(this.#marker(kind, path), path, { flag: "wx" });
      return true;
    } catch (error) {
      if (error?.code === "EEXIST") return false;
      throw error;
    }
  }

  /** The paths marked with `kind`. */
  paths(kind) {
    return this.#files(kind).map((file) => readFileSync(file, "utf8"));
  }

  /** Forgets every marker of `kind`. */
  clear(kind) {
    for (const file of this.#files(kind)) rmSync(file, { force: true });
  }

  #files(kind) {
    if (!existsSync(this.dir)) return [];
    return readdirSync(this.dir)
      .filter((name) => name.startsWith(`${kind}-`))
      .map((name) => join(this.dir, name));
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

/** The agent a hook payload speaks for, or null without a session id. */
export function agentStateOf(harness, payload) {
  const session = text(payload.session_id) ?? text(payload.conversation_id);
  const stateDir =
    process.env.TEA_RAGS_HOOK_STATE_DIR ||
    process.env.CLAUDE_PLUGIN_DATA ||
    process.env.PLUGIN_DATA ||
    join(process.env.TMPDIR || "/tmp", "tea-rags-hooks");
  return session ? new GateState(stateDir, harness, session, text(payload.agent_id)) : null;
}

/** The hook event in lower case; harnesses spell it differently. */
export const eventOf = (payload) => String(payload?.hook_event_name ?? "").toLowerCase();

/** `--harness <name>` of the command line; an unknown name reads as claude. */
export function harnessArgument() {
  const flag = process.argv.indexOf("--harness");
  return flag >= 0 && Object.hasOwn(EDIT_TOOLS, process.argv[flag + 1]) ? process.argv[flag + 1] : "claude";
}

export const printJson = (value) => process.stdout.write(`${JSON.stringify(value)}\n`);
