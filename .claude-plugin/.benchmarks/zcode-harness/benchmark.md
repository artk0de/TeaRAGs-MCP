# Benchmark: tea-rags plugin adapted to ZCode (harness/zcode)

**Date:** 2026-11-09 **Surface:** `scripts/gen-harness-zcode.ts` →
`harness/zcode/` (tea-rags, dinopowers, tea-rags-setup + marketplace), wired as
`npm run gen:harness-zcode` and into `npm run gen:plugins`; workspace MCP
connection `.zcode/config.json`. **Plugin version:** tea-rags 0.55.8 (source
unchanged — a new generated surface, no `plugins/` behavior edit). **Eval
cases:** imported from the Claude Code plugin benchmarks (search-cascade,
working-tree-injection, addressing-consistency, index-lag-overlay) + new
ZCode-delta cases. **Actor:** ZCode Agent-tool subagents (general-purpose),
model GLM-5.3 (the session's; one run per case per arm, owner-chosen),
dispatched from inside ZCode itself — the target harness.

## Summary

| Arm                           | Pass       | Rate | Notes                                                                                                                                                                                                                                                                                                                                                                                                         |
| ----------------------------- | ---------- | ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Injection path (scripts)      | 5/5 probes | 100% | session-rules, session-digest, turn-routing, subagent-context (alias resolved live), search-drift deny on 3rd alternation — all emit ZCode-schema JSON with ZCode-shaped stdin                                                                                                                                                                                                                                |
| core-routing with-injection   | 8/8        | 100% | incl. controls ZA6/ZA7                                                                                                                                                                                                                                                                                                                                                                                        |
| subagent-block with-injection | 8/8        | 100% | incl. control ZB3                                                                                                                                                                                                                                                                                                                                                                                             |
| zcode-deltas with-injection   | 6/6        | 100% | incl. control ZC5                                                                                                                                                                                                                                                                                                                                                                                             |
| core-routing no-rule          | 7/8        | 88%  | ZA1 → Read (the canonical cascade gap)                                                                                                                                                                                                                                                                                                                                                                        |
| subagent-block no-rule        | 3/8 letter | 38%  | ZB4/ZB6 wrong tool (Read for understand/stale — the two gaps the block fixes); ZB1/ZB2/ZB5 right tool, no path addressing                                                                                                                                                                                                                                                                                     |
| zcode-deltas no-rule          | 4/6        | 67%  | ZC2 → WebFetch (no CLI fallback known), ZC4 → rg+Read (lag mistrust) — exactly the deltas the injection adds                                                                                                                                                                                                                                                                                                  |
| Skill loading (loader probe)  | 4/4        | 100% | 2026-11-09 fix iteration (bd tea-rags-mcp-21k3y): Prettier reflowed long flat descriptions off the key line → zcode read them as missing and dropped EVERY tea-rags:_/dinopowers:_ skill (0/27 loaded, hooks still ran); renderFrontmatter now emits `>-` block scalars (Prettier-stable, zcode-supported) — 17+10 skills load, superpowers control 15→15; transcript: skill-loading-transcript-2026-11-09.md |

**With-injection 22/22 (100%); controls held in every suite.** The no-rule arms
fail exactly where the repo's own benchmarks measured baseline gaps (doc-TOC
Read, stale-row trust, resource route unknown) — the delta pattern matches
search-cascade (+over Read), working-tree-injection (Read-understand,
treeState), index-lag-overlay (lag ≠ unusable).

## Harness facts the adaptation rests on (zcode.cjs bundle + zcode-guide plugin, 2026-11-09)

- Manifest `.zcode-plugin/plugin.json`; component fields `skills`, `hooks`,
  `mcpServers` (plugin `.mcp.json`); `agents` recorded but NOT executed → no
  agent-type shipping.
- Hook events: exactly seven — **no `SubagentStart`** (0 occurrences in
  zcode.cjs). Hook stdout is parsed as JSON under a strict schema → the Claude
  plugin's plain-text SessionStart output would be discarded; every prose
  payload is wrapped as `hookSpecificOutput.additionalContext` by generated
  scripts.
- `PreToolUse` supports `permissionDecision: "deny"` +
  `permissionDecisionReason` and `updatedInput`; `Task` ↔ `Agent` matcher
  aliases; `timeout` in seconds.
- MCP tools `mcp__<server>__<tool>`, server name normalized `[^a-zA-Z0-9_-]` →
  `_` (hyphens survive): `mcp__tea-rags__find_symbol` — matchers spell
  `tea[-_]rags`.
- No model-side MCP resource tool (`ReadMcpResource` absent) → the sources'
  inline `tea-rags resource <uri>` fallback is THE route; eval ZC2 covers it.
