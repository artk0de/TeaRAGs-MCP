---
name: install
description: >-
  One-step TeaRAGs install for Claude Code, Cursor, Codex and ZCode: detects
  host, writes .tea-rags/.contextignore.local, profiles languages, picks
  embedding model, shows ONE plan, confirms once, then installs tea-rags,
  llama-server pool, model, plugin + MCP server, registers and indexes the
  project. Triggers on "install tea-rags", "set up TeaRAGs", "configure tea-rags
  from scratch", "поставь tea-rags", "установи tea-rags в проект". NOT for
  re-tuning an existing install — use tune.
argument-hint: "[project path]"
---

# TeaRAGs install — one plan, one confirmation

Same flow in every harness and OS. Order fixed: detect → ignore → profile → plan
→ ONE confirmation → apply → verify. No question before the plan, none after the
confirmation.

## Invariants — every answer, plan-only included

- Embedding provider = llama-server pool, ≥ 2 instances, loopback ports the CLI
  picks (random 20000–29999). Never offer or configure Ollama.
- Model = `choose-model` result. Show its `rule` string verbatim; never derive
  the model yourself.
- MCP server = `tea-rags server` (global binary, never `npx`), config WITHOUT
  `env` — project registry holds embedding config.
- Git analytics on. No squash question.
- Indexing = FOREGROUND command, waited on. Never a detached/background shell
  job.
- Commands below are shell-neutral unless a POSIX / PowerShell pair is given.

## Paths

`<project>` = argument, else cwd (absolute). Helper scripts live in
`${CLAUDE_PLUGIN_ROOT}/scripts/`. Variable not expanded in your harness → use
the `scripts/` folder two levels above this SKILL.md
(`<this skill dir>/../../scripts`) in its place.

## Step 0 — Node prerequisite

`node --version`. Missing or major < 22 → STOP before Step 1, print the install
line for the OS, ask user to re-run after a new terminal:

| OS                    | Command                                                                                                |
| --------------------- | ------------------------------------------------------------------------------------------------------ |
| macOS (Homebrew)      | `brew install node@24`                                                                                 |
| Windows               | `winget install OpenJS.NodeJS.LTS`                                                                     |
| Linux (Debian/Ubuntu) | `curl -fsSL https://deb.nodesource.com/setup_24.x \| sudo -E bash - && sudo apt-get install -y nodejs` |
| other                 | installer from <https://nodejs.org> (v24)                                                              |

## Step 1 — Detect

`node "${CLAUDE_PLUGIN_ROOT}/scripts/detect.mjs" "<project>"` → JSON:
`{ os, arch, ramGb, gpuBackend, node: { version, ok }, teaRags: { version } | null, harness, registered: { name } | null }`.
`node.ok` false → Step 0 table, STOP. `harness` decides the Step 5 row.

Latest published client: `npm view tea-rags version`.

## Step 2 — Ignore (before any LOC count)

`node "${CLAUDE_PLUGIN_ROOT}/scripts/contextignore.mjs" "<project>"` →
`{ added, kept }`. Merges build outputs, vendored dirs, lockfiles, minified
assets into `<project>/.tea-rags/.contextignore.local`; user lines never
removed. Runs before the profile so shares exclude generated code.

## Step 3 — Profile

`node "${CLAUDE_PLUGIN_ROOT}/scripts/profile.mjs" "<project>"` →
`{ files, loc, languages: { <lang>: { files, loc, share } }, estimatedChunks }`.

Shares JSON = `{ "<lang>": <share>, … }` from `languages`.

## Step 4 — Plan + ONE confirmation

Model — client installed:
`tea-rags llama-server choose-model --shares '<shares json>'`; client missing →
`npx -y tea-rags@latest llama-server choose-model --shares '<shares json>'`.
Windows PowerShell 5.1 strips inner quotes → escape them:
`--shares '{\"ruby\":0.06,\"typescript\":0.94}'` (PowerShell 7.3+ and POSIX
shells take the plain form). Output `{ model, rule, window, dimensions }`.

