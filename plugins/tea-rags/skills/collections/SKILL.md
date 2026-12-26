---
name: collections
description: >-
  Carve registered project into sub-collections, change or drop one. Triggers on
  "carve out a collection", "add a sub-collection", "split into collections",
  "separate collection for docs / tests / CLAUDE.md / AGENTS.md", "change the X
  collection's globs", "drop the X collection", "сделай отдельную коллекцию",
  "измени / удали коллекцию". NOT plain index / reindex (→ tea-rags:index), NOT
  searching a collection, NOT raw Qdrant create / delete.
argument-hint: "[project alias] [collection name]"
---

# Sub-collections

Sub-collection = named glob slice of one project, own index, declared in
`.tea-rags/collections.yml`; `main` = rest. `tea-rags collections` CLI owns the
file (validates names/globs, keeps comments). **NEVER write/edit
`collections.yml` or `collections.local.yml` by hand** — even when user gives
its path; change an existing declaration with `collections update` (Update).

All commands: shell, foreground, `--json`. Alias = registered name; not
registered → `/tea-rags:index` first (registers), then back here.

## Add

1. `tea-rags collections suggest <alias> --json` →
   `{ suggestions: [{ name, description, type, include, exclude, files, model, rule }] }`.
   `recipes/` directory at the project root, no declared collection of type
   `recipes` → always offer one: proposal of type `recipes`; suggest gave none →
   own option `recipes [recipes]`, description
   `Project rules for code generation`.
2. ONE `AskUserQuestion`, `multiSelect: true`, option per proposal: label
   `<name> [<type>] <files> files`, description `<description> — <include>`.
   Over 4 proposals → same call, second question w/ rest. Pick = confirmation;
   none picked → stop.
   - Empty + user named the set ("CLAUDE.md files", "e2e tests") → no question;
     one `add` from their words (glob of named files; type `docs` / `tests` /
     `code` / `config` / `recipes` / `other`).
   - Empty + nothing named → say "no collection proposed", stop.
3. Per pick, proposal fields verbatim, globs quoted:
   `tea-rags collections add <alias> <name> --type <type> --description "<description>" --include "<glob>"… [--exclude "<glob>"…]`.
   No `--env` unless user asks: model and codegraph follow the type at run time.
   `--doc-drift-ignore` only when user wants it out of doc drift. Type
   `recipes`: `--include` may be omitted (default `recipes/**/*.md`); another
   picked or declared collection whose globs cover those files (`**/*.md`) →
   `--exclude "recipes/**"` on it. Recipe text itself →
   `tea-rags-recipes:write-recipe`; not installed → name the plugin to install:
   `tea-rags-recipes`.
4. ONE run, no `--collection` — builds new collections AND drops moved files
   from main (a `--collection <name>` run leaves them duplicated in main):
   `tea-rags index-codebase --project <alias> --wait-enrichments --json`. Read
   `outcome.measured`, then `outcome.failed` / `outcome.degraded`, then
   `collections[]` per collection.
5. `tea-rags collections list <alias> --json` → report per collection `state`
   (`indexed | declared | orphan`), files, chunks.

## Update

Existing collection (widen / narrow globs, retype, redescribe, re-env, doc-drift
flag) — never `add` again (refuses the name), never edit the YAML:
`tea-rags collections update <alias> <name> [--include "<glob>"…] [--exclude "<glob>"…] [--description "<text>"] [--type <type>] [--env KEY=VALUE…] [--doc-drift-ignore true|false] --json`.
Pass only the fields that change; `--include` / `--exclude` / `--env` replace
the whole list — repeat the globs that stay (`collections list <alias> --json`
shows them). `main` cannot be updated. Update does not index: scope change
(include / exclude / env) → Add step 4 (ONE run, no `--collection`), then Add
step 5.

## Remove

`tea-rags collections remove <alias> <name> --json` — drops declaration + purges
index data; `--keep-data` keeps index. Same for orphan (status/prime:
`orphan collection <name> — Run: …`). Exit 1 lists declared names → pick from
them. Never `delete_collection` / `clear_index` on raw Qdrant name.

## Search

`project` + `collection: "<name>"`; several `collection: ["docs", "tests"]`;
main + all `collection: "*"` (skips type `recipes` — by name only, or
`find_recipe`). `collection` w/o `project` / `path` = raw Qdrant name.

Several projects in one search (`semantic_search`, `hybrid_search`,
`find_symbol` only): `project: ["a", "b"]` — each read on its registered
checkout, also when one of them is your cwd; several working trees you edit
(checkout + worktrees): `path: ["/tree/a", "/tree/b"]` — each its own tree.
`collection` applies per project (omitted → main; names → only projects
declaring them). `project[]` excludes `path`; `path[]` + one `project` → trees
of that project; neither with `group`. One-off → list; `group` = stored reusable
set (`register_group`), never created for a one-off. Other tools (graph,
`rank_chunks`, `find_similar`, `search_code`, reports) → one call per project.

## Do NOT

- Hand-write `collections.yml`; invent globs proposal carries; ask per proposal.
- `remove` + `add` to change a declaration — `update` keeps it.
- `--force` project for new collection — `--collection` runs build only what
  changed.
