---
name: writing-skills
description: >-
  Author/rewrite SKILL.md inside plugins/dinopowers/, enforce wrapper pattern
  (tea-rags enrichment step then chain into superpowers:*) + description style
  to win against parent skills. Triggers on "add dinopowers:X", "create a
  wrapper skill", "напиши скилл", "новый dinopowers скилл", "edit dinopowers
  wrapper", "rewrite dinopowers SKILL.md", "fix skill description", "improve a
  dinopowers skill", "tweak SKILL.md frontmatter". NOT other plugins' SKILL.md,
  NOT a word / typo swap in any SKILL.md (→ direct Edit, no skill). Wraps
  superpowers:writing-skills with dinopowers wrapper-pattern enforcement.
codex-description: >-
  Author/rewrite SKILL.md inside plugins/dinopowers/ — enforce wrapper pattern
  (tea-rags enrichment, then chain superpowers:*) and routing description style.
  Triggers "add dinopowers:X", "create a wrapper skill", "edit/rewrite
  dinopowers SKILL.md", "fix skill description", "improve a dinopowers skill",
  "tweak SKILL.md frontmatter", "напиши скилл", "новый dinopowers скилл". NOT
  other plugins' SKILL.md, NOT word/typo swap (→ direct Edit).
---

# dinopowers: writing-skills

Wrapper over `superpowers:writing-skills`. New dinopowers skills inherit
structural conventions + **correct tea-rags invocation patterns** from indexed
SKILL.md corpus, not invented.

## Iron Rule

**Resolve the structural pattern BEFORE `Skill(superpowers:writing-skills)`.**
Editing a known skill → its current text and retained sibling examples are the
pattern; read only missing sections with `find_symbol`, no corpus search. New
skill with no suitable example held → Step 2 `semantic_search`. A retained
pattern block satisfies Step 2; do not search again after a turn/skill change.

Core value of every dinopowers wrapper = correct tea-rags tool + params +
ordering — this skill bootstraps that for all future wrappers.

**Step 2 searches the SKILL.md corpus for STRUCTURE** — not the code area the
new skill will act on. Enrichment the new skill will itself perform (risk scan,
collateral scan, …) goes INTO the authored text; never run it now in place of
Step 2.

**Scope:** new skill, location unstated → applies (default home
`plugins/dinopowers/`). Never stop to ask "is it a wrapper / where does it
live?" before Step 2. Plan step / Task that authors a SKILL.md (plan-executor
subagent, `dinopowers:executing-plans`) → this wrapper owns that Task instead of
`tea-rags:data-driven-generation`; Step 2 is its first call.

For unresolved new-skill structure run Step 2 with its stated params. Existing
source evidence is not a skipped pattern search; reuse it. User instructions
take precedence over this workflow.

**Chaining rule:** see [CHAINING.md](../../CHAINING.md) — every dinopowers:X
redirects superpowers:X. NEVER bypass the wrapper.

**Requires superpowers:** `superpowers:writing-skills` — availability per
[CHAINING.md](../../CHAINING.md) "Missing superpowers" steps 1–3. Not in the
skills list ≠ unavailable (the list is truncated): run
`ls $CODEX_HOME/plugins/cache/*/superpowers/*/skills/writing-skills/SKILL.md` as
written first — a hand-built path failing proves nothing; only that glob
matching nothing → stop and ask the user to install superpowers
(https://github.com/obra/superpowers). NEVER present this enrichment alone as
the full workflow.

## Step 1 — Extract intent

From request identify:

| Element                        | Example                          |
| ------------------------------ | -------------------------------- |
| **Verb** — what the skill does | "wraps", "enriches", "detects"   |
| **Object** — what it acts on   | "brainstorming", "test patterns" |
| **Trigger** — when it fires    | "before code modification"       |

Compose single-sentence intent → Step 2 `query`.

## Step 2 — Search existing skill patterns (tea-rags)

`mcp__tea-rags__semantic_search` with exactly:

```
project:     <alias>                    ← `tea-rags://guide/freshness` "Addressing the Codebase"
path:        <your working directory>   ← the tree (worktree / branch checkout)
query:       <intent sentence from Step 1>
pathPattern: "**/SKILL.md"
limit:       8
```

Do NOT substitute:

| Wrong tool                            | Why wrong                                         |
| ------------------------------------- | ------------------------------------------------- |
| `mcp__tea-rags__hybrid_search`        | BM25 surface tokens drown out semantic intent     |
| `mcp__tea-rags__find_similar`         | Requires an existing symbolId; new skill has none |
| `mcp__tea-rags__find_symbol`          | SKILL.md frontmatter is not a code symbol         |
| Built-in Grep / Glob on `**/SKILL.md` | String match misses semantic similarity           |

Do NOT pass:

- `rerank` preset — want pure semantic similarity; git bias (techDebt, hotspots,
  ownership) irrelevant for skill authoring
- `filter` with git signals — SKILL.md history doesn't inform patterns
- `testFile: "exclude"` or similar — SKILL.md files aren't tests

0 results / empty index (incl. prompt says search returned empty) → report
`"no SKILL.md corpus indexed — falling back to direct superpowers:writing-skills"`,
Step 4 without pattern block. NEVER fabricate patterns, never retry with other
params, never fall back to `hybrid_search`.

## Step 3 — Extract pattern block

From top-K extract 3-5 bullets (structural signal only, never raw results):

- Frontmatter `description` phrasing convention (e.g. "Use when…" prefix)
- Main section order (Overview → Iron Rule → Steps → Red Flags → Mistakes)
- Step numbering style (numbered vs named)
- Tool-invocation format (parameter tables vs inline code)
- Presence/absence of Red-Flags / Common-Mistakes sections

## Step 4 — Invoke superpowers:writing-skills

Invoke `Skill` tool with `superpowers:writing-skills`. Prepend Step 3 block.
Handoff:

> "Use the structural pattern block as template. When your cycle would next
> invoke `superpowers:writing-plans` / `superpowers:test-driven-development` (or
> any wrapped `superpowers:Y`), invoke the `dinopowers:Y` wrapper instead — see
> the Chaining rule section above."

Inner skill runs RED-GREEN-REFACTOR — wrapper enriches, not replaces.

In the tea-rags repo, authoring a skill under `plugins/**`: follow
`.claude/rules/skill-authoring.md` (harness matrix, cross-harness practices,
checklist).

## Red Flags — STOP and restart from Step 2

- No example held for a new skill → Step 2; a known skill edit reuses its text
- Used `hybrid_search` / `find_similar` / Grep on SKILL.md → redo with
  `semantic_search`
- Set `rerank` (`techDebt` / `hotspots` / `ownership`) → redo without
- `superpowers:writing-skills` first, tea-rags after as "validation" → wrong
  order, restart
- Writing new SKILL.md without pattern block → revert, restart
- Raw `semantic_search` results passed to inner skill → extract 3-5 bullets
- Inner skill chained raw `superpowers:writing-plans` /
  `superpowers:test-driven-development` → intercept, invoke `dinopowers:Y`
  (Chaining rule)