Alias = `registered.name` when present, else project folder name lowercased, non
`[a-z0-9_-]` → `-`, matching `^[a-z0-9][a-z0-9_-]{0,63}$`. Existing alias →
`tea-rags projects info --name <alias>`; `embeddingModel` set and ≠ `<model>` →
`Index:` line carries `--force` (Step 5.9).

Collections — client installed and current:
`tea-rags collections suggest "<project>" --json`; else
`npx -y tea-rags@latest collections suggest "<project>" --json`. Output
`{ suggestions: [{ name, description, type, include, exclude, files, … }] }`.
`Collections:` line = one `<name> [<type>] <files> files` per suggestion, `, `
joined; empty → `none proposed`.

`Terms:` line — `<project>/.tea-rags/terms.yml` present → `exists — kept`, else
the draft variant.

Print this block, slots filled, then ask:

```text
TeaRAGs install plan — <project>
Host:        <os>/<arch>, <ramGb> GB RAM, GPU backend <gpuBackend>, harness <harness>
Client:      tea-rags <installed version | not installed> → <latest> (npm i -g tea-rags@latest | up to date)
Project:     <files> files, <loc> LOC, ~<estimatedChunks> chunks; top languages <lang share%, …>
Ignore:      .tea-rags/.contextignore.local +<added count> patterns
Collections: <name> [<type>] <files> files, … | none proposed
Model:       <model> (<dimensions>d, window <window>) — <rule>
Embeddings:  llama-server pool, instances by bench (≥ 2), loopback ports 20000–29999
Rust:        rustc driver install | not needed (no Rust)
Register:    alias <alias> (<new | existing — env updated>), git analytics on
Plugin+MCP:  <harness>: tea-rags plugin pinned v<latest> + MCP `tea-rags server`, no env
Index:       EMBEDDING_MODEL=<model> tea-rags index-codebase --project <alias> [--force if model changed] --wait-enrichments --json (foreground)
Terms:       draft .tea-rags/terms.yml from project docs and type names | exists — kept
Thresholds:  Ruby ≥ 5% or Swift ≥ 5% → CodeRankEmbed; Muninn languages ≥ 80% → Muninn-small; else jina
```

ONE `AskUserQuestion` (no such tool → ask the user), options: `Install` /
`Accept collections` (only when `Collections:` lists any) / `Change model` /
`Cancel`. `none proposed` → no `Accept collections` option, nothing extra asked.

- `Install` → Step 5 without collections, no further question.
- `Accept collections` → Step 5 with every listed collection (Step 5.8), no
  further question.
- `Change model` → one pick among `nomic-ai/CodeRankEmbed`,
  `jinaai/jina-embeddings-v2-base-code`, `brokkai/Muninn-small`; the pick IS the
  confirmation → Step 5 with that model, without collections (add them later
  with `/tea-rags:collections`).
- `Cancel` → stop; `.tea-rags/.contextignore.local` stays (harmless,
  user-editable).

## Step 5 — Apply, in order, stop on first failure

Each command foreground, waited on (long ones: timeout ≥ 10 min). Exception to
stop-on-failure: item 10.

1. Client missing or older than latest → `npm i -g tea-rags@latest`; then
   `tea-rags --version` = `<ver>`. Say once: "Client auto-update is ON (runs
   from `tea-rags prime`); turn off: `tea-rags update --auto off`."
2. `tea-rags llama-server install`
3. `tea-rags llama-server fetch-model <model>`
4. `tea-rags llama-server start --model <model> --instances auto` → JSON
   `{ model, endpoints, instances, bench }`. `<endpoints>` = `endpoints` joined
   with `,`.
5. Rust in profile → `tea-rags rustc-driver install`, then
   `tea-rags rustc-driver status`.
6. Register (registry = env source of truth):
   - new:
     `tea-rags projects register --path "<project>" --name <alias> --env EMBEDDING_PROVIDER=llama-server --env "EMBEDDING_BASE_URL=<endpoints>" --env TRAJECTORY_GIT_ENABLED=true`
   - existing alias:
     `tea-rags projects set-env --name <alias> EMBEDDING_PROVIDER=llama-server "EMBEDDING_BASE_URL=<endpoints>" TRAJECTORY_GIT_ENABLED=true`

   Never `EMBEDDING_MODEL` in register / set-env: CLI rejects it (index run
   alone records the model). Step 9 exports it.

