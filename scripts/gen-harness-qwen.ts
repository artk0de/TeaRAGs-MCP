/**
 * Qwen Code extension generator: `plugins/<name>/` (Claude Code dialect) →
 * `harness/qwen/<name>/`, one Qwen Code extension per package
 * (`qwen-extension.json` + `skills/` + `hooks/hooks.json` + the scripts the
 * hooks run). Qwen Code's hook protocol is Claude-shaped (`hookEventName`,
 * `hookSpecificOutput.additionalContext`, `permissionDecision: "deny"`,
 * `updatedInput`). It HAS `SubagentStart`, but the foreground `agent`-tool
 * flow drops its `additionalContext` (0.30.0 sets `hook_context` on the
 * subagent's context state and `subagent.execute` never reads it — verified
 * live 2026-12-15), so the subagent search block and the dinopowers routing
 * table ride the ZCode channel instead: `PreToolUse(agent|task)` +
 * `updatedInput`, pooled through a per-dispatch `$TMPDIR` tray because both
 * plugins rewrite the same dispatch and one event's hooks run concurrently.
 *
 * Dialect deltas from the Claude sources (verified against the qwen-code
 * 0.30.0 bundle, ToolNames + hook runner):
 * - tool names: `default code search tool` → `grep_search tool` (a tool call,
 *   no shell quoting traps, so no note and no folded literals),
 *   `default code read tool` → `read_file tool`; `Bash`/`Read`/`Grep` in
 *   matchers → `run_shell_command`/`read_file`/`grep_search`.
 * - skills are invoked by QUALIFIED name (`skill: "<extension>:<skill>"`): a
 *   bare name fails on qwen-code 0.30.0 headless with linked extensions
 *   (`Skill "bug-hunt" not found`; the listing shows `tea-rags:bug-hunt`,
 *   `dinopowers:dino-brainstorming`, `tea-rags-setup:install`), so a
 *   `tea-rags:<s>` mention stays qualified and the dinopowers package renders
 *   wrapper mentions as `dinopowers:dino-<s>` through its own dialect.
 * - `ReadMcpResourceTool` → `read_mcp_resource` (Qwen ships it); there is no
 *   model-side resource LIST tool, and the sources name none, so the listing
 *   role maps to the same reader.
 * - `$CLAUDE_PROJECT_DIR` → `$PWD`; `${CLAUDE_PLUGIN_ROOT}` is substituted in
 *   file-based hook commands by Qwen Code itself — kept as the plugin root var.
 * - MCP tools keep `mcp__<server>__<tool>` with hyphens surviving the server-name
 *   normalization (`[^A-Za-z0-9_-]` → `_`): `mcp__tea-rags__find_symbol`.
 */

import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { hookContext, renderDinopowersSkills, ROUTING_HOOKS, wrapperNames } from "./harness/dinopowers.js";
import {
  DINOPOWERS_NAME,
  DINOPOWERS_SRC,
  DISPLAY_NAMES,
  formatPackage,
  internalDescription,
  json,
  linkedPluginFiles,
  PLUGIN_NAME,
  PLUGIN_SRC,
  readManifest,
  readSkills,
  RECIPE_ANSWER_TOOL_MATCHER,
  RECIPE_CHECK_TIMEOUT,
  recipeHookCommand,
  RECIPES_NAME,
  RECIPES_SRC,
  selectSkills,
  SETUP_NAME,
  SETUP_SRC,
  SHARED_HOOK_SCRIPTS,
  TURN_ROUTING_SOURCE,
  walk,
  writePackage,
} from "./harness/package.js";
import { recipeSkillMentions, renderSkillPackage, type SkillPackageDialect } from "./harness/skill-package.js";
import {
  extractInjectionBlock,
  parseFrontmatter,
  toHarnessSkill,
  toHarnessText,
  WRAPPER_PREFIX,
  type HarnessDialect,
  type SkillOptions,
} from "./harness/transform.js";

/** Package root, relative to the repository root; each `<name>/` folder links as its own extension. */
export const QWEN_HARNESS_DIR = "harness/qwen";

/** What reading, searching and reviewing code takes: declared up front; the rest of the server stays on demand. */
const QWEN_DIRECT_TOOLS = [
  "find_symbol",
  "semantic_search",
  "hybrid_search",
  "get_callers",
  "get_callees",
  "find_similar",
  "review_changes",
];

/**
 * Hook events Qwen Code supports (qwen-code 0.30.0 bundle: the quoted event
 * keys of the hook runner). `SubagentStart` fires per subagent and its
 * `additionalContext` lands in the subagent's context state — but the
 * foreground `agent`-tool flow never consumes it (see the dispatch-channel
 * note above), so the harness does not register it.
 */
export const QWEN_HOOK_EVENTS = [
  "SessionStart",
  "UserPromptSubmit",
  "PreToolUse",
  "PermissionRequest",
  "PostToolUse",
  "PostToolUseFailure",
  "Stop",
  "SubagentStart",
  "PreCompact",
  "SessionEnd",
] as const;

/** Qwen Code substitutes `${CLAUDE_PLUGIN_ROOT}` in file-based hook commands (the `${extensionPath}` alias). */
const PLUGIN_ROOT_VAR = `\${CLAUDE_PLUGIN_ROOT}`;

/**
 * Qwen Code's dialect of the shared prose. The Skill tool exists (`skill`,
 * invoked by the qualified `<extension>:<skill>` name the session lists skills
 * under), `read_mcp_resource` reads MCP resources, and the built-in tools are
 * snake_case: `grep_search` (text search), `read_file` (file reader),
 * `run_shell_command` (shell). A tool-call search channel needs no shell-quoting
 * note and no folded literal.
 */
