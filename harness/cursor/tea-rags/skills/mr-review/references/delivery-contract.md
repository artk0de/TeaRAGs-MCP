# Delivery Contract — Phase 5 DELIVER

> **Resources in Cursor:** if a `tea-rags://` resource cannot be read (no
> resource tool, or the read fails), run
> `tea-rags resource "<uri>" --path "$PWD"` in the terminal — same content.

Structured review output. Skill emits THIS; agent delivers via whatever
MR-platform mechanism session exposes. Skill names NO commands. Reader =
developer opening MR, not operator of this skill — optimize for them.

## Contract shape

```text
comment := { file, line (new side), severity: "major"|"minor",
             body: title + Now + Why it matters + Suggestion [+ Rule], signature }
summary := { verdict, counts by severity, dimensions run/skipped + why,
             observations list }
```

`why` = the reason a dimension is not assessed; never the review mode or which
tool judged it.

## Comment body — copy this, fill the slots

Reader must understand the comment without opening the code; the code is there
to confirm it.

````text
**[<major | minor>] <the problem itself, one line>**

**Now:** <behaviour the reader can picture>
([<file name>:<line>](<permalink>)):

```<language>
<the violating lines, verbatim, up to about six>
```

**Why it matters:** <consequence here>.

**Suggestion:** <one concrete action, naming the file, symbol or pattern to follow>.

Rule: `<recipe path>`

