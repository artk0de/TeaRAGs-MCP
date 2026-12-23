#!/usr/bin/env node
// Recipe check hook (Claude Code, Codex, Cursor, ZCode, Qwen Code; `--harness` as in recipe-gate.mjs): when an agent
// ends its turn, the section `recipeTriggers` of `review_changes` judges the uncommitted change. A row says that an added
// line holds a literal a recipe warns about while the literal proving the rule was followed is missing. Rows on files this
// agent edited in the turn send it back ONCE per recipe and file; the turn may then end whatever it did about them.
//
//   claude, codex, zcode, qwen  Stop, SubagentStop → {"decision":"block","reason":…}
//   cursor                      stop → {"followup_message":…}, the only channel it has there
//
// No edit of a governed file since the last check, or a `review_changes` of the agent's own → no call, no delay. Edits
// already committed are not seen: the section reads the change against HEAD.
//
// Fail open, always: no `tea-rags` binary, a slow or unreadable answer — the turn ends.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname } from "node:path";

import { agentStateOf, eventOf, harnessArgument, pathInside, printJson, projectRootAbove } from "./recipe-hook.mjs";

const REVIEW_TIMEOUT_MS = 15_000;
const MAX_ROWS_SHOWN = 3;

/** The `recipeTriggers` rows of the project's uncommitted change, sent as objects or as a columns / rows table. */
function triggerRows(root) {
  const request = JSON.stringify({ path: root, changes: {}, sections: ["recipeTriggers"] });
  const output = execFileSync(process.env.TEA_RAGS_BIN || "tea-rags", ["call", "review_changes", request], {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    timeout: REVIEW_TIMEOUT_MS,
  });
  const { rows } = JSON.parse(output).review.sections.recipeTriggers;
  if (Array.isArray(rows)) return rows;
  return rows.rows.map((cells) => Object.fromEntries(rows.columns.map((column, index) => [column, cells[index]])));
}

/** The rows this agent has to answer for: on its own edits, with the proof missing, not shown to it before. */
function unseenRows(state) {
  const editedByRoot = new Map();
  for (const file of state.paths("edited")) {
    const root = existsSync(file) ? projectRootAbove(dirname(file)) : null;
    if (root) editedByRoot.set(root, (editedByRoot.get(root) ?? new Set()).add(pathInside(root, file)));
  }
  state.clear("edited");
  return [...editedByRoot].flatMap(([root, edited]) =>
    triggerRows(root).filter(
      ({ kind, relativePath, recipe }) =>
        kind === "unchecked" &&
        edited.has(relativePath) &&
        state.claim("reminded", `${root}\0${recipe}\0${relativePath}`),
    ),
  );
}

function reminderOf(rows) {
  const shown = rows.slice(0, MAX_ROWS_SHOWN);
  const lines = shown.map(
    ({ relativePath, line, trigger, recipe, what }) =>
      `- ${relativePath}:${line} has \`${trigger}\`. Rule ${recipe}: ${what}.`,
  );
  if (rows.length > shown.length) {
    lines.push(`- and ${rows.length - shown.length} more in review_changes, section recipeTriggers.`);
  }
  return (
    `Your change may break a rule of this project:\n${lines.join("\n")}\n` +
    "Read each rule with find_symbol(relativePath: <recipe>). Where its situation is the one in your change, follow it; " +
    "where it is not, say so in one sentence. You will not be reminded of these again."
  );
}

const harness = harnessArgument();
let reminder = null;
try {
  const payload = JSON.parse(readFileSync(0, "utf8"));
  const state = agentStateOf(harness, payload);
  const ended = /^(subagent)?stop$/.test(eventOf(payload)) && (harness !== "cursor" || payload.status === "completed");
  const rows = state && ended ? unseenRows(state) : [];
  if (rows.length > 0) reminder = reminderOf(rows);
} catch {
  // fail open: the turn ends
}
if (harness === "cursor") printJson(reminder ? { followup_message: reminder } : {});
else if (reminder) printJson({ decision: "block", reason: reminder });