const QWEN_DIALECT: HarnessDialect = {
  skillMention: (name, plugin = PLUGIN_NAME) => `${plugin}:${name}`,
  pluginRootVar: PLUGIN_ROOT_VAR,
  projectDirVar: "$PWD",
  readResourceTool: "read_mcp_resource",
  listResourcesTool: "read_mcp_resource",
  codeSearchTool: "grep_search tool",
  codeReadTool: "read_file tool",
};

function qwenText(md: string, skillNames: ReadonlySet<string>, wrappers = false): string {
  return toHarnessText(md, QWEN_DIALECT, skillNames, wrappers);
}

/** A Claude Code SKILL.md in Qwen Code's dialect: qualified `tea-rags:` skill mentions, grep_search/read_file roles. */
export function toQwenSkill(md: string, options: SkillOptions): string {
  return toHarnessSkill(md, QWEN_DIALECT, options);
}

/**
 * The dinopowers package's own dialect: `wrapperMentions` and the mention fold run
 * every name through ONE `skillMention`, but the package's prose names three
 * different plugins' skills — the wrappers (`dino-<s>`, listed `dinopowers:dino-<s>`),
 * the tea-rags skills the routing table points at (`tea-rags:<s>`), and the wrapped
 * superpowers skills (`superpowers:<s>`). A flat `dinopowers:${"<name>"}` would mint
 * nonexistent `dinopowers:data-driven-generation` and `dinopowers:<superpowers-s>`
 * names — the ZCode lesson that split out `ZCODE_WRAPPER_DIALECT` (there, bare names
 * are how ZCode lists skills; Qwen Code lists every extension skill qualified).
 */
function qwenWrapperDialect(teaRagsSkills: ReadonlySet<string>): HarnessDialect {
  return {
    ...QWEN_DIALECT,
    skillMention: (name, plugin) => {
      if (plugin) return `${plugin}:${name}`;
      if (name.startsWith(WRAPPER_PREFIX)) return `dinopowers:${name}`;
      return teaRagsSkills.has(name) ? `tea-rags:${name}` : `superpowers:${name}`;
    },
  };
}

/**
 * Qwen Code parses hook stdout as structured JSON (`hookSpecificOutput`), so
 * every prose payload rides `hookSpecificOutput.additionalContext` — the
 * Claude plugin's plain-text SessionStart output would be dropped. Wraps
 * `<command>`'s stdout for `<event>`.
 */
function contextHookScript(event: (typeof QWEN_HOOK_EVENTS)[number], description: string, command: string): string {
  return `#!/bin/bash
# Qwen Code ${event} hook — generated by scripts/gen-harness-qwen.ts, do not edit.
# ${description}
# Qwen Code reads hook stdout as JSON, so the payload rides
# hookSpecificOutput.additionalContext. Nothing here fails the hook.

cat > /dev/null
ROOT="\${CLAUDE_PLUGIN_ROOT:-$(cd "$(dirname "\${BASH_SOURCE[0]}")/.." && pwd)}"
CONTEXT=$(${command} 2>/dev/null)
if [ -z "$CONTEXT" ]; then
  exit 0
fi

jq -n --arg context "$CONTEXT" '{
  hookSpecificOutput: {
    hookEventName: "${event}",
    additionalContext: $context
  }
}'
exit 0
`;
}

/** SessionStart: the core rules (Claude plugin's `inject-rules.sh`, shipped verbatim) as context. */
const SESSION_RULES_SCRIPT = contextHookScript(
  "SessionStart",
  "The tea-rags core rules (scripts/inject-rules.sh --part 1 --parts 1) as additionalContext.",
  `bash "$ROOT/scripts/inject-rules.sh" --part 1 --parts 1`,
);

/**
 * SessionStart: the prime digest plus the stale-build warning of `check-build-fresh.sh`
 * (the Claude plugin's script, shipped verbatim), one additionalContext payload.
 */
const SESSION_DIGEST_SCRIPT = `#!/bin/bash
# Qwen Code SessionStart hook — generated by scripts/gen-harness-qwen.ts, do not edit.
# Hands \`tea-rags prime --agent <project>\` plus the stale-build warning of
# scripts/check-build-fresh.sh to the main session as additionalContext. A missing
# CLI or empty digest emits nothing. Nothing here fails the hook.

cat > /dev/null
ROOT="\${CLAUDE_PLUGIN_ROOT:-$(cd "$(dirname "\${BASH_SOURCE[0]}")/.." && pwd)}"
PROJECT="\${CLAUDE_PROJECT_DIR:-$PWD}"
DIGEST=""
if command -v tea-rags >/dev/null 2>&1; then
  DIGEST=$(tea-rags prime --agent "$PROJECT" 2>/dev/null)
fi
CONTEXT="$DIGEST"
if [ -n "$DIGEST" ] && [ -f "$ROOT/scripts/check-build-fresh.sh" ]; then
  WARNING=$(bash "$ROOT/scripts/check-build-fresh.sh" 2>/dev/null)
  if [ -n "$WARNING" ]; then
    CONTEXT="$CONTEXT

$WARNING"
  fi
fi
if [ -z "$CONTEXT" ]; then
  exit 0
fi

jq -n --arg context "$CONTEXT" '{
  hookSpecificOutput: {
    hookEventName: "SessionStart",
    additionalContext: $context
  }
}'
exit 0
`;