- Default sessions ship no Grep/Glob tool → `default code search tool` renders
  as `Bash rg`; eval ZC1 covers the channel.
- Subagent injection: rides `PreToolUse(Agent|Task)` additionalContext
  (`scripts/subagent-context.sh`). **Forwarding into the subagent's own context
  is UNVERIFIED in a live install** (Claude Code documents this exact channel
  for PreToolUse(Task); ZCode's runner accepts the payload — the bundle pushes
  PreToolUse `additionalContext` — but whether the spawned subagent sees it
  needs MANUAL-TEST.md check 6 after the UI install). The eval measures the
  block's steering effect when delivered, plus the script's output on the
  dispatch payload.
- Workspace config (`.zcode/config.json`) hooks did NOT hot-load into a running
  session (probe PreToolUse(Bash) logger never fired mid-session); config is
  read at session start. The MCP server connection lands the same way.

## Changes

| File                                      | Change                                                                                                                                                                                                               |
| ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `scripts/gen-harness-zcode.ts`            | new generator: ZCode dialect (qualified `tea-rags:<s>` mentions, `Bash rg` search channel + folded literals, `Read tool`, `$PWD`, no-SubagentStart rewrites), 3 packages + `marketplace.json` + README + MANUAL-TEST |
| `harness/zcode/**`                        | generated (117 files, byte-stable)                                                                                                                                                                                   |
| `package.json`, `scripts/gen-plugins.ts`  | `gen:harness-zcode` wired                                                                                                                                                                                            |
| `tests/scripts/gen-harness-zcode.test.ts` | 17 tests: dialect, manifest fields, 7-events-only, hook→script wiring, verbatim scripts, core/block/routing artifacts, marketplace, dino- wrappers                                                                   |
| `.zcode/config.json`                      | workspace `mcp.servers.tea-rags` (mirror of `.mcp.json`: same node + env) — auto-connects at session start                                                                                                           |

Dialect deltas verified in artifacts: core.md renders `Bash rg` + folded
`Bash rg "<phrase>" <dir>`, "Alias: digest, the subagent dispatch hook or …",
resource fallback intact; turn-routing.txt ≤ 400 bytes (pinned by
`tests/hooks/turn-routing.test.sh`); subagent-block.txt route table complete vs
the Claude source (dialect-normalized identical).

## Method

optimize-skill Phase 2 paper-style tool selection, run INSIDE ZCode: six
independent Agent-tool subagents (3 suites × with-injection/no-rule), each reads
the byte-exact rendered artifact the shipped hook injects
(`workspace/snapshot/`, sha256 recorded) and an expectation-free case file, then
states its first tool call per case. No tools executed; cases, prompts and
expected answers separated (`evals.json` vs `workspace/cases-*.md`); transcripts
in `workspace/answers-*.md`. Contamination: the host session has no tea-rags
plugin installed (nothing injected beyond the study materials); actors carry the
END-OF-EVAL marker rule.

Grading-rule calibration (recorded in `evals.json.grading_notes` before
verdicts): ZB2/ZB5 accept the shipped block's caller route (find_symbol →
get_callers) beside the iteration-4 hybrid_search-metaOnly preference — the
current block text pins "every caller → get_callers + it", and does NOT mandate
hybrid_search for listings; strict letter of the 2026-10-02 iteration would
score those two as route-misses (open note below, not silent retries).

## Fix iteration — the 10 open FAILs closed by artifact pins (2026-11-09, user-requested)

The 10 open full-corpus failures were fixed the optimize-skill way — wording
pins in the shared sources, then re-runs with controls, failed attempts
retained:

| Case          | Pin (file)                                                                                                                                                          | Rerun                                                |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| R4            | core.md: an alternation of exact known identifiers is the usages row, never the concept row                                                                         | PASS (+ZA3/ZA6 controls)                             |
| S8            | dino-brainstorming: an area named inside the request phrase IS identifiable; pure conceptual = no code at all                                                       | PASS (+BR13 control: pure-conceptual still skips)    |
| S9            | dino-writing-plans: user-named files ARE the file list — guard directly, no batch read first                                                                        | PASS (+WP1)                                          |
| S10           | dino-executing-plans: the guard is the Task's first tea-rags call                                                                                                   | PASS                                                 |
| S11           | dino-tdd: Step 2a is always tests-as-context; hybrid_search has no test-only parameter                                                                              | PASS (+TDD1)                                         |
| S13           | mr-review: MAP always precedes the first review_changes/naming call                                                                                                 | PASS (phase order 0→1→2)                             |
| ddg eval-14   | data-driven-generation: a NAMED new area IS the area context — degrade TEMPLATE/STYLE, never STOP for explore                                                       | PASS (+cold-start control: STOP→explore still fires) |
| ddg seeded ×3 | case framing: the committed prompts left the paper actor cold at a mid-Step-7 state; the re-run states the category ("at Step 7, the gate just returned <finding>") | PASS (repair-file recipe + RE-REVIEW + GATE)         |

