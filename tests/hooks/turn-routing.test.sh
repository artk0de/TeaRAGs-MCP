#!/usr/bin/env bash
# Per-user-turn routing re-inject (plugins/tea-rags/scripts/turn-routing.sh; bd
# tea-rags-mcp-nknkg.2). The lines live in ONE place — the fenced block under
# "## The block to inject" in plugins/tea-rags/rules/references/turn-routing.md —
# and reach each harness as:
#   claude — UserPromptSubmit → hookSpecificOutput.additionalContext
#   codex  — UserPromptSubmit → hookSpecificOutput.additionalContext
#            (generated scripts/turn-routing.txt, Codex dialect)
#   qwen   — UserPromptSubmit → hookSpecificOutput.additionalContext
#            (generated scripts/turn-routing.txt, Qwen Code dialect)
#   cursor — beforeSubmitPrompt has no context channel, so it arms the turn
#            ({"continue":true}); the turn's first postToolUse delivers the lines
#            as additional_context (generated scripts/turn-routing.txt).
set -u
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
PASS=0; FAIL=0
note() { if [ "$1" = 0 ]; then PASS=$((PASS+1)); echo "ok   - $2"; else FAIL=$((FAIL+1)); echo "FAIL - $2"; fi; }
STATE="$(mktemp -d)"
SRC="$ROOT/plugins/tea-rags/rules/references/turn-routing.md"

hook_of() {
  case "$1" in
    claude) echo "$ROOT/plugins/tea-rags/scripts/turn-routing.sh" ;;
    codex) echo "$ROOT/harness/codex/tea-rags/scripts/turn-routing.sh" ;;
    cursor) echo "$ROOT/harness/cursor/tea-rags/scripts/turn-routing.sh" ;;
    qwen) echo "$ROOT/harness/qwen/tea-rags/scripts/turn-routing.sh" ;;
  esac
}
run() { # <harness> <json> [hook path]
  OUT=$(printf '%s' "$2" | env TEA_RAGS_HOOK_STATE_DIR="$STATE" bash "${3:-$(hook_of "$1")}" --harness "$1" 2>/dev/null)
  CODE=$?
}

BLOCK=$(awk '/^## The block to inject/ { s = 1; next } s && /^```/ { if (i) exit; i = 1; next } i { print }' "$SRC" 2>/dev/null)
[ -n "$BLOCK" ]; note $? "source block exists in rules/references/turn-routing.md"
BYTES=$(printf '%s' "$BLOCK" | wc -c | tr -d ' ')
[ "$BYTES" -le 400 ]; note $? "block ≤ 400 bytes (is $BYTES)"
LINES=$(printf '%s\n' "$BLOCK" | wc -l | tr -d ' ')
[ "$LINES" -ge 3 ] && [ "$LINES" -le 6 ]; note $? "block is a heading + 3–5 lines (is $LINES lines)"
for word in find_symbol semantic_search get_callees get_callers "symbols:" "contains:"; do
  printf '%s' "$BLOCK" | grep -qF -- "$word"; note $? "block names $word"
done
# Claude Code gets its own compact block (bd tea-rags-mcp-d0z7b.1); Codex and Cursor keep the one above.
COMPACT=$(awk '/^## The compact block \(Claude\)/ { s = 1; next } s && /^```/ { if (i) exit; i = 1; next } i { print }' "$SRC" 2>/dev/null)
[ -n "$COMPACT" ]; note $? "compact Claude block exists in rules/references/turn-routing.md"
# Characters, locale-free: UTF-8 continuation bytes (0x80–0xBF) dropped before counting.
CCHARS=$(printf '%s' "$COMPACT" | LC_ALL=C tr -d '\200-\277' | wc -c | tr -d ' ')
# 2026-12-01 cap 160 → 185 (bd tea-rags-mcp-srm6o): the literal route find_symbol(contains:) joined as a
# sixth route, 156 → 183 chars measured; cap = measured rounded up to the next 5.
[ "$CCHARS" -le 185 ]; note $? "compact block ≤ 185 characters (is $CCHARS)"
CLINES=$(printf '%s\n' "$COMPACT" | wc -l | tr -d ' ')
[ "$CLINES" = 4 ]; note $? "compact block is a heading + 3 lines (is $CLINES lines)"
for word in find_symbol semantic_search get_callees get_callers "symbols:" "contains:" Grep/Read; do
  printf '%s' "$COMPACT" | grep -qF -- "$word"; note $? "compact block names $word"