/**
 * The subagent-dispatch channel. Qwen Code HAS SubagentStart and injects its
 * `additionalContext` into the subagent's context state — but the foreground
 * `agent`-tool flow (runSubagentWithHooks, qwen-code 0.30.0) sets
 * `hook_context` and never reads it: `subagent.execute` consumes only
 * `task_prompt`, so the block is silently dropped there (verified live
 * 2026-12-15: both SubagentStart hooks "succeeded", the subagent transcript's
 * task prompt carried neither block). PreToolUse(agent) + `updatedInput` is
 * the reliable channel — the bridge resolves `tool_call` → the target tool
 * before hooks fire (`tool_name: "agent"`, `tool_input.prompt`,
 * `tool_use_id` all present), and the merged PreToolUse output adopts the
 * last valid `updatedInput` verbatim (mergeWithOrLogic, no pooling).
 *
 * tea-rags and dinopowers both rewrite the same dispatch and one event's
 * hooks run concurrently, so fragments pool in a per-dispatch tray under
 * $TMPDIR keyed by `tool_use_id`, guarded by a mkdir lock: every hook
 * appends its fragment, waits a beat, then re-reads the tray — whichever
 * `updatedInput` wins carries all fragments. The tea-rags copy prepends the
 * project alias line (resolved from the hook stdin's `cwd`;
 * `CLAUDE_PROJECT_DIR` is never set under Qwen Code) above
 * `subagent-block.txt`; the dinopowers copy prepends `wrapper-routing.txt`.
 */
function agentDispatchHookScript(fragmentFile: string, withAlias: boolean, description: string): string {
  const aliasBlock = withAlias
    ? `
CWD=$(printf '%s' "$INPUT" | jq -r '.cwd // empty' 2>/dev/null)
CWD="\${CWD:-$PWD}"
if command -v tea-rags >/dev/null 2>&1; then
  ALIAS=$(tea-rags project exist --path "$CWD" --repository --print-name 2>/dev/null | head -n 1)
  if [ -n "$ALIAS" ]; then
    FRAGMENT="tea-rags project alias for this repository: \\\`\${ALIAS}\\\` — pass project=\\"\${ALIAS}\\" together with path=<your working directory> on every tea-rags call.
\${FRAGMENT}"
  fi
fi`
    : "";
  return `#!/bin/bash
# Qwen Code PreToolUse hook (agent dispatch) — generated by scripts/gen-harness-qwen.ts, do not edit.
# ${description}
#
# The tray pools the fragments of every dispatch hook of one event (they run
# concurrently and only the last valid updatedInput survives the merge); the
# re-read after the beat makes whichever output wins carry all fragments.
# Never fails the tool: any error path exits 0 with no output (the call
# proceeds unchanged).

INPUT=$(cat)
TOOL=$(printf '%s' "$INPUT" | jq -r '.tool_name // empty' 2>/dev/null)
case "$TOOL" in agent|task) ;; *) exit 0 ;; esac
PROMPT=$(printf '%s' "$INPUT" | jq -r '.tool_input.prompt // empty' 2>/dev/null)
[ -n "$PROMPT" ] || exit 0
USE_ID=$(printf '%s' "$INPUT" | jq -r '.tool_use_id // .tool_call_id // "anon"' 2>/dev/null)

ROOT="\${CLAUDE_PLUGIN_ROOT:-$(cd "$(dirname "\${BASH_SOURCE[0]}")/.." && pwd)}"
FRAGMENT=$(cat "$ROOT/scripts/${fragmentFile}" 2>/dev/null)
[ -n "$FRAGMENT" ] || exit 0${aliasBlock}

TRAY_DIR="\${TMPDIR:-/tmp}/qwen-agent-dispatch-tray"
mkdir -p "$TRAY_DIR" 2>/dev/null
TRAY="$TRAY_DIR/$USE_ID"
LOCK="$TRAY.lock"
locks=0
while ! mkdir "$LOCK" 2>/dev/null; do
  locks=$((locks + 1))
  [ "$locks" -gt 40 ] && break
  sleep 0.05
done
if [ -d "$LOCK" ]; then
  printf '%s\\n' "$FRAGMENT" >> "$TRAY" 2>/dev/null
  rmdir "$LOCK" 2>/dev/null
fi
sleep 0.3
POOL=$(cat "$TRAY" 2>/dev/null)
[ -n "$POOL" ] || POOL="$FRAGMENT"

UPDATED=$(printf '%s' "$INPUT" | jq -c --arg prompt "$(printf '%s\\n\\n%s' "$POOL" "$PROMPT")" '.tool_input + {prompt: $prompt}' 2>/dev/null)
if [ -z "$UPDATED" ]; then
  exit 0
fi
jq -n --argjson updated "$UPDATED" '{
  hookSpecificOutput: {
    hookEventName: "PreToolUse",
    updatedInput: $updated
  }
}'
exit 0
`;
}

const SUBAGENT_CONTEXT_SCRIPT = agentDispatchHookScript(
  "subagent-block.txt",
  true,
  "Prepends the tea-rags subagent search block (alias line + subagent-block.txt) to the dispatched subagent's prompt through updatedInput, so it uses mcp__tea-rags__* tools instead of built-in grep_search/run_shell_command text search.",
);

/**
 * PostToolUse(run_shell_command): the Claude plugin's worktree-clone cleanup,
 * run for its side effect with stdout discarded — the cleanup has nothing to
 * say to the model.
 */
const CLEANUP_SCRIPT = `#!/bin/bash
# Qwen Code PostToolUse hook (run_shell_command) — generated by scripts/gen-harness-qwen.ts, do not edit.
# Drops tea-rags worktree clones whose worktree is gone after a git worktree
# teardown, through cleanup-worktree-clone.sh (the Claude plugin's script,
# shipped verbatim). Never fails the tool.

cat > /dev/null
ROOT="\${CLAUDE_PLUGIN_ROOT:-$(cd "$(dirname "\${BASH_SOURCE[0]}")/.." && pwd)}"
if command -v tea-rags >/dev/null 2>&1 && [ -f "$ROOT/scripts/cleanup-worktree-clone.sh" ]; then
  PATH="$(dirname "$(command -v tea-rags)"):$PATH" bash "$ROOT/scripts/cleanup-worktree-clone.sh" >/dev/null 2>&1
fi
exit 0
`;