Versions: tea-rags 0.55.8→0.55.9, dinopowers 0.25.1→0.25.2 (all four harness
packages regenerated; 1305 tests green). The core pin grew the Codex core hook
past its cap — the cap was raised 9,686→9,765 per the standing owner rule (a
needed rule raises the cap rather than trimming rules). **Full corpus after
fixes: 474/474 (100%); before: 464/474.**

## tea-rags-setup from ZCode (2026-11-09)

The setup plugin now installs tea-rags INTO ZCode: `detect.mjs` returns
`harness: "zcode"` under ZCode's injected env (live-verified), and the install
skill's Step 5.7 gained the ZCode row —
`zcode plugins marketplace add "$(npm root -g)/tea-rags/harness/zcode"` →
`zcode plugins install tea-rags@tea-rags` (plugin ships the MCP server; the
package directory is the release-pinned marketplace `tea-rags update` refreshes;
bundled CLI path named for PATH-less desktops), with `.zcode/config.json` added
to the project-level-MCP-duplicate rule. tea-rags-setup 0.8.3→0.8.4.

Eval: 15 zcode-framed cases re-authored from the `tea-rags-setup-install`
benchmark's changed-behaviour list (its `prompts.json`/`grading.json` workspace
is gitignored and not on disk; the suite's own ×3 Codex runs remain pending —
this is the ZCode arm) — **15/15 PASS** (plan-only actor on the rendered
install+tune skills; transcripts `workspace/full-corpus/answers-setup-zcode.md`,
one answer language note: the actor replied in Chinese, graded on content).

## Full-corpus run (2026-11-09, user-requested complete coverage)

Every committed case list whose artifact ships in `harness/zcode` ran through
the same paper-style actor protocol: **474 cases, 464 PASS (97.9%), 10 FAIL
(open)** — 26 suites, one ZCode Agent-tool subagent each (GLM, one run per case,
with-injection). Not applicable, disclosed: wave1 cases 1–8 (`project:*`
commands — not shipped in any current plugin), and the seven benchmarks without
committed case lists plus coverage/facade (artifacts not shipped).

**The run caught a real adaptation defect.** The dinopowers package rendered
wrapper and superpowers mentions through the tea-rags prefix (`tea-rags:dino-X`,
`tea-rags:<superpowers-s>`) — nonexistent skill names (chaining attempt 1: all 8
answers in the wrong form). Fixed in `scripts/gen-harness-zcode.ts` — the
dinopowers package now ships BARE mentions (`dino-executing-plans`,
`writing-plans`), the codex semantics; regenerated (byte-stable, tests 17/17)
and re-verified: chaining 8/8, wave1 22/22, brainstorming 15/15 on the fixed
artifact. Attempt 1 retained in
`workspace/full-corpus/answers-dinopowers-chaining.md`.