7. Plugin + MCP, block for `harness` (pin = `v<ver>`, never a branch):
   - Claude Code — three commands, in order:
     `claude plugin marketplace add https://github.com/artk0de/TeaRAGs-MCP.git#v<ver>`
     → `claude plugin install tea-rags@tea-rags --scope user` →
     `claude mcp add --scope user tea-rags -- tea-rags server`.
   - Codex — plugin ships the MCP server:
     `codex plugin marketplace add artk0de/TeaRAGs-MCP --ref v<ver> --sparse .agents --sparse harness/codex`
     → `codex plugin add tea-rags@tea-rags`.
   - Cursor — no marketplace CLI; plugin ships the MCP server. Copy
     `<npm root -g>/tea-rags/harness/cursor/tea-rags` into
     `~/.cursor/plugins/local/`. POSIX:
     `cp -R "$(npm root -g)/tea-rags/harness/cursor/tea-rags" ~/.cursor/plugins/local/`
     · PowerShell:
     `Copy-Item -Recurse "$(npm root -g)\tea-rags\harness\cursor\tea-rags" "$HOME\.cursor\plugins\local\"`.
   - ZCode — plugin ships the MCP server (auto-connects with the plugin; no
     separate MCP add). The package's own directory is the release-pinned
     marketplace — the channel `tea-rags update` refreshes:
     `zcode plugins marketplace add "$(npm root -g)/tea-rags/harness/zcode"` →
     `zcode plugins install tea-rags@tea-rags`. ZCode CLI not on PATH → run the
     bundled one: `/Applications/ZCode.app/Contents/Resources/glm/zcode.cjs`
     (macOS).

   Marketplace already added at another ref → `tea-rags update` re-pins it to
   `v<ver>` instead of the add. Never add an `env` block to any MCP config;
   project-level MCP entry for tea-rags (`<project>/.mcp.json`,
   `.cursor/mcp.json`, `<project>/.zcode/config.json`) → report it as duplicate,
   never write one.

8. `Accept collections` only — per listed suggestion, its fields verbatim, globs
   quoted:
   `tea-rags collections add <alias> <name> --type <type> --description "<description>" --include "<glob>"… [--exclude "<glob>"…]`.
   Never write `.tea-rags/collections.yml` by hand. Step 9's run builds main and
   every declared collection — no per-collection index run.

9. Index, model exported for this run — registry records it, later runs,
   `tea-rags server`, `tea-rags call` and auto-update replay it unexported.
   POSIX:
   `EMBEDDING_MODEL=<model> tea-rags index-codebase --project <alias> --wait-enrichments --json`
   · PowerShell:
   `$env:EMBEDDING_MODEL="<model>"; tea-rags index-codebase --project <alias> --wait-enrichments --json`.
   Foreground, timeout ≥ 60 min on large repos. Read `outcome.measured`, then
   `outcome.failed` / `outcome.degraded`.

   Existing alias, index built with another model
   (`tea-rags projects info --name <alias>` → `embeddingModel` ≠ `<model>`):
   plain run stops with `Embedding model mismatch` (model guard). Add `--force`
   to the same command — full re-embed into a new collection, alias swaps at the
   end, search stays up. Step 4 put it on the `Index:` line; the one
   confirmation covers it.