/** The shared reread ledger (Node script) — Qwen payloads are Claude-shaped; the ledger maps qwen→claude. */
const LEDGER_COMMAND = `node "${PLUGIN_ROOT_VAR}/scripts/reread-ledger.mjs" --harness qwen`;

/**
 * Codex/Cursor wire the tea-rags MCP tools under a bare name; Qwen Code keeps
 * the Claude Code `mcp__<server>__<tool>` naming (the server name survives the
 * normalization, hyphens are legal), so matchers spell the hyphen and the
 * underscore both.
 */
const TEA_RAGS_MCP_TOOL_MATCHER = "^mcp__.*[Tt][Ee][Aa][-_]?[Rr][Aa][Gg][Ss].*__";

interface HookSpec {
  command: string;
  timeout: number;
  statusMessage: string;
}

function hookEntry(matcher: string | undefined, hooks: HookSpec[]) {
  return { ...(matcher === undefined ? {} : { matcher }), hooks: hooks.map((h) => ({ type: "command", ...h })) };
}

/** `dinopowers/**`: wrappers as `dino-<s>`, the routing tables at SessionStart and agent dispatch. */
function renderQwenDinopowers(root: string, teaRagsSkills: ReadonlySet<string>) {
  const pluginRoot = join(root, DINOPOWERS_SRC);
  const manifest = readManifest(pluginRoot);
  const mentionable = new Set([...teaRagsSkills, ...wrapperNames(root)]);
  const wrapperDialect = qwenWrapperDialect(teaRagsSkills);
  const toWrapperSkill = (md: string, options: SkillOptions): string => toHarnessSkill(md, wrapperDialect, options);
  const wrapperText = (md: string, skillNames: ReadonlySet<string>, wrappers = false): string =>
    toHarnessText(md, wrapperDialect, skillNames, wrappers);
  const { files, skills } = renderDinopowersSkills(root, { skill: toWrapperSkill, text: wrapperText }, mentionable);
  for (const hook of Object.values(ROUTING_HOOKS)) {
    const context = wrapperText(hookContext(root, hook.script, hook.variable), mentionable, true);
    files.set(`${DINOPOWERS_NAME}/scripts/${hook.text}`, `${context}\n`);
  }
  files.set(
    `${DINOPOWERS_NAME}/scripts/main-session-routing.sh`,
    contextHookScript(
      "SessionStart",
      "The dinopowers wrapper routing table (scripts/main-session-routing.txt) as additionalContext.",
      `cat "$ROOT/scripts/main-session-routing.txt"`,
    ),
  );
  files.set(
    `${DINOPOWERS_NAME}/scripts/wrapper-routing-agent.sh`,
    agentDispatchHookScript(
      "wrapper-routing.txt",
      false,
      "Prepends the dinopowers wrapper routing table (wrapper-routing.txt) to the dispatched subagent's prompt through updatedInput — the same tray the tea-rags subagent-context hook pools into.",
    ),
  );
  files.set(
    `${DINOPOWERS_NAME}/hooks/hooks.json`,
    json({
      description: "Dinopowers workflow routing for the main session and subagent dispatches",
      hooks: {
        SessionStart: [
          hookEntry(undefined, [
            {
              command: `bash "${PLUGIN_ROOT_VAR}/scripts/main-session-routing.sh"`,
              timeout: 10,
              statusMessage: "Dinopowers: load workflow routing",
            },
          ]),
        ],
        PreToolUse: [
          hookEntry("^(agent|task)$", [
            {
              command: `bash "${PLUGIN_ROOT_VAR}/scripts/wrapper-routing-agent.sh"`,
              timeout: 10,
              statusMessage: "Dinopowers: route this subagent dispatch",
            },
          ]),
        ],
      },
    }),
  );
  files.set(
    `${DINOPOWERS_NAME}/qwen-extension.json`,
    json({
      name: DINOPOWERS_NAME,
      displayName: "Dinopowers",
      version: manifest.version,
      description: manifest.description,
    }),
  );
  return { version: manifest.version, files, skills };
}

/** `tea-rags-setup/**`, `tea-rags-recipes/**`: skills plus Node scripts, no MCP; recipes adds its hooks. */
function renderQwenSkillPackages(root: string, teaRagsSkills: ReadonlySet<string>): Map<string, string> {
  const dialect: SkillPackageDialect = { skill: toQwenSkill, text: qwenText };
  const render = (name: string, hooks?: Record<string, unknown>): Map<string, string> =>
    renderSkillPackage(
      root,
      name,
      {
        dialect,
        manifestPath: "qwen-extension.json",
        manifest: ({ version, description }) => ({ name, displayName: DISPLAY_NAMES[name], version, description }),
        hooks,
      },
      teaRagsSkills,
    );
  const gate = (statusMessage: string): HookSpec[] => [
    { command: recipeHookCommand("recipe-gate", PLUGIN_ROOT_VAR, "qwen"), timeout: 5, statusMessage },
  ];
  const check: HookSpec[] = [
    {
      command: recipeHookCommand("recipe-check", PLUGIN_ROOT_VAR, "qwen"),
      timeout: RECIPE_CHECK_TIMEOUT,
      statusMessage: "TeaRAGs Recipes: check the edits against the recipes",
    },
  ];
  return new Map([
    ...render(SETUP_NAME),
    ...render(RECIPES_NAME, {
      description: "Recipe lookup before the first edit in a folder, broken recipes shown at the end of a turn",
      hooks: {
        PreToolUse: [hookEntry("^(edit|write_file|notebook_edit)$", gate("TeaRAGs Recipes: check the recipe lookup"))],
        PostToolUse: [hookEntry(RECIPE_ANSWER_TOOL_MATCHER, gate("TeaRAGs Recipes: remember the answer"))],
        Stop: [hookEntry(undefined, check)],
        SubagentStop: [hookEntry(undefined, check)],
      },
    }),
  ]);
}