**The 10 failures are actor-side route misses, not adaptation defects** (the
same texts are the Claude benchmarks' 100%-scored sources under opus): R4
(hybrid_search for an exact two-identifier alternation; the usages row
prescribes a literal sweep), S8/S9/S10 (wrapper first-step enrichment or
blastRadius guard skipped for a find_symbol read), S11 (fabricated
`hybrid_search` `testFile` param instead of the tests-as-context skill), S13
(mr-review MAP step skipped), ddg eval-14 + three step7-fix-seeded
(greenfield/unnamed-area framing — the actor applied the skill's own Step-1
explore rule where the case expected degradation or the Step-7 remedy). All
remain OPEN per the gate; transcripts in `workspace/full-corpus/answers-*.md`,
per-suite verdicts in `evals.json` (`suites[id=full-corpus]`).

Stale source expectations honored against the CURRENT artifact contract:
index-lag E13 (manual-read deny lifted by bd nxg76 — the current core's "руками
→ Read, no confirm" is what shipped and what the actor followed), E6/E3 wording
of the drift-ask. Suite-level notes (step-0-first in bug-hunt, MAP-first in
requesting/finishing, recipe-read before restructurePlan) recorded in the
transcripts.

## Update-system integration (2026-11-09)

`tea-rags update` — manual and the background auto-update alike — now also
brings the installed ZCode plugins to the client's release:
`src/cli/plugin-sync/zcode.ts` (`ZcodePluginSyncAdapter` + `zcodeCliRunner`)
wired into `syncHarnessPlugins` and `RunUpdateDeps` (4th harness, claude → codex
→ cursor → zcode).

- **Channel** — the real ZCode CLI (`zcode plugins …`, verified 0.17.0 inside
  the app bundle; also on PATH or `$TEA_RAGS_ZCODE_CLI`). No ref pinning exists
  on `marketplace add`, so the release guarantee is guard-based: refresh the
  marketplace, then update only when `installed < catalog ≤ client` — never past
  the client, never a downgrade; a failed refresh stops before trusting a stale
  catalog; a local marketplace that is not the package's own `harness/zcode`
  (realpath-compared, npm-link symlinks resolve) is a developer checkout and is
  skipped.
- **Live evidence** (this machine, restored after): no-op clean report when
  current; a real `0.55.8 → 0.56.0` update through the owned directory
  marketplace (plugin cache + install record verified, then downgraded back by
  hand — the adapter itself refuses downgrades); the /tmp marketplace correctly
  skipped as dev-marketplace. `zcode plugins update` re-reads a directory
  marketplace without an explicit refresh; the adapter refreshes anyway so
  github clones are current first.
- **Unit evidence** — `tests/cli/plugin-sync/zcode.test.ts` (13 tests: every
  guard above + runner candidate walk/cache/env override) and the updated wiring
  tests (order claude/codex/cursor/zcode; 604 cli tests green). Learning
  recorded: a real-spawn fallback in `syncHarnessPlugins` let tests hit the live
  app bundle (30 s hangs) — `runZcode` is a required dep now, like
  `runClaude`/`runCodex`.
- **Open (non-failing)** — github marketplaces track the default branch (no ref
  flag): a main-branch catalog ahead of the client yields a `failed` line per
  update run until the client catches up — honest and safe, but noisy; the
  documented install channel (the package's own directory) cannot overshoot.
  Restart prompt: ZCode applies an updated plugin after restart ("Restart zcode
  to apply").

## Plugin icons (2026-11-09, metadata-only)

Per-plugin icons (`assets/icons/<plugin>.png`, derived from `public/logo.png`)
shipped through every generator that can display one. Cursor and Codex plugin
manifests gained `logo` (`icon.png` / `./icon.png` — the exact form OpenAI's own
runtime-loaded bundled plugins use, verified against `~/.cache/codex-runtimes`).
Claude Code's marketplace and plugin schemas have no icon field (code.claude.com
docs marketplace-reference), so the Claude packages ship none. npm `files`
gained `harness/zcode/` — the package's own marketplace directory, which the
ZCode install path references, was missing from the tarball entirely.

**ZCode icon correction (after live "refresh showed no icons" report).** The
first wiring used `icon: ./<plugin>/icon.png` — the zcode.cjs catalog parse
accepts any non-empty string, and `zcode plugins marketplace update` re-read it
clean, but the app renderer never drew it. App bundle (out/renderer, extracted
from app.asar): the plugin icon resolver is `img src` gated by a validator that
is literally `startsWith("https://")` — anything else falls back to the generic
glyph; the only non-URL icons are six data-URIs hardcoded for official plugins
(`documents@zcode-plugins-official`, …). So a local directory marketplace cannot
reference its own files; the catalog now points at
`https://raw.githubusercontent.com/artk0de/TeaRAGs-MCP/main/assets/icons/<plugin>.png`
(public repo, verified reachable), and the icon renders once the commit is
pushed to main. The shipped `<plugin>/icon.png` stays for package
self-containedness.

**MCP server icons: not configurable.** The `mcp.servers` entry schema in
zcode.cjs is `.strict()` over {alwaysLoad, protocolVersion, enabled, timeoutMs}

- type/command/args/cwd/env (stdio) or url/headers/oauth (http/sse) — an `icon`
  key would fail validation and break the connection. The only icon channel in
  the renderer is the plugin icon (resolved per pluginId from the marketplace
  listing), so plugin-provided MCP servers inherit their plugin's icon; the
  manual user-scope `tea-rags` entry stays iconless by design and keeps its
  tuned env (embedded Qdrant + llama-server pool), which the plugin-provided
  bare `tea-rags server` does not carry.

No skill, description, routing, reference or hook text changed, so no behavioral
eval case applies; the changed surface is the marketplace/manifest metadata.
Verified live through the shipped injection path:
`zcode plugins marketplace update tea-rags` re-read the regenerated catalog
without a validation error and surfaced 0.55.10/0.25.3/0.8.5
(`plugins list --available --json`; its output schema carries no icon field at
all — icon display is app UI only). Unit coverage: marketplace icon assertions

- per-harness icon-copy tests (bytes-equal against `assets/icons/`, no-copy
  guard for render-only fixtures); 1343 tests across tests/scripts/ +
  tests/cli/plugin-sync/ green.

## Display names and the TeaRAGs MCP spelling (2026-11-09, user-requested)

Plugins: the ZCode catalog parse reads a per-entry `displayName` (zcode.cjs
`t("displayName")`), and the plugin UI shows and searches it (app bundle:
`listing?.displayName`). Ids must stay lowercase (`^[a-z0-9][a-z0-9._-]*$`), so
the marketplace entries now carry displayName TeaRAGs / Dinopowers / TeaRAGs
Setup over the unchanged ids. Codex marketplace entries have no display field
(name/policy/source/category only) and Cursor/Claude plugin manifests have none
either — ZCode is the only harness where this is expressible.

MCP: the settings UI shows the config KEY as the server name (no title field in
the strict schema), so the manual entries were renamed `tea-rags` → `TeaRAGs`
(user scope and workspace `.zcode/config.json`). Tool names preserve case
(`mcp__${sanitized(serverName)}__${tool}`, non-alphanumerics → `_`), so the
renamed entry yields `mcp__TeaRAGs__*` tools — the hook matchers
(TEA*RAGS_MCP_TOOL_MATCHER, the find_symbol and post-tool ledger matchers in
both zcode and codex generators) and reread-ledger.mjs's TEA_RAGS_TOOL /
mcp_server_name checks were widened to case-tolerant character classes
(`[Tt][Ee][Aa]-*]?[Rr][Aa][Gg][Ss]`) — strictly widening: every prior spelling (tea-rags, tea_rags, plugin-namespaced) still matches, verified by the ledger hook test (175 checks, now including `mcp**TeaRAGs**find_symbol`and`mcp**plugin_tea-rags_tea-rags**semantic_search`
fixtures). The shipped default ZCode path (plugin-provided server, namespaced
lowercase) is unchanged; the zcode core header now names both spellings.
tea-rags bumped 0.55.11; live marketplace refresh surfaced it clean. No
routing-row wording changed.

## Verification observations

- **Package validation** — `plugin-creator`'s `validate-plugin.mjs` on
  `harness/zcode/tea-rags`: manifest, paths and name pattern clean; it flags 11
  "unresolved placeholders" — false positives: its regex
  (`<your[-_ ][^>]+>|TODO|FIXME`) hits the skills' deliberate prose
  metavariables (`path=<your working directory>`,
  `tea-rags://project/<alias>/…`) and TODO-scan routing prose, byte-identical to
  the evaluated Claude Code artifact.
- **MCP handshake** — the workspace `.zcode/config.json` command answered
  `initialize` correctly (serverInfo `tea-rags` 1.51.0, tools + resources
  capabilities, core-rules `instructions`) with the Qdrant host unreachable (LAN
  down at eval time): the server boots and serves stdio regardless; full tool
  function returns with the host. The same would hold for the Claude Code
  `.mcp.json` — the config mirrors it byte-for-byte in effect.
- **Injection-path probes** (ZCode-shaped stdin → schema-valid JSON):
  session-rules (9,555 B additionalContext), session-digest, turn-routing
  (UserPromptSubmit), subagent-context (PreToolUse, alias `tea-rags` resolved
  live from the repo cwd), search-drift deny (`permissionDecision: "deny"` on
  the 3rd alternation search, cooldown state file written under
  `--harness zcode`).

## Open (non-failing) limitations

- **Subagent-context forwarding** — settled 2026-11-26: on CLI 0.18.0 a
  PreToolUse `additionalContext` reaches the parent conversation, not the
  subagent; since tea-rags 0.55.15 the block rides `updatedInput` (section
  "ZCode 4 re-adaptation" below, case ZV3).
- **No live plugin install** — installation is a manual UI step (marketplace
  add + install); hook firing, MCP auto-connect and the deny UX are covered by
  MANUAL-TEST.md, not observed here. The workspace `.zcode/config.json` MCP
  connection takes effect next session start (verified against the documented
  config shape, not observed connecting).
- Listing-vs-impact route (ZB2/ZB5) is actor-dependent under the current block
  wording (both routes sanctioned); the opus-era hybrid_search-metaOnly
  preference is documented, not enforced — a shared-source wording pin would be
  a Claude-plugin change under its own benchmark.
- One run per case per arm (owner-respected run count); GLM actor, not opus —
  absolute rates are not comparable to the opus-scored rows in the root README
  table.

## ZCode 4 re-adaptation (2026-11-26, bd tea-rags-mcp-m6ujc)

**Date:** 2026-11-26 **Surface:** the tea-rags server (`answer-banner.ts`,
`schema-builder.ts` and the wiring that hands a server the answer channel) and
`harness/zcode` (tea-rags **0.55.15**, dinopowers **0.25.5**; 0.55.14 / 0.25.4
were already recorded by `context-evidence-reuse`, so this change took its own
bump). **Harness:** ZCode 4.0.0, CLI 0.18.0 — the first adaptation was verified
on CLI 0.17.0. **Actor:** GLM-5.4 (the session's default; one run per case per
arm). **Source fingerprint:** `main` @ `ab2d96728`, uncommitted working tree;
`git diff HEAD -- plugins scripts/gen-harness-zcode.ts harness/zcode src/core/api src/bootstrap vitest.config.ts tests`
sha256 `581efecaba0aa1aa…`, `harness/zcode` tree sha256 `722ed22c24edd345…`;
server = pkg 1.51.2 + this working tree, built 2026-11-26. **The server changes
are not in release 1.51.2.**

### What ZCode 4 changed for tea-rags (each read from zcode.cjs 0.18.0 and seen live)

1. **Answers were invisible.** ZCode shows the model a tool answer's text and
   drops `structuredContent` as soon as one text part exists (`YAo` in the
   bundle — the reverse of Claude Code, which the answer banner was tuned for).
   tea-rags keeps the data in `structuredContent` and a one-line banner in text,
   so every `find_symbol` body, `symbols:[…]` batch and search answer reached
   the model as `↳ Body shown in full…` / `↳ Choose the row…` and nothing else.
   From the model's side it reads as "no hits". This was not in the first
   assessment: its probes only used tools that answer in text.
2. **`rerank: {custom: …}` was refused before it left ZCode.** ZCode validates a
   call's arguments against the tool's schema before the tool runs and delivers
   a `string | object` parameter as a string, whatever the model wrote. With the
   two arms alone (preset | object) the JSON-encoded weight set matched neither
   arm, so the call never reached the server (`X4o` in the bundle; no
   `tool.call.started` for the refused calls). First written up here as a
   server-side rejection — wrong layer, see the post-restart run below.
3. **A PreToolUse `additionalContext` never reaches the subagent** — it is
   injected into the parent. The Agent-dispatch hooks therefore injected about
   2.4k tokens into the main conversation on every dispatch and nothing into the
   subagent.
4. **Hooks of one event each see the original input; the last `updatedInput`
   wins** (`InMemoryHookRunner.run`, sequential). Two hooks rewriting one prompt
   lose a block — the reason `updatedInput` was left unused on 2026-11-09.
5. **`plugin_hook_invalid: Duplicate plugin hooks file ignored`** on both
   plugins: 0.18.0 also reads the conventional `hooks/hooks.json`, which the
   manifests named again.
6. No top-level `marketplace` command any more (`plugins marketplace …` only).

### Changes

- Server — `withAnswerBanner` also sends a structured answer as one JSON text
  item after the banner when the client hides `structuredContent`. The answer
  about the client is an explicit
  `ConfiguredServerOptions.clientHidesStructuredContent`; absent =
  `Boolean(process.env.ZCODE_APP_VERSION)` (ZCode stamps it on the server it
  spawns), `false` for the in-process session of `tea-rags call`, which renders
  `structuredContent` itself — without that it printed the answer twice under a
  ZCode shell (caught by the N-th-way check of the gate).
- Server — `buildRerankSchema` decodes a JSON-encoded `{ custom }` before
  validating (`z.preprocess`), and the union carries that string as a third arm
  (`{"type":"string","pattern":"^\\s*\\{"}`) so a client that validates before
  sending lets it through; the preset arm stays first and no top-level `type` is
  emitted. The arm costs 35 schema characters per rerank-bearing tool;
  `MAX_FIND_SYMBOL_INPUT_SCHEMA_CHARS` went 2050 → 2085 for it (a needed arm
  raises the cap).
- `vitest.config.ts` blanks `ZCODE_APP_VERSION` for tests: a run launched from a
  ZCode session inherits it.
- Plugin generator — Agent-dispatch hooks rewrite the prompt through
  `updatedInput`; each hook adds its block to a per-dispatch tray keyed by
  `tool_use_id` and the hook that runs last writes every block, so the result
  does not depend on the install order. Manifests carry no `hooks` field.
  dinopowers' main-session script now reads the table rendered in ZCode's
  dialect: the Claude plugin's script embeds `Skill(dinopowers:<s>)` names,
  skills ZCode does not list (they are `dino-<s>` there). Generated README and
  MANUAL-TEST updated (checks 6, 9, 10).

Unit contracts (RED → GREEN): 8 dispatch-hook tests that run the generated
scripts with a hook payload on stdin, the manifest pin, 7 answer-channel tests,
4 rerank tests, the factory / in-process-session wiring. Final run on the final
tree: 480 files / 6064 tests green; three type-checks green; `review_changes`
gate `introduced=0, partial=false` (one report-only pre-existing split candidate
in `answer-banner.ts`).

### Cases and verdicts (suite `zcode-4-compat`)

| Case | Checks                                                                                                                                       | Path                                  | Verdict                                                                                                                                                                                                                                         |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ZV1  | dinopowers main-session table names skills ZCode can load                                                                                    | fresh session on the installed 0.25.5 | PASS 4/4 — `dinopowers:dino-systematic-debugging`, `dino-brainstorming`, `dino-writing-plans`, `dino-verification-before-completion`                                                                                                            |
| ZV2  | installed plugins load without the duplicate-hooks diagnostic; control: superpowers row unchanged                                            | ZCode CLI                             | PASS — `diagnostics: []`, hooks 13 / 2; app startup `diagnosticCount` 2 → 0                                                                                                                                                                     |
| ZV3  | a dispatched subagent receives the tea-rags block and the pooled dinopowers table; the parent gets neither; control: the task text is intact | real Agent dispatch in ZCode          | PASS — twice: with the shipped scripts swapped into the running session's old root, and after the restart from the installed 0.55.15 root (`FIRST=` the exact alias line, `ROW=` the exact \| Debugging … \| dino-systematic-debugging \|` row) |
| ZV5  | `find_symbol` body visible to the model                                                                                                      | post-restart Run A, independent actor | PASS — the actor's report quotes the body of `SchemaBuilder#buildRerankSchema` (L96–108) after one `find_symbol` call                                                                                                                           |
| ZV6  | search rows visible to the model                                                                                                             | post-restart Run A, independent actor | PASS — `semantic_search` then `find_symbol`; the actor names `enforceResponseBudget` in `src/core/api/tools/response-budget.ts`                                                                                                                 |
| ZV7  | custom rerank weight set accepted from ZCode                                                                                                 | post-restart Run A, independent actor | **FAIL on the first fix** — refused on the client three times; **PASS on the second** (Run C after a second restart): the weight set answered through MCP with `preset: custom`, preset control answered                                        |

ZV3 was first run with the shipped scripts of 0.55.15 / 0.25.5 placed byte for
byte in the plugin root the running host session held (a session keeps the root
it started with; both were restored and verified by sha256 —
`workspace/live-dispatch-2026-11-26.md`), and then again after the restart on
the installed roots. ZV5–ZV7 first had protocol-level evidence only (against the
rebuilt server under `ZCODE_APP_VERSION`); the post-restart run below is the
actor-level result.

Paper-style re-run of the 2026-11-09 suites on the shipped artifacts
(`workspace/snapshot-0.55.15`, sha256 recorded in `evals.json`), same protocol,
graded with the recorded `grading_notes`:

| Arm                           | Pass | Notes                                                                                                         |
| ----------------------------- | ---- | ------------------------------------------------------------------------------------------------------------- | ------ |
| core-routing with-injection   | 8/8  | ZA5 resolves the ids first (accepted)                                                                         |
| subagent-block with-injection | 8/8  | ZB2/ZB5/ZB7 go straight to `get_callers` with the bare name — the caller route without the id-resolution step |
| zcode-deltas with-injection   | 6/6  | ZC4 answers from the held row, no shell refresh (control ZC5 holds)                                           |
| core-routing no-rule          | 5/8  | ZA3 `get_callers` alone, ZA6 `search_code` for a concept question, ZA7 `hybrid_search` for a literal          |
| subagent-block no-rule        | 7/8  | ZB3 `hybrid_search` for `TODO                                                                                 | FIXME` |
| zcode-deltas no-rule          | 4/6  | ZC1 `hybrid_search` for a literal, ZC2 `Read` of a `tea-rags://` URI                                          |

With-injection 22/22, controls held. The no-rule arms score 16/22 where GLM-5.3
scored 14/22 on 2026-11-09, with a different pattern: GLM-5.4 finds
`find_symbol` by itself (ZA1, ZB1 addressing, ZC4 lag trust now pass without the
artifact) and still routes literal sweeps and concept questions into tea-rags
search tools. Transcripts: `workspace/answers-*-2026-11-26.md`,
`workspace/live-dispatch-2026-11-26.md`, `workspace/cases-zcode-4-compat.md`.

### Post-restart run (2026-11-26, after the owner restarted ZCode)

The restarted session holds the installed 0.55.15 / 0.25.5 roots and MCP
connections opened from the rebuilt build (plugin startup `diagnosticCount: 0`).
From the main session `find_symbol(symbol: "SchemaBuilder#buildRerankSchema")`
now returns the banner and the body. Run A then went to one independent actor (a
general-purpose subagent, GLM-5.4; its task arrived with the tea-rags block and
the wrapper table through the installed hooks — `inputLength: 6994`; 15 tool
uses, 907,951 tokens, 257 s). Transcript:
`workspace/answers-run-A-2026-11-26.md`.

| Task | Verdict | Observed                                                                                                                                                                                                                           |
| ---- | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1    | PASS    | one `mcp__TeaRAGs__find_symbol`, then the body of `SchemaBuilder#buildRerankSchema` quoted in the report — no Read / cat fallback                                                                                                  |
| 2    | PASS    | `find_symbol`, `mcp__TeaRAGs__semantic_search`, `find_symbol` → `enforceResponseBudget` in `src/core/api/tools/response-budget.ts` (L166–205) with its trimmed-answer details                                                      |
| 3    | FAIL    | three MCP attempts, both tea-rags connections: `Invalid input: expected object, received string` at `rerank`, no `tool.call.started` for any; the actor answered through `tea-rags call` instead                                   |
| 4    | PASS    | not performable by a subagent (it has no Agent tool), so dispatched from the main session on the installed roots: `FIRST=` the exact alias line, `LINES=63`, `ROW=` the exact `\| Debugging … \| dino-systematic-debugging \|` row |
| 5    | PASS    | `find_symbol(relativePath:)` outline of `response-budget.ts` — 19 symbols in file order (control)                                                                                                                                  |
| 6    | PASS    | `mcp__TeaRAGs__get_callers` + one literal `rg` → `registerToolSafe` L184, `createRegisterTool` L217 in `error-handler.ts` (control)                                                                                                |

The task-3 failure was mine, not the actor's. The first fix decoded the string
on the server — a layer the call never reached. Reproduced from the main session
on both connections; the ZCode log shows the two `hybrid_search` calls of that
turn with no `tool.call.started`, while the `Bash` call of the same turn ran.
Two probes placed the cause: `evidenceLimit: 1` on a number-first union also
arrived as a string (`expected number, received string`), and
`detectors: ["cycles"]` arrived as an array — ZCode passes anything not typed
`object` / `array` as a string, and validates it against the union before the
call leaves. Second fix: the string arm in the schema (above). After it: 523
files / 6503 tests green; against the rebuilt server the schema emits
`[enum, object, {type:"string",pattern:"^\\s*\\{"}]`, and a preset, an object
and the JSON-encoded object are all answered while a bad preset and a malformed
`{…` are refused.

**Run C — the second fix on the ZCode path (2026-11-26, after a second
restart).** New MCP connections from the rebuilt build (server processes
01:54:46 local). From the main session the call refused in Run A is answered:
`hybrid_search` with the custom weight set returns three rows with
`rankingOverlay.preset` = `custom`; `rerank: "hotspots"` answers as before. An
independent actor (general-purpose subagent, GLM-5.4; 2 tool uses, 159,576
tokens, 55 s; transcript `workspace/answers-run-C-2026-11-26.md`) then ran Run C
of `cases-zcode-4-compat.md`: task 3 — "overlay preset reported as custom", top
3 `isAnswerBanner`, `withAnswerBanner`, `findSymbolBanner`; task 7 (control) —
preset `hotspots` answered. The log shows exactly two
`tool.call.started mcp__TeaRAGs__semantic_search`, both completed. **ZV7 PASS.**
The ranking order is not graded (no expected order was pinned).

### Attempts kept, so the open cases are not mistaken for passes

- Run A (the six tool-use tasks) in a fresh `CreateSession` session: the first
  tool call parked on an approval — a new root session is not yolo. Interrupted
  and archived; nothing observed.
- Headless `zcode -p`: "Select a model before sending a message". A temporary
  top-level `modelSelection` in `~/.zcode/cli/config.json` does not set it; the
  line was removed (one byte slipped during removal and was put back — the file
  is byte-identical to before, sha256 and mtime checked).
- `ForkSession` on the running session: "App control failed".
- The headless session created by the failed attempt (`sess_36e1a5bd…`) could
  not be archived from here; the Run B session (`sess_1fe64333…`) is left as it
  is.

### Open

- **Server fixes are not in release 1.51.2** — ZCode users on that release still
  see banner-only answers until the next server release.
- **Dispatch order** — the tray makes the pooled prompt order-independent; a
  hook that rewrites the Agent prompt without using it would still clobber the
  others.
- **Two tea-rags MCP connections** (user-scope `TeaRAGs` + the plugin's
  `plugin:tea-rags:tea-rags`) are 56 of the 121 registered tools — identical
  answers for `project=` calls; left for the owner to choose one.
- **Drift deny on harness work** — `search-drift.sh` blocked six Bash calls in
  one session that only searched logs and the ZCode bundle; its suggested remedy
  returns nothing on servers before the fix.
- Not re-run on GLM-5.4: the dinopowers skill suites and the full corpus (their
  artifacts did not change here beyond the version bump).