done
# bd tea-rags-mcp-srm6o: literal text goes to find_symbol(contains:) (core.md literal row), never to the search tool.
for B in "$BLOCK" "$COMPACT"; do
  ! printf '%s' "$B" | grep -qiE '(^|- )(exact )?text[ ,]'
  note $? "routing block does not send exact text to the search tool"
done
for HOOK in "$(hook_of claude)" "$ROOT/.claude-plugin/tea-rags/scripts/turn-routing.sh"; do
  run claude '{"hook_event_name":"UserPromptSubmit","session_id":"s1"}' "$HOOK"
  [ "$(printf '%s' "$OUT" | jq -r '.hookSpecificOutput.additionalContext // empty' 2>/dev/null)" = "$COMPACT" ]
  note $? "claude ($HOOK): UserPromptSubmit injects exactly the compact block"
done
run codex '{"hook_event_name":"UserPromptSubmit","session_id":"s1"}'
[ "$(printf '%s' "$OUT" | jq -r '.hookSpecificOutput.additionalContext // empty')" = "$(cat "$ROOT/harness/codex/tea-rags/scripts/turn-routing.txt")" ]
note $? "codex: injects its generated turn-routing.txt unchanged"

for H in claude codex; do
  run "$H" '{"hook_event_name":"UserPromptSubmit","session_id":"s1","prompt":"how does X work"}'
  CTX=$(printf '%s' "$OUT" | jq -r '.hookSpecificOutput.additionalContext // empty' 2>/dev/null)
  [ "$CODE" = 0 ] && [ "$(printf '%s' "$OUT" | jq -r '.hookSpecificOutput.hookEventName')" = UserPromptSubmit ] \
    && printf '%s' "$CTX" | grep -qF find_symbol
  note $? "$H: UserPromptSubmit injects the routing lines"
  run "$H" 'garbage'; [ "$CODE" = 0 ]; note $? "$H: unparsable stdin still exits 0"
done

TXT="$ROOT/harness/codex/tea-rags/scripts/turn-routing.txt"
[ -s "$TXT" ] && ! grep -q 'default code search tool' "$TXT" && grep -qF "shell rg -l --hidden --glob '!.git'" "$TXT"
note $? "codex: turn-routing.txt is generated in the Codex dialect (shell rg -l)"
# Qwen Code: the same channel, its own dialect (grep_search tool / read_file tool roles).
QTXT="$ROOT/harness/qwen/tea-rags/scripts/turn-routing.txt"
[ -s "$QTXT" ] && ! grep -q 'default code \(search\|read\) tool' "$QTXT" && grep -qF "grep_search tool" "$QTXT" && grep -qF "read_file tool" "$QTXT"
note $? "qwen: turn-routing.txt is generated in the Qwen Code dialect (grep_search/read_file tools)"
run qwen '{"hook_event_name":"UserPromptSubmit","session_id":"s1"}'
[ "$(printf '%s' "$OUT" | jq -r '.hookSpecificOutput.additionalContext // empty')" = "$(cat "$QTXT")" ]
note $? "qwen: injects its generated turn-routing.txt unchanged"
# bd tea-rags-mcp-onli7: the Claude Code package names its own search tool, not the role.
run claude '{"hook_event_name":"UserPromptSubmit","session_id":"s1"}' "$ROOT/.claude-plugin/tea-rags/scripts/turn-routing.sh"
CTX=$(printf '%s' "$OUT" | jq -r '.hookSpecificOutput.additionalContext // empty' 2>/dev/null)
printf '%s' "$CTX" | grep -qF 'Grep/Read' && ! printf '%s' "$CTX" | grep -qiE 'default code (search|read) tool|ripgrep|rg -'
note $? "claude package: the routing lines name the Grep and Read tools"
[ -s "$ROOT/harness/cursor/tea-rags/scripts/turn-routing.txt" ]; note $? "cursor: turn-routing.txt is generated"