10. Terms — `<project>/.tea-rags/terms.yml`, the project's own vocabulary. Only
    after item 9: type names come from the index. Failure here never fails the
    install: keep the reason for the report, go to Step 6.

    **File exists** → keep it unchanged. Only run the validator from
    `<project>`: `tea-rags terms validate --json`. Invalid → report field +
    reason, edit nothing.

    **File absent** → draft it:
    - Domain words: read those present of `<project>/README.md`, `CLAUDE.md`,
      `AGENTS.md`, glossary under `docs/`.
    - Type names, one call with `<kind>` = `class`, one with `interface`
      (Windows PowerShell 5.1: escape inner quotes as `\"`):
      `tea-rags call semantic_search '{"project":"<alias>","path":"<project>","query":"<kind>","filter":{"must":[{"key":"chunkType","match":{"value":"<kind>"}}]},"pathPattern":"<source dir>/**","metaOnly":true,"fields":["symbolId"],"limit":200}' --format json`.
      Needs no codegraph — same call with codegraph off. Call fails or returns
      nothing → draft from docs only.
    - Role word = last word of a type name (split CamelCase / snake_case, drop
      namespace) shared by ≥ 3 type names.
    - Per role, before writing `means`: read 2–3 of its types —
      `tea-rags call find_symbol '{"project":"<alias>","path":"<project>","symbols":["<TypeName>","<OtherTypeName>"]}'`.
    - `means` = what the word does in THIS project and what tells it from its
      neighbours. Never a dictionary definition. Code does not show the meaning
      → skip the word. Library concept with no project meaning → skip.
    - At most 40 terms.
    - `avoid` only for a word the project's own docs reject. Never in `misc`.

    Write exactly these three sections; section with no term → omit it:

    ```yaml
    # Draft — review before commit. Check with: tea-rags terms validate
    business: # things of the domain the product serves
      - term: <domain word, 1–4 words>
        means: <one line, at most 160 characters>
        aliases: [<other way people say it>]
    technical: # roles, mechanisms, data shapes
      - term: <role word>
        means: <job it does here, and how it differs from the neighbouring role>
        avoid: [<word the docs reject>]
        paths: ["<glob where the rejection applies>"]
    misc: # abbreviations, product and tool names; never offered as names
      - term: <abbreviation>
        means: <what it stands for in this project>
    ```

    `aliases`, `avoid`, `paths` are optional — drop the line when empty; `paths`
    only beside `avoid`. One phrase is `term` / alias of one entry only; an
    `avoid` phrase is never any entry's `term`.

    Then from `<project>`: `tea-rags terms validate --json`. Exit 1 → fix the
    reported field, re-run. Still invalid, or command unavailable → report it as
    skipped with the reason.

## Step 6 — Verify

MCP server live in this session (after harness reload) →
`get_index_status(project: "<alias>")`, then one
`semantic_search(project: "<alias>", path: "<project>", query: "<main entry point concept of the top language>", limit: 3)`.
Not live yet → same calls via CLI:
`tea-rags call get_index_status '{"project":"<alias>"}'`.

Report, slots filled:

```text
TeaRAGs installed — <alias>
Model:     <model> on <instances> llama-server instances (<endpoints>)
Index:     <chunks> chunks, status <status>, enrichment <measured: ok | failed: … | degraded: …>
Search:    <top hit relativePath> — <ok | no hits>
Terms:     <count> terms in .tea-rags/terms.yml — draft, review it | kept | skipped: <reason>
Next:      restart / reload <harness> so the plugin hooks and MCP server load
Auto-update: on (`tea-rags update --auto off` to disable)
```

## Errors

- Command fails → show stderr, stop, fix cause, re-run from the failed command;
  completed commands need no repeat.
- Network / proxy (ECONNREFUSED, timeout, SSL) → ask about proxy; set
  `HTTPS_PROXY` (POSIX `export HTTPS_PROXY=http://host:port`, PowerShell
  `$env:HTTPS_PROXY="http://host:port"`), re-run.
- EACCES on `npm i -g` → fix npm prefix ownership or use a Node version manager;
  never `sudo npm`.
- `command not found` after install → new terminal (PATH refresh), re-run.

## Do NOT

- Ask anything before the plan or after the confirmation.
- Offer Ollama, ONNX, or a remote GPU host.
- Re-derive the model or edit the `rule` string.
- Pass `env` in an MCP config or write a project-level MCP duplicate.
- Run indexing detached (`&`, `nohup`, `Start-Process`, background job).
- Overwrite an existing `.tea-rags/terms.yml`, or commit it.