Reviewed with [TeaRAGs](https://github.com/artk0de/TeaRAGs-MCP) 🦖🍵
````

- One sentence per part, ONE point per comment, at most ONE number in the prose.
  About the code, never about its author.
- Title: severity first, both labelled. `[major]` blocks the merge, `[minor]`
  does not.
- `Now` = what happens, never "X violates rule Y". Its sentence must stand
  without the fragment.
- Fragment in `Now` only, the current problem, copied verbatim from the reviewed
  revision. Violation does not fit in about six lines → link alone, sentence
  ends with a period. `Suggestion` stays prose, no code block.
- Link = permalink to the MR's head commit; local review → plain `path:line`.
  Code outside the diff that takes part (a second caller, the rule's correct
  example) → a link, never a second fragment.
- `Rule:` only for a finding from a recipe, and only when the recipe file is
  tracked in the reviewed repo; else no such line.
- Last line = the signature, verbatim, on every comment and on the summary. The
  only place the product is named.
- Comment language mirrors MR description language, default English; the part
  labels follow it.

**No suggestion → not a comment.** Unactionable finding = observation → summary
or nowhere (Phase 4).

## Speak human, not signal

Signals = how review was DERIVED, not what it SAYS. Reader sees fact signal
stands for — never payload key, preset name, label.

| What the signal said (internal) | What the comment says                                            |
| ------------------------------- | ---------------------------------------------------------------- |
| high `bugFixRate`               | "about half the commits here have been bug fixes"                |
| erratic `churnVolatility`       | "this file changes in bursts — rewrites, not small edits"        |
| burst activity                  | "this area has been churning heavily the last few weeks"         |
| high `fanIn` / `isHub`          | "30+ modules import this"                                        |
| high `transitiveImpact`         | "a break here reaches most of the billing flow"                  |
| silo `blameDominantAuthorPct`   | "one person wrote nearly all of this file"                       |
| shared `taskIds` + similarity   | "these two files have changed together in past tickets"          |
| no test coverage found          | "nothing in the suite exercises this branch"                     |
| doc contradiction               | "`docs/billing.md` says invoices never re-open; this lets them"  |
| pre-existing cycle              | "these two modules already import each other; this adds a third" |

**Never appears in a comment above its signature line:** the product name in any
spelling, tool names (`find_symbol`, `get_callers`, `semantic_search`,
`find_cycles`), the words MCP / rerank / overlay / signal / preset / confidence,
payload keys (`git.file.*`, `codegraph.*`), label words as jargon (`concerning`,
`erratic`, `deep-silo`, `frequent`), chunk UUIDs, similarity scores, dimension
codes (D1…D8).

## Cite only what the reader can open

Evidence must be checkable by someone who has this MR and nothing else:

- **Allowed** — files tracked in the MR's repository: source, tests, docs,
  config, plus symbols and line numbers inside them.
- **Forbidden** — anything that exists only in the reviewing agent's session:
  `CLAUDE.md`, `.claude/rules/**` (gitignored `.local/**` above all), agent
  memory, SessionStart digest / prime output, skill files, local notes.

Before a path enters a comment body:

```bash
git ls-files --error-unmatch <path>   # not tracked → drop the citation
git check-ignore -q <path>            # ignored     → drop the citation
```

Reader would need your agent to open it → not evidence. Point may still hold —
restate from code, or drop finding.

## Volume

≤8 inline comments per MR, ≤5 major. Two findings on one symbol → one comment.
Beyond cap → one summary line each ("3 further minor nits: naming in X, missing
doc on Y…"), never extra inline comments — comment-on-everything review gets
dismissed whole.

One inline comment per finding at its file:line, one summary comment total.

## Worked example

Same finding, both ways.

Rejected — signal dump, no action, unopenable citation:

```text
git.file.bugFixRate 48% (concerning) + churnVolatility erratic; codegraph
file.fanIn 34 (frequent), isHub true. D1+D3 overlap → major. Per
.claude/rules/.local/working-style.md this needs coverage.
```

Correct:

````text
**[major] Archived clients silently stop getting invoices, and no test notices**

**Now:** the new early return skips the whole build for an archived client
([invoice_builder.rb:18](<permalink>)):

```ruby
return if client.archived?
```

**Why it matters:** 30+ modules import this builder, so each of them now gets no invoice where it got one before.

**Suggestion:** add a case for an archived client to `spec/services/invoice_builder_spec.rb`, beside "skips archived clients".

Reviewed with [TeaRAGs](https://github.com/artk0de/TeaRAGs-MCP) 🦖🍵
````

## Delivery

Agent posts through the session's available MR-platform mechanism:

1. Platform MCP server — PREFER when several mechanisms available.
2. Platform CLI.
3. `http-client` MCP with configured token.

None available → print full contract in chat for manual posting, mark review
"delivered locally". NEVER fail the review because posting is impossible.

## Draft-gate (external mode, MANDATORY)

1. Render draft table: `file:line | severity | title | suggestion` per finding.
2. ONE confirmation for the whole batch — never per-comment, never skipped.
3. Post each comment inline at its file:line + the summary comment.
4. Report per-comment status: posted / failed. Failed → retry once, then surface
   in chat with the unposted body.

## Local mode

No posting. Chat report (D8 naming findings: grouped by verdict, MISFIT /
COLLISION `[minor]`, per SKILL.md Phase 5): findings grouped by severity (major
first), then observations, then the SKILL.md Phase 5 block; its `### Checks`
lines carry the degradations ("callers: found by name, not by call graph",
"tests: no scenario index, matched by file").

Same comment body, same plain language — the chat report is read by a human too.
Link = plain `path:line`; signature once, as the last line of the report, not
per finding. The D8 naming block keeps its own one-line shape. Raw signal values
stay out of it; quote one only if the user asks why a finding was raised.

## Degradation matrix

| Condition                        | Behavior                                                                         |
| -------------------------------- | -------------------------------------------------------------------------------- |
| Repo not in tea-rags registry    | Stop; print register + index instructions                                        |
| Index stale vs target branch     | External: incremental `index_codebase`; local: `tea-rags://guide/freshness` rows |
| Codegraph off                    | Blast radius → callers matched by name\*; cycles, naming → "not assessed"        |
| No DSL test chunks               | tests dimension falls back to `testFile: "only"` file-level                      |
| No delivery mechanism in session | Print delivery contract in chat for manual posting                               |
| Empty diff                       | Stop with explicit message                                                       |

\* Callers found by symbol name (`hybrid_search` + `find_symbol`), not by call
graph. Every comment built that way says so and never claims the caller list is
complete.