run cursor '{"hook_event_name":"beforeSubmitPrompt","conversation_id":"c1","prompt":"q","attachments":[]}'
[ "$CODE" = 0 ] && [ "$(printf '%s' "$OUT" | jq -r '.continue')" = true ]; note $? "cursor: beforeSubmitPrompt answers continue:true"
run cursor '{"hook_event_name":"postToolUse","conversation_id":"c1","tool_name":"Shell","tool_input":{},"tool_output":"{}"}'
printf '%s' "$OUT" | jq -r '.additional_context // empty' | grep -qF find_symbol; note $? "cursor: first postToolUse of the turn injects the lines"
[ "$(printf '%s' "$OUT" | jq -r '.additional_context // empty')" = "$(cat "$ROOT/harness/cursor/tea-rags/scripts/turn-routing.txt")" ]
note $? "cursor: injects its generated turn-routing.txt unchanged"
run cursor '{"hook_event_name":"postToolUse","conversation_id":"c1","tool_name":"Shell","tool_input":{},"tool_output":"{}"}'
[ "$CODE" = 0 ] && [ -z "$(printf '%s' "$OUT" | jq -r '.additional_context // empty')" ]; note $? "cursor: later postToolUse of the turn injects nothing"
run cursor '{"hook_event_name":"postToolUse","conversation_id":"c2","tool_name":"Shell"}'
[ -z "$(printf '%s' "$OUT" | jq -r '.additional_context // empty')" ]; note $? "cursor: another conversation's turn is not armed"
run cursor 'garbage'; [ "$CODE" = 0 ] && printf '%s' "$OUT" | jq -e . >/dev/null 2>&1; note $? "cursor: unparsable stdin → valid JSON"
LONE="$(mktemp -d)"; cp "$(hook_of cursor)" "$LONE/turn-routing.sh"
run cursor '{"hook_event_name":"beforeSubmitPrompt","conversation_id":"c3"}' "$LONE/turn-routing.sh"
[ "$CODE" = 0 ] && [ "$(printf '%s' "$OUT" | jq -r '.continue')" = true ]; note $? "cursor: missing text file → still continue:true"
run claude '{"hook_event_name":"UserPromptSubmit","session_id":"s1"}' "$LONE/turn-routing.sh"
[ "$CODE" = 0 ] && [ -z "$OUT" ]; note $? "claude: missing text file → no output, exit 0"
rm -rf "$LONE"

PJ="$ROOT/plugins/tea-rags/.claude-plugin/plugin.json"
jq -e '.hooks.UserPromptSubmit[].hooks[] | select(.command | test("turn-routing.sh --harness claude"))' "$PJ" >/dev/null
note $? "claude: UserPromptSubmit wires turn-routing"
jq -e '.hooks.UserPromptSubmit[].hooks[] | select(.command | test("turn-routing.sh --harness codex"))' "$ROOT/harness/codex/tea-rags/hooks/hooks.json" >/dev/null
note $? "codex: UserPromptSubmit wires turn-routing"
UJ="$ROOT/harness/cursor/tea-rags/hooks/hooks.json"
jq -e '.hooks.beforeSubmitPrompt[] | select(.command | test("turn-routing.sh\"? --harness cursor"))' "$UJ" >/dev/null \
  && jq -e '.hooks.postToolUse[] | select(.command | test("turn-routing.sh\"? --harness cursor"))' "$UJ" >/dev/null
note $? "cursor: beforeSubmitPrompt + postToolUse wire turn-routing"
QJ="$ROOT/harness/qwen/tea-rags/hooks/hooks.json"
jq -e '.hooks.UserPromptSubmit[].hooks[] | select(.command | test("turn-routing.sh\"? --harness qwen"))' "$QJ" >/dev/null
note $? "qwen: UserPromptSubmit wires turn-routing"
cmp -s "$(hook_of claude)" "$(hook_of codex)" && cmp -s "$(hook_of claude)" "$(hook_of cursor)" \
  && cmp -s "$(hook_of claude)" "$(hook_of qwen)"
note $? "one script: Codex, Cursor and Qwen Code ship the plugin's turn-routing.sh byte-identical"

rm -rf "$STATE"
echo "passed=$PASS failed=$FAIL"
[ "$FAIL" = 0 ]