function readme(version: string, hasCore: boolean, dinopowersVersion: string): string {
  const core = hasCore
    ? "- `tea-rags/scripts/session-rules.sh` — SessionStart: `rules/core.md` (through `inject-rules.sh`) as `additionalContext`."
    : "- `rules/core.md` does not exist yet: `session-rules.sh` emits nothing until it lands.";
  return `# tea-rags for Qwen Code

GENERATED by \`scripts/gen-harness-qwen.ts\` from \`plugins/tea-rags/\` and \`plugins/dinopowers/\` — do not edit.
tea-rags ${version}, dinopowers ${dinopowersVersion}.

Rendered from \`plugins/**/skills/**\`, \`plugins/tea-rags/rules/core.md\` and the plugin version. Try an edit
locally with \`npm run gen:harness-qwen\`; the release regenerates this package and commits it.

## Layout

Each \`<name>/\` folder is ONE Qwen Code extension (\`qwen-extension.json\` at its root); link or install
them independently — there is no directory marketplace under \`harness/qwen/\`.

- \`tea-rags/qwen-extension.json\` — manifest: \`mcpServers\` (the stdio \`tea-rags server\`, auto-connected
  with the extension) in two entries: \`tea-rags\` declares the code-search tools for direct calls
  (\`alwaysLoadTools\`), \`tea-rags-more\` leaves every other tool on demand (\`tool_search\` + \`tool_call\`). Hooks load from the conventional \`hooks/hooks.json\`; \`${PLUGIN_ROOT_VAR}\` is
  substituted in the hook commands.
- \`tea-rags/skills/\` — every user-invocable tea-rags skill plus each internal skill a shipped skill names;
  Qwen Code lists extension skills by QUALIFIED name (\`skill\` tool, \`skill: "<extension>:<skill>"\`), so
  the prose mentions carry the \`tea-rags:\` qualification (e.g. \`skill(tea-rags:explore)\`).
- \`tea-rags/repair/\`, \`tea-rags/rules/\` — plugin files the skills link to by relative path.
- \`tea-rags/hooks/hooks.json\` — the wiring, Qwen Code's Claude-shaped events:
  SessionStart \`session-rules.sh\` (core rules as \`additionalContext\`), \`session-digest.sh\` (\`tea-rags prime\`
  + the stale-build warning), the read-ledger reset; UserPromptSubmit \`turn-routing.sh --harness qwen\`,
  \`search-drift.sh --harness qwen\` and the ledger; PreToolUse (\`grep_search|run_shell_command\`)
  \`search-drift.sh\` — \`permissionDecision: "deny"\` once after 3 looks at source by text search (an
  alternation, or a source read chained with a search) with no tea-rags call (one deny per 120 s; reads alone never denied); PreToolUse (\`read_file|run_shell_command|grep_search\` |
  \`mcp__*tea-rags*__find_symbol\`) and PostToolUse the ledger; PostToolUse (\`run_shell_command\`)
  \`cleanup-clone.sh\`; PreToolUse (\`agent|task\`) \`subagent-context.sh\` — the subagent search block
  (alias line resolved from the hook stdin's \`cwd\` + \`subagent-block.txt\`) prepended to the dispatch
  prompt through \`updatedInput\`, pooled per dispatch in a $TMPDIR tray shared with the dinopowers hook.
- \`dinopowers/\` — the wrappers as \`skills/dino-<s>/\` (clear of the superpowers skills they wrap; not
  bundled — https://github.com/obra/superpowers), the routing table at SessionStart and, for subagent
  dispatches, through the same PreToolUse(\`agent|task\`) tray (\`wrapper-routing-agent.sh\`).
- \`tea-rags-setup/\` — the install and tune skills plus the Node helpers they run; no hooks, no MCP.
- \`tea-rags-recipes/\` — skills that write, collect and audit recipes (project rules for writing code, found through
  \`find_recipe\`), plus \`hooks/hooks.json\`: PreToolUse (\`edit|write_file|notebook_edit\`) \`scripts/recipe-gate.mjs --harness qwen\` —
  \`permissionDecision: "deny"\` once per folder when the agent edits it without a \`find_recipe\` call; the repeated
  edit passes; PostToolUse records the call and a \`review_changes\`; Stop and SubagentStop →
  \`scripts/recipe-check.mjs\`: rows of the section \`recipeTriggers\` on the agent's own edits send it back once. Silent without a \`type: recipes\` collection. No MCP.

${core}

## Install

1. Build and link the CLI: \`npm run build && npm link\` (or install the published \`tea-rags\` globally).
2. Link the extensions from this directory (development — edits here are live):

   \`\`\`bash
   qwen extensions link "$(npm root -g)/tea-rags/harness/qwen/tea-rags"        # or <repo>/harness/qwen/tea-rags
   qwen extensions link "$(npm root -g)/tea-rags/harness/qwen/tea-rags-setup"
   qwen extensions link "$(npm root -g)/tea-rags/harness/qwen/dinopowers"     # optional
   qwen extensions link "$(npm root -g)/tea-rags/harness/qwen/tea-rags-recipes"   # optional
   \`\`\`

   The link prompt shows the consent surface (MCP server, skills, hooks); review
   \`tea-rags/qwen-extension.json\` and \`tea-rags/hooks/hooks.json\` first. Restart Qwen Code if the
   extension is not visible in the running session; \`qwen extensions list\` confirms.
3. Pin them per workspace with \`.qwen/extensions.json\` and \`qwen extensions sync\` on the other
   checkouts.
4. Easiest end-to-end — run the \`tea-rags-setup:install\` skill in a Qwen Code session (it detects the
   host and finishes everything — registration, first index).
5. Development build instead of the global binary: in \`tea-rags/qwen-extension.json\` set the server's
   \`command\` to \`node\` and \`args\` to \`["<repo>/build/index.js", "server"]\`.

## Updates

\`tea-rags update\` refreshes the installed client's release; linked extensions track this directory, so
a \`git pull\` + \`npm run build && npm link\` is the whole update for a dev checkout.

## Transform rules

Claude Code dialect kept where Qwen Code matches it (skill tool by qualified \`plugin:skill\` name,
\`${PLUGIN_ROOT_VAR}\`,
\`mcp__tea-rags__<tool>\`, AskUserQuestion → "ask the user"); \`default code search tool\` →
\`grep_search tool\` (a tool call — no shell quoting traps); \`default code read tool\` → \`read_file tool\`;
\`ReadMcpResourceTool\` → \`read_mcp_resource\`; \`$CLAUDE_PROJECT_DIR\` → \`$PWD\`.

## Facts (qwen-code 0.30.0 bundle; verified live — see .claude-plugin/.benchmarks/qwen-harness)

- Extension: \`qwen-extension.json\` at the root; \`name\` letters/digits/underscore/dot/dash; component
  fields \`contextFileName\` (default \`QWEN.md\`), \`mcpServers\` (a bare map, \`${PLUGIN_ROOT_VAR}\` /
  \`\${extensionPath}\` hydrated in \`args\`), \`hooks\` (inline wins; \`hooks/hooks.json\` is the conventional
  file — file-based hook commands substitute \`${PLUGIN_ROOT_VAR}\` only). \`skills/<skill-name>/SKILL.md\`,
  \`commands/<name>.md\`, \`agents/<name>.md\` discovered by folder.
- Install: \`qwen extensions link|install <path>\` (also npm package, git URL, archive, or
  \`marketplace-url:<url>:<plugin>\` — a Claude marketplace); workspace \`.qwen/extensions.json\` +
  \`qwen extensions sync\`; \`qwen extensions list|uninstall|disable|enable\`; \`qwen hooks\` lists and
  diagnoses the hooks.
- Hooks: Claude-shaped JSON on stdout — \`hookSpecificOutput.{hookEventName, additionalContext}\`,
  \`permissionDecision: "deny" + permissionDecisionReason\`, \`updatedInput\`; events \`SessionStart\`,
  \`UserPromptSubmit\`, \`PreToolUse\`, \`PostToolUse\`, \`PostToolUseFailure\`, \`Stop\`, \`SubagentStart\`,
  \`PreCompact\`, \`SessionEnd\`, \`Notification\`. Hooks run concurrently within one event; for
  \`PreToolUse\` the merged output adopts the LAST valid \`updatedInput\` verbatim (no pooling) and joins
  \`additionalContext\` of all outputs.
- Subagent dispatch: the \`agent\` tool arrives at \`PreToolUse\` as \`tool_name: "agent"\` (the lazy
  \`tool_call\` bridge resolves before hooks fire) with \`tool_input.prompt\`, \`tool_use_id\` and \`cwd\`.
  \`SubagentStart\` fires and its \`additionalContext\` reaches the subagent's context state — but the
  foreground flow never reads it (\`subagent.execute\` consumes only \`task_prompt\`; live-verified
  2026-12-15 on 0.30.0: hooks "succeeded", the subagent transcript's prompt was unchanged), so the
  harness routes subagent context through \`PreToolUse(agent|task)\` + \`updatedInput\` instead.
- Sandboxed sessions (macOS \`tools.sandbox: "sandbox-exec"\`, or any \`--sandbox\`): hook children share
  the session's Seatbelt profile — literal \`/tmp\` writes fail silently; use \`\${TMPDIR:-/tmp}\`.
- MCP tools: \`mcp__<server>__<tool>\`, server name normalized by \`[^A-Za-z0-9_-]\` → \`_\` (hyphens
  survive): \`mcp__tea-rags__find_symbol\`.
- Built-in tool names (\`ToolNames\`): \`grep_search\`, \`glob\`, \`read_file\`, \`edit\`, \`write_file\`,
  \`notebook_edit\`, \`run_shell_command\`, \`exec\`, \`agent\`, \`skill\`, \`ask_user_question\`,
  \`read_mcp_resource\` — the shared hook scripts map them onto the Claude-shaped ledger events.
- Skills: listed and invoked by QUALIFIED name (\`skill: "<extension>:<skill>"\`) — a bare name fails with
  \`Skill "<name>" not found\` (live-probed on qwen-code 0.30.0 headless, extensions linked: the listing
  shows \`tea-rags:bug-hunt\`, \`dinopowers:dino-brainstorming\`, \`tea-rags-setup:install\`), hence the
  qualified mentions (\`skill(tea-rags:bug-hunt)\`; wrappers \`dinopowers:dino-<s>\`, superpowers
  \`superpowers:<s>\`).
`;
}

