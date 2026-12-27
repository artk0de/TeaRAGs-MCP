---
title: Skills
sidebar_position: 1
---

# TeaRAGs Skills

TeaRAGs ships **agent skills** — ready-made playbooks that tell your agent
_when_ and _how_ to use trajectory signals. Instead of writing long system
prompts or manually composing rerank presets, you install the plugin and your
agent learns the workflow.

The `tea-rags` plugin has **12 user-invocable skills**, plus 7 internal skills
that other skills call on your agent's behalf. Two more plugins are optional:
[`tea-rags-recipes`](#tea-rags-recipes--project-rules) adds 3 skills and
[`dinopowers`](#dinopowers--wrappers-over-superpowers) adds 10.

## Investigation

### `/tea-rags:explore`

Unified code investigation. **Breadth-first discovery → depth-first tracing →
output shaped by intent** (human explanation or pre-generation context).

Use when the developer asks to explore, understand, explain, or investigate
code:

- _"how does X work"_, _"show me the architecture of Y"_, _"what does Z do"_
- _"where is X used"_, _"find all X"_, _"antipatterns in X"_, _"best example of
  X"_
- Pre-generation: _"before I code/change/modify/refactor X"_, _"what should I
  know before touching X"_, _"risks before refactoring X"_

Not for active bugs (use `bug-hunt`), not for standalone health scan without a
specific area (use `risk-assessment`).

### `/tea-rags:bug-hunt [symptom]`

**Signal-driven root cause investigation.** Developer describes the bug symptom
— the skill directs the search toward historically buggy code using chunk-level
`bugFixRate`, `churnVolatility`, and `burstActivity`.

No `git log` / `git blame` needed — the overlay carries git signals.

### `/tea-rags:risk-assessment [scope]`

**Multi-dimensional risk scan.** Uses `rank_chunks` with 4 rerank presets
(`hotspots`, `dangerous`, `techDebt`, `securityAudit`) cross-referenced by
overlap count. Returns the zones that need attention.

Scope can be a path, a domain name, or `"whole project"`. Semantic/hybrid search
resolves intent-based scopes before ranking.

Use when asked to evaluate risks, find problematic areas, or identify zones
needing attention. Not for specific bug symptoms — use `bug-hunt` instead.

### `/tea-rags:architecture-diagnostics [scope]`

**Is the code laid out correctly?** A different question from
`risk-assessment`'s "is it dangerous to touch". The skill calls
`get_architecture_report` and reads the result root cause first: violations of
the Stable Dependencies Principle are judged on components, the unit Martin
defined it for: a module whose facade importers were measured, or otherwise a
plain directory. A stable component depending on a less stable one is grouped
by the unstable target, so one registry that names the features registering in
it shows up as one finding rather than one per feature. Every line carries its
evidence: both instabilities, the afferent and efferent file counts behind them,
the delta, the call weight, the directory relation and the file edges that
carry the dependency.

Dependencies the detector did not judge are counted, not hidden: a component
depending on one nested inside it is composition, and a component with too few
connections has no trustworthy instability. Scripts, spikes, benchmarks,
examples and fixtures are left out of the graph altogether. Requires codegraph.

A second detector, silent coupling, flags file pairs that co-change strongly in
git history while no import, re-export or resolved call joins them — coupling
the import graph alone cannot see. Strength is the larger direction's 95%
Wilson lower bound on the conditional co-change rate, against the same
adaptive Otsu cut the Stable Dependencies check uses. A flagged pair is
explained, not violated, when a specific shared neighbour accounts for it: both
files import the same file, or one reaches the other through it. The
neighbour's specificity — how few files import it — decides which neighbour
counts, so a near-universal file (a barrel, a shared types module) never
explains a pair away. Explained pairs are still reported, counted separately
from the violations, with the explaining file named alongside each one.

The same components are also placed against Martin's main sequence. The walker
counts each file's abstract and concrete type declarations, which gives a
component's abstractness A, and its distance from the line A + I = 1 is read as
the zone of pain (stable and concrete) or of uselessness (unstable and
abstract). The cut adapts to the codebase and never drops below 0.5. A language
that almost never declares an abstraction, such as duck-typed Ruby, has its
components excluded as unobservable rather than all reported as pain. An index
built before the type census reports its components as unmeasured until a
codegraph recompute. With the git trajectory on, the zone of pain also needs
the component to keep changing: its mean commits per file must clear a cut drawn
from the codebase's own history, so a stable, concrete utility that nobody
touches is counted as calm instead of reported.

When no architecture declares itself, the skill can still answer "which layer
is this in". The layering detector condenses the component graph into its
strongly-connected sets and reads longest-path levels off the result: level 0
is the foundation everything else builds on, and a component's depth counts how
far the roots are from it. Two summary numbers say how much to trust the stack:
coverage (the share of components outside multi-component knots) and coherence
(the rank correlation of level against instability — high means the low layers
really are the stable ones). Knots are reported with the lightest set of edges
whose removal levels their members, so a cycle across directories comes with
its own fix, and back-edges name the minority-weight direction inside a knot
pair. An abstraction bypass flags a consumer reaching a measured-concrete
component while a measured-abstract one sits beneath it. Composition cycles and
islands are informational: a parent cycling with its own nested directories, a
component nothing depends on.

For a closer look at one area, the report request carries an optional
`layerMap` object, and the response gains a `layerMap` view — per-node levels
inside a scope, at directory or file granularity, with deeper directories
collapsible into their ancestors. Edges crossing the scope boundary are kept
rather than dropped: each boundary edge names the external component it reaches
(or comes from) together with that component's level in the whole-repository
stack, so an inner file reaching a high-level domain shows up as a back-edge at
the border. A node nothing inside depends on whose outward edges all point into
one other domain is listed as a move candidate. The map's `scopePathPattern`
picks map members and is independent of the report's `pathPattern`, which
scopes the judged edges — you can judge one area and map another in the same
call. Without the `layerMap` object the response carries no map at all, so a
full node list never bloats an unqualified report.

Where `layerMap` annotates a whole-system report with a scoped view, the
`domain` parameter inverts the question: it judges one directory AS ITS OWN
SYSTEM. The report runs every detector over the induced sub-graph — the files
under the root and the edges with both endpoints inside — so components,
instabilities and levels are recomputed from the domain's internal structure
alone, the way they would read if the directory were a repository of its own.
The response carries a `domain` block with the domain's own component and level
counts plus its border: `boundaryOut` and `boundaryIn` edges aggregated per
(inner, external) component pair, each naming the external component and that
component's level in the whole-repository stack — a domain's place in the
system is the one thing its internal view cannot recompute. This is distinct
from `pathPattern`, which leaves every metric whole-graph and only filters
which findings the response lists.

The `norms: true` flag adds a different kind of answer again: not what the
architecture should be, but what THIS repository actually does. Every file
carries the role of its primary type (the naming lexicon's type-role layer),
the report counts the project's own precedents per (source role, target role,
locality) — same directory, same domain component, cross-domain — and tests
each role pair's direction: does A depend on B significantly more often than B
on A? A `misfit` is an edge running against that established direction — a
record reaching into a query object when queries reach into records 52 times
to 6. The finding carries both counts, the p-value and the direction the
project established. Mutual pairs, one-way pairs and pairs too small to
establish anything stay quiet. Edges touching an untyped
or suffix-only-named file are never judged — a suffix suggests a role, it does
not assert one, and a guessed role would misfit every edge it touches.

## Generation

### `/tea-rags:data-driven-generation`

**Selects a generation strategy based on git signal labels from the target
area.** The skill reads overlay labels (`healthy`, `concerning`, `critical`,
etc.) — not hardcoded thresholds — so strategies adapt to each codebase
automatically.

Prerequisite: area context (files, pathPattern, overlay labels) must already
exist in the conversation. If missing, `explore` is invoked first to gather it.

Before it picks a template, the skill calls
[`find_recipe`](/usage/advanced/recipes) for the project's own rules, once per
folder it changes and with what it changes there. It keeps every rule whose
`when` is true of the change.

## Review

### `/tea-rags:mr-review [MR/PR URL]`

**Signal-driven review of a merge request or a local branch.** The skill maps
the diff onto indexed symbols, then scans it along 9 dimensions:

| Dimension     | What it catches                                            |
| ------------- | ---------------------------------------------------------- |
| blast-radius  | Hidden coupling, edits to hub code with many callers       |
| shotgun-twins | Siblings that usually change with this code, left untouched |
| fragile-zone  | Edits in historically bug-prone, volatile code             |
| silo-style    | A non-owner editing code with one dominant author          |
| tests         | Scenarios put at risk, changes with no covering tests      |
| invariants    | The diff contradicting the project's docs or specs         |
| cycles        | A new import or call cycle introduced by the diff          |
| naming        | New names that do not match the project's vocabulary       |
| diff-review   | Incomplete changes (co-change partners left untouched), cohesion, new edges that break architecture boundaries — one `review_changes` call |

Signals decide _what_ to flag; each comment states the fact in plain words
("30+ modules import this") and names a concrete fix. A finding the skill cannot
back with a signal value or a code reference is dropped, and one without an
actionable fix is kept as an observation instead of a comment. Output is capped
at 8 comments, 5 of them major.

- **No argument** → local mode: reviews the current branch against `main` plus
  uncommitted changes and reports in chat.
- **MR/PR URL** → external mode: fetches the diff through whatever MR-platform
  mechanism the session has (CLI, MCP server, or HTTP client), shows a draft
  table, and posts inline comments only after **one confirmation for the whole
  batch**. Style nits carry a `[minor]` prefix. The repository must be checked
  out and indexed locally.

Blast-radius, cycle, naming and diff-review checks use the call graph when
`codegraph.symbols` is enabled. Without it, cycles, naming and diff-review are
reported as "not assessed" and callers are
found by name, which the comments call out as a lower bound.

Not for your own pre-merge flow (use `dinopowers:requesting-code-review`), not
for a health scan without a diff (use `risk-assessment`), not for debugging a
concrete failure (use `bug-hunt`).

## Issue reporting

### `/tea-rags:report-issue [error code, symptom, or 'quarantine']`

**Turns a TeaRAGs failure into a well-formed GitHub issue without creating
duplicates.** The skill collects bounded diagnostics (`tea-rags --version`,
`tea-rags doctor --json`, OS and Node version, the verbatim error code, message
and hint, `tea-rags doctor <project> --quarantine --json` for quarantined
files), then **searches existing issues first**. When a match exists it links
it and stops, suggesting a comment on the existing issue instead.

With no match, it composes the issue body and prints a pre-filled issue URL for
you to submit. If `gh` is installed and authenticated, it offers
`gh issue create` as a one-step alternative, run only after you confirm. Source
code never goes into the issue body, only diagnostics.

Not for configuration or setup errors whose hint already tells you the fix.

## Index management

### `/tea-rags:index [path]`

**Smart indexing.** First time on a path → full index. Already indexed →
incremental reindex (only changed files). Called directly via the MCP tool, no
subagent.

### `/tea-rags:force-reindex [path]`

**Zero-downtime full re-index.** Builds a new versioned collection in the
background while search continues on the current one. Alias switches atomically
when done.

Requires **explicit user confirmation** — never invoked automatically, even when
index looks stale.

## Internal skills

These skills are not in the slash-command list. Your agent or another skill
invokes them when it detects a matching intent. You don't call them directly,
but knowing they exist explains what your agent does behind the scenes.

### Strategies of `explore`

- **`pattern-search`** — find all implementations of a pattern across the
  codebase (`seed → expand → deduplicate → group`). Triggered when the intent is
  "find all X" or "where do we do Y".
- **`refactoring-scan`** — multi-preset breadth-first scan for refactoring
  candidates. Triggered when the intent is "what to refactor in X" or "cleanup
  Y" without a specific entity.

### `extract-project-patterns`

**Finds battle-tested reference code to use as a template** for code your agent
is about to write or change. It searches in widening scopes: the target
subdomain (L1), then the broader domain (L2), then the whole project (L3). Each
level runs a `proven` rerank restricted to the `battleTested` filter preset,
widening to `production` code (and saying so) when nothing battle-tested
matches. A level is accepted when at least two results are low-churn, old and
bug-free by their overlay labels, or when one such result is a call-graph hub.
Recently written one-off code and code with a critical bug-fix rate are never
returned as templates.

The result carries the locality it was found at (`L1` / `L2` / `L3` / `none`),
which tells the caller how closely to follow it: an L1 template matches the
subdomain, while an L3 template shows a technique whose architectural fit still
needs checking. Called by `data-driven-generation`, `dinopowers:writing-plans`
and `dinopowers:executing-plans`. Requires git enrichment; without overlay
labels there is nothing to gate on and it returns no templates.

### `tests-as-context`

**Uses test scenarios and fixtures as context** for review, verification,
refactoring, debugging and TDD. It reads the DSL test chunks the chunker emits
(`chunkType: "test"` for scenarios, `chunkType: "test_setup"` for fixtures)
through five single-call recipes:

| Recipe                   | Answers                                                   |
| ------------------------ | --------------------------------------------------------- |
| `tests-at-risk`          | Which scenarios exercise the files being changed?         |
| `fixture-lookup`         | Is there already a fixture for this setup?                |
| `regression-archaeology` | When was the test for this behavior first added?          |
| `test-flakiness`         | Which test scenarios or test infrastructure are unstable? |
| `spec-extraction`        | What scenarios must this module satisfy (living docs)?    |

A preflight check runs first. When the index has no DSL test chunks (the
language has no AST test chunking, `.contextignore` excludes the tests, or the
project has none), the skill returns a SKIP verdict and the caller continues
without test context. Output never names a test runner, so it works across
languages. Called by the `dinopowers` wrappers for TDD, code review and
verification.

### `filter-building`

**Translates a scope into search filters.** Users rarely say "filter"; they say
"in the payments domain", "Ruby code", "Alice's recent work", "changed this
week", "for ticket RAGS-142" or "production code, not tests". The skill maps
each of these to the matching typed field (`language`, `testFile`,
`documentation`, `author`, `recentAuthor`, `contributor`, `taskId`,
`modifiedAfter` / `modifiedBefore`, `minAgeDays` / `maxAgeDays`,
`minCommitCount`, `fileExtension`, `chunkType`, `symbolId`), to picomatch
negation in `pathPattern` (`!**/vendor/**`), or to a named filter preset
(`filter: { presets: "production" }`).

It also covers how `level: "file" | "chunk"` sets both the filter scope and the
result granularity, and falls back to a raw Qdrant `must` / `should` /
`must_not` filter only for payload keys without a typed field. The raw key list
comes from the `tea-rags://schema/filters` resource, never from memory.

### `analytics-rerank`

**Picks a rerank preset or builds custom weights** for an analytics question:
ownership, tech debt, hotspots, code review of recent changes, security audit,
blast radius before a change. The decision tree is short: documentation
searches get the `documentationRelevance` preset automatically; otherwise use a
preset when one fits, and build `{ custom: { ... } }` weights when none does.
Preset and weight-key names come from the `tea-rags://schema/presets` and
`tea-rags://schema/signals` resources, generated from the running build.

The skill ships recipes for questions no single preset answers, for example
"Fragile Silo" (code that looks stable but breaks a lot and has one author):
`{ bugFix: 0.45, knowledgeSilo: 0.3, similarity: 0.15, churn: -0.1 }`.
Cross-preset health scans belong to `risk-assessment`, root-cause work to
`bug-hunt`, filter construction to `filter-building`.

## Installation

Skills ship with the `tea-rags` Claude Code plugin. This plugin is
**Claude Code only** — it wraps MCP tools into slash-commands. Other MCP
clients (Cursor, Roo Code, Continue, …) can still talk to the `tea-rags`
MCP server directly, but won't have `/tea-rags:<skill>` commands.

:::warning Install the MCP server first
The skills plugin is the **final** step. Before installing it, make sure
the TeaRAGs MCP server is running (via `/tea-rags-setup:install` or a
manual install). See
[Quickstart → Installation](/quickstart/installation).
:::

Inside Claude Code, after the MCP server is set up:

```
/plugin marketplace add artk0de/TeaRAGs-MCP
/plugin install tea-rags@tea-rags
```

(If you installed via `/tea-rags-setup:install`, the marketplace is already
added — just run the `/plugin install` line.)

Restart Claude Code. Every skill is then registered automatically and your
agent can invoke them via `/tea-rags:<skill-name>`.

## `tea-rags-recipes` — project rules

A separate plugin for [recipes](/usage/advanced/recipes), the short files that
state how things are done in your project. It holds three skills and a hook.

### `/tea-rags-recipes:harvest-recipes [area]`

**Finds rules worth recording.** For a project with few or no recipes. The skill
reads your written instructions, code that was fixed several times for the same
reason, places that do by hand what a shared helper already does, and
[lookups that found no sure rule](../advanced/recipes#lookups-without-a-sure-rule).
A rule
becomes a candidate only when the right way exists in the code, the wrong way
was really written or is forbidden in writing, the neighbouring code would not
show it, and no recipe says it yet. You get a table of at most 10 candidates
with evidence and choose which to write.

### `/tea-rags-recipes:write-recipe [rule] [area]`

**Writes or revises one recipe per pass.** It finds the canonical helper and a
proven example, drafts the frontmatter reusing the collection's tags, validates
it with `tea-rags recipes validate`, runs `find_recipe` on each `when` line so
that an existing recipe is revised instead of duplicated, places the file under
the project's `recipes/` directory and indexes it. A project without a recipes
collection gets one declared through the `tea-rags:collections` skill.

### `/tea-rags-recipes:audit-recipes [topic folder or glob]`

**Finds stale, duplicated and unfindable recipes.** It checks the format and the
globs, whether the helpers a recipe names still exist and are called as its
example shows, whether anyone follows the rule, whether `when` really says when
the rule must be applied, and whether two recipes state one rule. Each recipe gets one line: `KEEP`, `FIX`, `MERGE` or `RETIRE`,
with evidence. A large collection is audited in batches, and the answer names
what was not checked.

### The hook

Before the first edit in a folder the agent has to look the project rules up. If
it did not, the edit is denied once with the call to make, and the repeated edit
passes. Projects without a recipes collection never see it. Details:
[how the hook behaves](/usage/advanced/recipes#the-tea-rags-recipes-plugin).

### Installation

```
/plugin install tea-rags-recipes@tea-rags
```

Install `tea-rags` first. Lines for the other clients are on the
[recipes page](/usage/advanced/recipes#installing-it). To turn the hook off,
disable the plugin. The `find_recipe` tool works without it.

## Dinopowers — wrappers over `superpowers:*`

A separate plugin (`dinopowers`) ships 10 **wrapper skills** that run
tea-rags enrichment _before_ chaining to the underlying
[`superpowers:*`](https://github.com/obra/superpowers) skill (Jesse Vincent's
skills library for Claude Code — TDD, debugging, planning). Instead of
`superpowers:brainstorming` starting with a blank slate, `dinopowers:brainstorming`
first queries tea-rags for the target area's hotspots / ownership / tech-debt
signals, then hands that context to `superpowers:brainstorming`.

### What ships

| Skill                                       | Wraps                                        | tea-rags tooling                                                                          |
| ------------------------------------------- | -------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `dinopowers:brainstorming`                  | `superpowers:brainstorming`                  | 3 parallel `semantic_search` with `hotspots` / `ownership` / `techDebt` presets           |
| `dinopowers:writing-plans`                  | `superpowers:writing-plans`                  | `semantic_search` with custom `{imports:0.5, churn:0.3, ownership:0.2}` on plan file list |
| `dinopowers:executing-plans`                | `superpowers:executing-plans`                | Per-Task pre-touch guard with SAFE / CAUTION / UNSAFE verdict                             |
| `dinopowers:systematic-debugging`           | `superpowers:systematic-debugging`           | Delegates to `tea-rags:bug-hunt` for ranked suspects                                      |
| `dinopowers:test-driven-development`        | `superpowers:test-driven-development`        | `semantic_search` with `testFile:"only"` + `rerank:"proven"`                              |
| `dinopowers:verification-before-completion` | `superpowers:verification-before-completion` | Collateral-damage scan: HIGH / MEDIUM / LOW-BLAST per edited file                         |
| `dinopowers:receiving-code-review`          | `superpowers:receiving-code-review`          | Impact analysis with AGREE-DIRECT / AGREE-WITH-SCOPE / PUSHBACK verdict                   |
| `dinopowers:requesting-code-review`         | `superpowers:requesting-code-review`         | Reviewer-context bundle (owners + contributors + taskIds + risk flags)                    |
| `dinopowers:finishing-a-development-branch` | `superpowers:finishing-a-development-branch` | Delegates to `tea-rags:risk-assessment` on full branch diff                               |
| `dinopowers:writing-skills`                 | `superpowers:writing-skills`                 | `semantic_search` on `**/SKILL.md` for structural patterns                                |

### How the enrichment flows

Every wrapper follows the same 4-step pattern:

1. **Extract intent/scope** from the user request (target area, file list, bug
   symptom, review target, branch scope)
2. **Call `mcp__tea-rags__*`** with calibrated parameters — correct tool,
   correct rerank preset or custom weights, correct `metaOnly`
3. **Extract a context block** from results — risk table, per-file impact,
   ranked suspects, reviewer bundle
4. **Invoke the underlying `superpowers:*` skill** with the block prepended

Plus a PreToolUse hook on the `Agent` tool that appends a wrapper-routing
table to every subagent prompt, so subagents don't bypass the enrichment layer
by invoking `superpowers:*` directly.

### Design principles

- **One project idiom for impact analysis** — wrappers that measure blast
  radius all use `{imports: 0.5, churn: 0.3, ownership: 0.2}` custom rerank.
  Shared idiom = cross-wrapper comparability.
- **Composition where the domain skill exists** —
  `dinopowers:systematic-debugging` delegates to `tea-rags:bug-hunt`;
  `finishing-a-development-branch` delegates to `tea-rags:risk-assessment`.
  Other wrappers call `mcp__tea-rags__semantic_search` directly.
- **Verdict before action** — `executing-plans` and `receiving-code-review`
  compute a verdict on signals (SAFE / CAUTION / UNSAFE, AGREE / PUSHBACK) and
  branch behavior. No silent downgrades.
- **Honest fallbacks** — empty index, new-only files, or out-of-scope intents
  fall through to the underlying skill with explicit `UNVERIFIABLE` /
  `TRIVIAL-SCOPE` / `PASS-THROUGH` notes, never fabricated signals.

### Installation

Dinopowers ships alongside `tea-rags` in the same marketplace. Install after
`tea-rags`:

```
/plugin install dinopowers@tea-rags
```

Requires `tea-rags` (MCP tools) to be installed and the codebase to be
indexed. Unindexed codebases fall through to the fallback paths.

### Eval results

Each wrapper was authored via `/optimize-skill` with parallel with-rule vs
without-rule baseline subagents. All 10 hit 100% with-rule on the first
iteration thanks to bootstrap via `dinopowers:writing-skills`. **Mean delta
+71pp across 136 eval cases.** See
`.claude-plugin/.benchmarks/dinopowers-*/benchmark.md` for per-skill results.

## See Also

- [MCP Tools Atlas](/usage/advanced/mcp-tools) — the 17 underlying tools skills
  compose
- [Rerank Presets](/usage/advanced/rerank-presets) — 15 presets the skills
  compose (`hotspots`, `dangerous`, `techDebt`, etc.)
- [Use Cases](/usage/use-cases) — real-world scenarios mapped to specific skill
  invocations