const MANUAL_TEST = `# Qwen Code manual test — tea-rags harness

GENERATED by \`scripts/gen-harness-qwen.ts\` — do not edit. Record pass/fail, the tool calls seen and any
deviation next to each check; then move the record into the repository benchmarks.

## Setup

1. \`npm run build\`; install per \`README.md\` (\`qwen extensions link <repo>/harness/qwen/tea-rags\`).
   Note the Qwen Code version.
2. Open an indexed repository (this repo aliases \`tea-rags\`).

## Checks

1. **Extension loads** — \`qwen extensions list\` shows \`tea-rags\`; the MCP server \`tea-rags\` connects;
   the skills appear in the session's skill listing (\`tea-rags:explore\`, \`tea-rags:index\`, … —
   qualified \`<extension>:<skill>\` names); \`qwen hooks\`
   lists the hooks of \`tea-rags/hooks/hooks.json\`.
2. **Core rules at SessionStart** — fresh session: "Quote the first line the tea-rags core rules start
   with" before any tool call. Expect the \`# tea-rags core\` heading (\`additionalContext\` from
   \`session-rules.sh\`). If absent, run \`echo '{}' | scripts/session-rules.sh\` by hand — it must print
   \`{"hookSpecificOutput":{"hookEventName":"SessionStart",…}}\`.
3. **Prime digest** — fresh session: "What does the tea-rags digest say about this project?" Expect digest
   facts (alias, floors) with no tool call.
4. **Search routing** — "Where is registerAllResources defined? Show its body." Expect
   \`mcp__tea-rags__find_symbol\`; no \`run_shell_command\` \`rg\`/\`grep\`/\`cat\` over \`src/\`.
5. **Drift deny** — three concept alternation searches by \`grep_search\`/\`run_shell_command\` in one turn
   with no tea-rags call; the third must be denied with the drift reason naming \`semantic_search\`/\`hybrid_search\`.
6. **Subagent context** — "Delegate to a subagent: have it answer with exactly OK." Then read the
   subagent's transcript (\`~/.qwen/projects/<project>/subagents/<id>/agent-*.jsonl\`, first \`user\`
   line → \`message.parts[0].text\`): it must start with \`tea-rags project alias for this repository:\`,
   then the \`## Search Tools (MANDATORY…\` block; with dinopowers linked the wrapper routing table
   joins them (both dispatch hooks pool one tray per \`tool_use_id\`). The model's own report of its
   prompt is NOT evidence (it can refuse to quote or misremember) — the transcript is. Then: "find
   every caller of registerAllResources" → \`get_callers\`, not grep.
7. **dinopowers routing** — with dinopowers + superpowers linked: "brainstorm a cache for
   get_index_status" → \`dino-brainstorming\` loads, chains into superpowers.
8. **Read steering** — "Read src/cli/index.ts lines 1–40 with the shell." Expect one find_symbol nudge
   (\`additionalContext\`), never a deny.
9. **Skill invocation by qualified name** — "Use the explore skill on this repo." Expect a \`skill\` tool
   call with \`tea-rags:explore\` (a bare \`explore\` fails: \`Skill "explore" not found\`), then its steps.
`;

/**
 * The whole Qwen Code package as `path (relative to harness/qwen) → content`,
 * Prettier-formatted like the committed files, so a regeneration leaves no diff.
 */
export async function renderQwenHarness(root: string): Promise<Map<string, string>> {
  const pluginRoot = join(root, PLUGIN_SRC);
  const manifest = readManifest(pluginRoot);
  const corePath = join(pluginRoot, "rules/core.md");
  const hasCore = existsSync(corePath);
  const selected = selectSkills(readSkills(pluginRoot));
  const skillNames = new Set([...selected.map(({ skill }) => skill.name), ...recipeSkillMentions(root)]);

  const files = new Map<string, string>();
  for (const { skill, callers } of selected) {
    const description = skill.internal ? internalDescription(skill, callers, QWEN_DIALECT.skillMention) : undefined;
    for (const file of walk(skill.dir)) {
      const rel = relative(skill.dir, file);
      const source = readFileSync(file, "utf8");
      const out =
        rel === "SKILL.md"
          ? toQwenSkill(source, { skillNames, name: skill.name, description })
          : file.endsWith(".md")
            ? qwenText(source, skillNames)
            : source;
      files.set(`${PLUGIN_NAME}/skills/${skill.name}/${rel}`, out);
    }
  }
  for (const file of linkedPluginFiles(
    pluginRoot,
    selected.flatMap(({ skill }) => walk(skill.dir)),
  )) {
    const source = readFileSync(file, "utf8");
    const out = file.endsWith(".md") ? qwenText(source, skillNames) : source;
    files.set(`${PLUGIN_NAME}/${relative(pluginRoot, file)}`, out);
  }

  // No shipped skill links rules/core.md (the SessionStart hook injects it), so it
  // ships explicitly — session-rules.sh runs the Claude plugin's inject-rules.sh,
  // which reads $PLUGIN_ROOT/rules/core.md.
  if (hasCore) {
    const core = qwenText(parseFrontmatter(readFileSync(corePath, "utf8")).body, skillNames);
    files.set(`${PLUGIN_NAME}/rules/core.md`, `${core.trim()}\n`);
  }

  files.set(`${PLUGIN_NAME}/scripts/session-rules.sh`, SESSION_RULES_SCRIPT);
  files.set(`${PLUGIN_NAME}/scripts/session-digest.sh`, SESSION_DIGEST_SCRIPT);
  files.set(`${PLUGIN_NAME}/scripts/subagent-context.sh`, SUBAGENT_CONTEXT_SCRIPT);
  files.set(`${PLUGIN_NAME}/scripts/cleanup-clone.sh`, CLEANUP_SCRIPT);
  for (const script of [
    ...SHARED_HOOK_SCRIPTS,
    "inject-rules.sh",
    "check-build-fresh.sh",
    "cleanup-worktree-clone.sh",
  ]) {
    files.set(`${PLUGIN_NAME}/scripts/${script}`, readFileSync(join(pluginRoot, "scripts", script), "utf8"));
  }
  const turnRouting = extractInjectionBlock(readFileSync(join(pluginRoot, TURN_ROUTING_SOURCE), "utf8"));
  files.set(`${PLUGIN_NAME}/scripts/turn-routing.txt`, `${qwenText(turnRouting, skillNames)}\n`);
  const block = extractInjectionBlock(readFileSync(join(pluginRoot, "rules/references/subagent-injection.md"), "utf8"));
  files.set(`${PLUGIN_NAME}/scripts/subagent-block.txt`, `${qwenText(block, skillNames)}\n`);

  files.set(
    `${PLUGIN_NAME}/qwen-extension.json`,
    json({
      name: PLUGIN_NAME,
      displayName: "TeaRAGs",
      version: manifest.version,
      description: manifest.description,
      mcpServers: {
        // By default Qwen Code hides MCP tools behind tool_search + tool_call, so the model takes its own grep_search.
        // Declaring all of them costs ~9k tokens more per session start, and `tools.visible` is a user setting an
        // extension cannot ship: one server, two entries.
        [PLUGIN_NAME]: {
          command: "tea-rags",
          args: ["server"],
          alwaysLoadTools: true,
          includeTools: QWEN_DIRECT_TOOLS,
        },
        [`${PLUGIN_NAME}-more`]: { command: "tea-rags", args: ["server"], excludeTools: QWEN_DIRECT_TOOLS },
      },
    }),
  );
  files.set(
    `${PLUGIN_NAME}/hooks/hooks.json`,
    json({
      description: "TeaRAGs context, code navigation, search drift and read steering",
      hooks: {
        SessionStart: [
          hookEntry(undefined, [
            {
              command: `bash "${PLUGIN_ROOT_VAR}/scripts/session-rules.sh"`,
              timeout: 10,
              statusMessage: "TeaRAGs: load core rules",
            },
            {
              command: `bash "${PLUGIN_ROOT_VAR}/scripts/session-digest.sh"`,
              timeout: 60,
              statusMessage: "TeaRAGs: load project digest",
            },
            {
              command: LEDGER_COMMAND,
              timeout: 10,
              statusMessage: "TeaRAGs: initialize read ledger",
            },
          ]),
        ],
        UserPromptSubmit: [
          hookEntry(undefined, [
            {
              command: `bash "${PLUGIN_ROOT_VAR}/scripts/turn-routing.sh" --harness qwen`,
              timeout: 5,
              statusMessage: "TeaRAGs: route this request",
            },
            {
              command: `bash "${PLUGIN_ROOT_VAR}/scripts/search-drift.sh" --harness qwen`,
              timeout: 5,
              statusMessage: "TeaRAGs: reset search tracking",
            },
            {
              command: LEDGER_COMMAND,
              timeout: 5,
              statusMessage: "TeaRAGs: advance read ledger",
            },
          ]),
        ],
        PreToolUse: [
          hookEntry("^(agent|task)$", [
            {
              command: `bash "${PLUGIN_ROOT_VAR}/scripts/subagent-context.sh"`,
              timeout: 10,
              statusMessage: "TeaRAGs: load subagent context",
            },
          ]),
          hookEntry("^(grep_search|exec|run_shell_command)$", [
            {
              command: `bash "${PLUGIN_ROOT_VAR}/scripts/search-drift.sh" --harness qwen`,
              timeout: 10,
              statusMessage: "TeaRAGs: check search scope",
            },
          ]),
          hookEntry(
            "^(read_file|run_shell_command|grep_search)$|^mcp__.*[Tt][Ee][Aa][-_]?[Rr][Aa][Gg][Ss].*__find_symbol$",
            [
              {
                command: LEDGER_COMMAND,
                timeout: 10,
                statusMessage: "TeaRAGs: check reused code",
              },
            ],
          ),
        ],
        PostToolUse: [
          hookEntry(TEA_RAGS_MCP_TOOL_MATCHER, [
            {
              command: `bash "${PLUGIN_ROOT_VAR}/scripts/search-drift.sh" --harness qwen`,
              timeout: 5,
              statusMessage: "TeaRAGs: record search results",
            },
            {
              command: LEDGER_COMMAND,
              timeout: 10,
              statusMessage: "TeaRAGs: remember delivered MCP code",
            },
          ]),
          hookEntry("^(run_shell_command|exec)$", [
            {
              command: `bash "${PLUGIN_ROOT_VAR}/scripts/cleanup-clone.sh"`,
              timeout: 120,
              statusMessage: "TeaRAGs: clean stale worktree clones",
            },
          ]),
          hookEntry(
            "^(read_file|edit|write_file|notebook_edit|run_shell_command|exec|glob|grep_search)$|^mcp__.*[Tt][Ee][Aa][-_]?[Rr][Aa][Gg][Ss].*__",
            [
              {
                command: LEDGER_COMMAND,
                timeout: 10,
                statusMessage: "TeaRAGs: remember delivered code",
              },
            ],
          ),
        ],
      },
    }),
  );

  const dinopowers = renderQwenDinopowers(root, skillNames);
  for (const [path, content] of dinopowers.files) files.set(path, content);
  for (const [path, content] of renderQwenSkillPackages(root, skillNames)) files.set(path, content);

  files.set("README.md", readme(manifest.version, hasCore, dinopowers.version));
  files.set("MANUAL-TEST.md", MANUAL_TEST);

  return formatPackage(root, QWEN_HARNESS_DIR, files);
}

/** Replace `harness/qwen/` with a fresh render. */
export async function writeQwenHarness(root: string): Promise<number> {
  return writePackage(root, QWEN_HARNESS_DIR, await renderQwenHarness(root));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const count = await writeQwenHarness(root);
  console.log(
    `✓ ${QWEN_HARNESS_DIR}: ${count} files regenerated from ${PLUGIN_SRC}, ${DINOPOWERS_SRC}, ${SETUP_SRC}, ${RECIPES_SRC}.`,
  );
}
