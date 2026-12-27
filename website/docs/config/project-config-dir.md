---
title: Project config (.tea-rags/)
sidebar_position: 1.5
---

# Project config (`.tea-rags/`)

A project carries its own indexing configuration in a `.tea-rags/` directory at
the project root. The root is the registry entry's `path`, never a walk up from
the current directory, so an MCP server started elsewhere reads the same files
an index run does. For a path with no registry entry yet (first index,
`tea-rags init`), the root is the indexed path.

```text
<project>/.tea-rags/
  config.yml              # committed: how this project is indexed
  config.local.yml        # gitignored: this machine's backends
  collections.yml         # committed: sub-collection declarations
  collections.local.yml   # gitignored: this machine's collections and overrides
  boundaries.yml          # committed: declared architecture layers
  boundaries/<domain>.yml # committed: stricter rules for one directory
  boundaries.draft.yml    # written by `boundaries import`, for you to review
  generated/              # committed: linter rules written by `boundaries sync`
  terms.yml               # committed: words the project uses in its own sense
  .contextignore          # committed
  .contextignore.local    # gitignored
```

`collections.yml` declares sub-collections; see [`collections.yml`](#collectionsyml-sub-collections) below.
The `boundaries` files are described in
[Declared Architecture Boundaries](/usage/advanced/boundaries); they have no
`.local` variant.

## `config.yml` and `config.local.yml`

```yaml
env:
  EMBEDDING_MODEL: unclemusclez/jina-embeddings-v2-base-code:latest
  INGEST_CHUNK_SIZE: "2000"
  CODEGRAPH_ENABLED: "true"
```

`config.local.yml` overlays `config.yml` key by key: a nested map merges, a
scalar or list in the local file replaces the committed value. Commit
`config.yml` so the whole team indexes the same way; keep machine-specific
backends (`EMBEDDING_BASE_URL`, `OLLAMA_*`, `QDRANT_*`) in `config.local.yml`
and out of version control.

Keys are the canonical names of the per-project index settings that
[`tea-rags projects set-env`](/usage/advanced/project-registry) accepts; a
deprecated spelling is read as its canonical key. A file is rejected with an
error naming the key and the file when it contains:

- a secret (`*_API_KEY`), which is never persisted anywhere;
- a process setting outside that vocabulary (`DEBUG`, `SERVER_TRANSPORT`, ports,
  timeouts);
- an unknown key.

A broken project config fails the index run instead of being skipped.

### `docDrift.ignore`

```yaml
docDrift:
  ignore:
    - docs/researches/**
    - research/**
```

`docDrift.ignore` lists picomatch globs, relative to the project root, of docs
the doc drift audit leaves out. The lists of `config.yml` and
`config.local.yml` are unioned rather than replaced. An ignored doc never
appears in `review_docs` (dirty, broken or unlinked), even with
`includeArchive: true`; it is not counted in the doc drift line of `prime` and
`get_index_status`, and the `docReferences` section of `review_changes` does
not list it. Its doc references stay stored, so `get_callers` with
`includeDocReferences` still returns them. The list is read at query time and
needs no reindex. `docDrift` must be a map holding `ignore` only, and `ignore`
a list of strings; anything else is rejected with an error naming the field. A
sub-collection can be ignored the same way with `docDrift.ignore: true` in
`collections.yml`. See [Doc drift](/usage/advanced/doc-drift).

## Precedence: live and rebuild runs

The registry stamp records how an index was built. Environment variables state
what the next rebuild should use. The project config is the project's truth and
outranks both.

| Mode                                                                     | Index-shaping groups                                                                              |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------- |
| **live** — search, incremental index, auto-update, `--force-enrichments` | `config.local.yml > config.yml > registry > code default`                                         |
| **rebuild** — first index of a collection, `--force` / `forceReindex`    | `config.local.yml > config.yml > env > registry > code default`; result stamped into the registry |

Environment variables are not consulted for index-shaping groups in live runs,
neither the CLI invocation's environment nor the MCP server's spawn environment.
To change a recorded index-shaping value from the shell, export it in front of
`tea-rags index-codebase --force`, or write it into `config.yml`.

Runtime groups (concurrency, timeouts, tuning) describe the process, not the
index: `config.local.yml > config.yml > env > registry > code default` in every
mode.

### Embedding identity

`EMBEDDING_MODEL` and the embedding endpoint keys define the vector space of a
collection that already has an index:

- A live run uses the registry value, over project config and environment.
- A declared value that differs prints a drift warning, and the run continues on
  the indexed model. Declared means the project config, or the shell environment
  of a CLI index run. An MCP server's spawn environment is the server's default
  for every project, so it is held back silently:

  ```text
  declared model X (config.yml), index built with Y — Run: tea-rags index-codebase --project <alias> --force
  ```

- Endpoints declared for a model the index does not use are dropped with it.
- Only a rebuild applies the declared model; the alias switch then rewrites the
  stamp.

`EmbeddingModelGuard` is unchanged: it still refuses to embed with a model that
differs from the one the vectors came from, and no drift warning replaces its
error or triggers a reindex on its own. `tea-rags index-codebase --json` reports
every drift in an `envDrift` array (`[]` when there is none).

## `collections.yml` (sub-collections)

`collections.yml` splits one project into several indexes, each with its own
embedding model, enrichments and snapshot. A project with no declarations keeps
a single index and none of this applies.

```yaml
collections:
  backend:
    description: Rails backend — models, services, jobs
    type: code
    include:
      - "app/**/*.rb"
      - "lib/**/*.rb"
  agent-docs:
    description: Agent instruction files across the tree
    type: docs
    include:
      - "**/CLAUDE.md"
      - "**/AGENTS.md"
    exclude:
      - "node_modules/**"
    env:
      EMBEDDING_MODEL: jinaai/jina-embeddings-v2-base-en
  main:
    description: Everything else in the repository
    type: code
```

| Field         | Type                                              | Default | Meaning                                                                                    |
| ------------- | ------------------------------------------------- | ------- | ------------------------------------------------------------------------------------------ |
| `description` | string                                            | none    | Required, non-empty. What the collection holds; agents pick collections by it              |
| `type`        | `code` \| `tests` \| `docs` \| `config` \| `recipes` \| `other` | none    | Required. The kind of content the collection holds. [`recipes`](/usage/advanced/recipes) has its own chunking and model |
| `include`     | list of glob                                      | none    | Required, non-empty (`recipes` defaults to `recipes/**/*.md`). Picomatch globs relative to the project root |
| `exclude`     | list of glob                                      | empty   | Removes files the `include` globs matched                                                  |
| `env`         | map                                               | empty   | Canonical registry keys, validated like `config.yml` (no secrets, no unknown keys)        |

| `enabled`     | boolean                                           | `true`  | `false` switches the collection off, see [Disabling a collection](#disabling-a-collection) |

The top level holds a single key, `collections`; any other key is rejected.

**Names.** 1–32 characters of `[a-z0-9-]`. `*` is reserved, and so is any name
of the form `v<N>` (`v2`), because the `_vN` suffix belongs to versioned
collections. Each sub-collection is a separate Qdrant collection named
`code_<parentHash>__<name>` (for example `code_8b243ffe__agent-docs`), aliased
and versioned like any other.

**The `main` entry.** `main` is the project's own collection, the one every
project has. Declaring it is optional and may carry `description` and `type`
only: no globs and no `env`. Without it, the description is `everything not in a
sub-collection` and the type is `code`. Type `recipes` is refused here: recipes
are always a sub-collection.

### `collections.local.yml`

A gitignored per-machine overlay with two uses:

- **Override a collection `collections.yml` declares.** Only `env` and `enabled`
  may be set, so a machine can change the model, the endpoint or switch the
  collection off without forking the committed declaration. Any other field is
  rejected with an error naming it.
- **Declare a collection of your own.** A name `collections.yml` does not
  declare is a full declaration with every field of the table above. It exists
  on this machine only. Files it matches leave `main`; a file another
  collection matches too belongs to both.

```yaml
collections:
  agent-docs:            # declared in collections.yml: env and enabled only
    env:
      EMBEDDING_MODEL: ibm-granite/granite-embedding-english-r2
  specs:
    enabled: false
  scratch:               # this machine's own collection
    description: My working notes
    type: docs
    include:
      - "notes/**/*.md"
```

A model changed for a collection that already has an index takes effect on a
rebuild: `tea-rags index-codebase --project <alias> --collection <name> --force`.
Until then the run keeps the indexed model and prints a drift warning. A `main`
entry is rejected here; set the model of `main` in `config.local.yml`.

A linked git worktree that has no `collections.local.yml` reads the one in the
main checkout. Its own file, once present, replaces that one entirely.

`tea-rags collections` never writes this file. `collections list` marks its
collections as local, and `collections remove` refuses them: delete the entry
first, then run `remove` to purge the index.

### Disabling a collection

`enabled: false` works in both files, and the local value wins either way: a
team can commit a collection switched off, and one machine can turn it on with
`enabled: true`. A disabled collection:

- is not indexed: a project run reports it as `skipped`, and
  `index_codebase(project, collection: "x")` is refused with
  `INPUT_SUB_COLLECTION_DISABLED`;
- keeps its files: they are not moved to `main`;
- keeps its existing index data on disk, but no search, `find_recipe` call or
  collection catalog uses it. Naming it in a search is refused with the same error.

Enable it again and the next incremental run catches up on the changes made
meanwhile.

### Routing

1. **Admission follows the project scanner by default.** The scanner checks
   supported extensions, migration paths, directory markers and ignore rules.
   An `include` glob alone cannot restore an ignored file.
2. **Membership is multi.** A file belongs to every sub-collection whose
   `include` matches and whose `exclude` does not. `docs/superpowers/specs/a.md` can sit in
   both an "all markdown" collection and a "specs only" one.
3. **`main` is the remainder.** A file in no sub-collection goes to `main`: the
   admitted set minus the union of every declared collection.

Editing a glob moves files. A file that leaves collection A is deleted from A's
snapshot and points; a file that enters B is chunked and embedded with B's model.

#### Including Git-ignored files

Set `includeIgnored: true` on a sub-collection to scan its matching files
even under directories excluded by Git. The default is `false`. For example,
to index private recipes kept out of Git by `.git/info/exclude`, use a narrow
path in the collection declaration.

```yaml
collections:
  recipes:
    type: recipes
    description: Local service rules
    include:
      - ".tea-rags/recipes/**/*.md"
    includeIgnored: true
```

This setting skips global Git excludes, `.git/info/exclude` and root and nested
`.gitignore` files for this collection only. Its `exclude` globs, the context
ignore layer (including built-in defaults), file type and content checks still
apply. Keep globs narrow to avoid indexing private files. The scanner walks
the selected paths separately. Other collections and `main` keep their usual
rules.

Use `--include-ignored` with `collections add` or `collections update`.
To turn it off, run `tea-rags collections update <alias> <name> --include-ignored false`.
Reindex the collection after either change.

### Env chain and embedding identity

For a sub-collection, highest precedence first:

1. `collections.local.yml[<name>].env`
2. `collections.yml[<name>].env`
3. the project's `config.local.yml`, then `config.yml`
4. the collection's own registry stamp, under the live / rebuild rule from
   [Precedence](#precedence-live-and-rebuild-runs)

Identity rule. A collection that has no index yet and declares no embedding
identity key (`EMBEDDING_MODEL` and its aliases) takes the parent's model and
endpoints. A collection whose model differs from the parent's does not inherit
the parent's embedding endpoints, `EMBEDDING_DIMENSIONS`, pooling or prefixes;
ambient values set for another model are dropped with them. With the managed llama-server provider, the first embed of
a collection pulls up a pool for that collection's model, so each model gets its
own pool. With an external provider, put the endpoint of a differing model in
`collections.local.yml`.

Git and codegraph enrichments follow the same chain, with one exception: codegraph
is off for `docs` and `recipes` collections, because Markdown has no call graph.
Set `CODEGRAPH_ENABLED: "true"` in the collection's `env` to turn it on.

A collection needs `env` only to depart from the defaults of its `type`. They are
resolved on every run and are not written into `collections.yml`.

A [`recipes`](/usage/advanced/recipes#embedding-model) collection also has its
own default embedding model, and accepts `EMBEDDING_POOLING`,
`EMBEDDING_QUERY_PREFIX` and `EMBEDDING_DOCUMENT_PREFIX` in `env`.

### Lifecycle

| Event                                       | Behaviour                                                                                                                                   |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `index_codebase(project)`                   | one project scan, then `main` (remainder) first, then each declared collection in file order. The result lists one outcome per collection   |
| `index_codebase(project, collection: "x")`  | that collection only (`main` is a valid name). A name not declared is rejected with the list of declared ones                               |
| a collection added to `collections.yml`     | the next index run registers the child and indexes it in rebuild mode                                                                       |
| a collection removed from `collections.yml` | the child becomes an orphan: reported as `orphan collection <name> — Run: tea-rags collections remove <alias> <name>`, never deleted        |
| `--force` / `forceReindex`                  | rebuilds `main` and every selected collection                                                                                                |
| `unregister_project`, purge                 | cascade to every child                                                                                                                      |
| worktree create / remove                    | create clones every child with the parent; remove tears down every child first, then the parent. A failed clone rolls back all of them      |

A sub-collection failing does not stop the run: its outcome is `failed` with the
error code and message, and the remaining collections still index. A
sub-collection cannot be indexed before `main` has been indexed once.

Children are ordinary registry entries (`parent`, `scope`, own env stamp,
embedding model, snapshot, stats, codegraph database). They carry no
`autoUpdate` and no worktree provenance: the parent is the unit. A path inside
the project resolves to the project, never to a child.

### Incremental runs

- One scan per run: the project tree is walked once, every admitted file is
  routed, and each collection receives its own file list.
- Each collection keeps its own Merkle snapshot, so an incremental run diffs only
  that collection's files. Routing runs before the diff, so a glob edit shows up
  as deletes in one collection and adds in another.
- Git history caches are shared. They are keyed by the git common directory, so
  `main`, every child and every worktree of the repository read one cached
  history, topped up by delta.
- Qdrant collection, stats file, codegraph database and quarantine are
  per-collection. Codegraph indexes only that collection's files.
- Each collection records a routing fingerprint of its own scope, the other
  collections' globs and the admission rules. Status and prime report
  `routing changed since last index` when it differs from the current inputs.

### Collection catalog

Agents learn what the project holds without a new tool.

- `list_projects(project)` adds a collections block, one row per collection
  including `main`: name, type, description, model, files, chunks and freshness.
  Rows sort by file count, descriptions cut at 100 characters with `…`, and the
  block stops at 1,500 characters with a tail
  `+<K> more — list_projects(project, collection: "<name>")`.
- `list_projects(project, collection: "<name>")` returns one collection's card:
  the row fields plus `include` / `exclude`, language shares and the top-level
  directories by file count, all read from index stats.
- The `prime` digest prints at most 8 collection lines
  (`<name> [<type>] — <description> · <files> files · <model>`) in 800
  characters, with the same tail.
- `get_index_status` lists each child with its own indexed-at time, orphan
  lines and the routing-changed line.

To index one collection, pass `collection` to the MCP tool or use the CLI flag:

```bash
tea-rags index-codebase --project <alias> --collection agent-docs
```

### Managing collections from the CLI

`tea-rags collections` edits `collections.yml` and reports the state of each
collection. Every subcommand takes `--json`.

```bash
tea-rags collections list <alias>
tea-rags collections suggest <alias|path>
tea-rags collections add <alias> <name> --type docs --description "Docs" \
  --include "**/*.md" --exclude "**/CLAUDE.md"
tea-rags collections update <alias> <name> [--description <text>] [--type <type>] \
  [--include <glob>...] [--exclude <glob>...] [--env K=V...]
tea-rags collections remove <alias> <name> [--keep-data]
```

- `list` joins the declarations in `collections.yml` with the registered child
  entries. Each row shows name, type, description, include globs, files, chunks
  and indexed-at time, plus a state: `indexed`, `declared` (in the file, not yet
  indexed) or `orphan` (registered, no longer declared).
- `suggest` scans the files the project admits and proposes collections that
  are not declared yet. It proposes:
  - `docs`: at least 10 Markdown files, agent files excluded;
  - `agent-docs`: at least 2 `CLAUDE.md` / `AGENTS.md` files;
  - `tests`: at least 20 test files, matched by the test conventions of every
    language present;
  - a backend / frontend split: one collection per top-level directory that
    holds at least 20% of the code lines, when two or more such directories
    have different majority languages (60% or more of their code lines each);
  - `recipes`: when a `recipes/` directory exists at the project root.

  Each proposal carries a type, an include set, a suggested embedding model and
  the reason for it. A proposal whose name or include set matches a declared
  collection is dropped. `suggest` writes nothing.

- `add` appends the declaration with its comments intact (`--type`,
  `--description`, `--include`, repeatable `--exclude`, `--env K=V`). The
  declaration gets an `env` only from the `--env` values you pass. It then
  prints the follow-up command
  `tea-rags index-codebase --project <alias> --collection <name>`. It does not
  index. It never writes `collections.local.yml`.
- `update` replaces only the fields you pass (`--description`, `--type`,
  `--include`, `--exclude`, `--env K=V`). `--include`, `--exclude` and `--env`
  replace the whole list or map; fields you omit and keys the CLI does not know
  stay as written, comments included. At least one field flag is required, and
  `main` cannot be updated. An unknown name exits with code 1 and lists the
  declared names. It does not index; it prints
  `tea-rags index-codebase --project <alias>` without `--collection`, because a
  scope change also moves files out of `main` and other collections.
- `remove` deletes the declaration, then purges the collection's index data
  (Qdrant collection, codegraph database, snapshot, stats) and removes the
  registry entry. `--keep-data` keeps the index data and the registry entry. An
  orphan (registered but no longer declared) is resolved the same way, which
  clears the orphan line from `get_index_status`. A name that is neither
  declared nor registered exits with code 1 and lists the declared names.

## `terms.yml` (project terms)

`terms.yml` records the words your project uses in a particular sense, so that
new names use them the same way. [`get_naming_lexicon` and the `naming` section
of `review_changes`](/usage/advanced/codegraph-enrichments#project-terms) read it.

```yaml
business:
  - term: vendor envelope
    means: package of documents sent to a vendor for signing
    aliases: [signing package]
technical:
  - term: signals
    means: values measured about a file and stored in the index
    avoid: [metadata]
    paths: ["src/history/**"]
  - term: mapper
    means: translates one kind of identifier into another
misc:
  - term: DDG
    means: data-driven generation, the code writing skill
```

| Section     | Holds                                                 | Offered as a name |
| ----------- | ----------------------------------------------------- | ----------------- |
| `business`  | things of the domain the product serves               | yes               |
| `technical` | roles, mechanisms and data shapes of the code         | yes               |
| `misc`      | abbreviations, product and tool names, internal slang | no                |

| Field     | Required | Meaning                                                                      |
| --------- | -------- | ---------------------------------------------------------------------------- |
| `term`    | yes      | the word itself, 1–4 words of Latin letters and digits                       |
| `means`   | yes      | one line, at most 160 characters: what it is and what tells it from similar words |
| `aliases` | no       | other ways to say it, never criticised                                       |
| `avoid`   | no       | words you rejected for this meaning; not allowed in `misc`                   |
| `paths`   | no       | globs where `avoid` applies; without it, the whole project                   |

An edit applies to the next call, with no index run. There is no local variant of
the file. Check it with:

```bash
tea-rags terms validate            # .tea-rags/terms.yml of this project
tea-rags terms validate draft.yml --json
```

The command names the field and the reason, and exits with 1 when the file is
invalid. Naming answers then ignore the file and say why.

You do not have to write the file by hand. The `calibrate-terms` skill of the
`tea-rags-setup` plugin collects business and technical terms from the project's
docs, type names and rename commits, and asks you only about words in dispute, as
ready answers to choose from:

```
/tea-rags-setup:calibrate-terms
```

Run it again later to add new terms. It changes or removes an entry you already
have only when you choose so. The install skill runs it for a project without
the file.

## `tea-rags init`

```bash
tea-rags init [--project <alias> | <path>] [--force] [--json]
```

`init` resolves the project's env (the registry stamp when the project is
registered, else the current environment) and writes `.tea-rags/` from it:

- `config.yml` with the index-shaping and identity keys (model, chunking, git
  windows, codegraph policy);
- `config.local.yml` with the backend keys. `EMBEDDING_MODEL` stays in
  `config.yml` even though it is a backend setting: the model defines the vector
  space, and the whole team must share it;
- `collections.yml` as a commented example.

Existing files are never overwritten without `--force`. The output lists every
file written or skipped.

## Ignore layer order

`.tea-rags/.contextignore` and `.tea-rags/.contextignore.local` join the ignore
sources described in [Ignoring Files](/usage/ignoring-files). Lowest precedence
first:

1. built-in patterns and language contributions;
2. git global excludes and `$GIT_DIR/info/exclude`;
3. root `.gitignore`, `.dockerignore`, `.npmignore`, `.contextignore`,
   `.contextignore.local`;
4. **`.tea-rags/.contextignore`, `.tea-rags/.contextignore.local`**, so they can
   re-include with `!` what a root file excluded;
5. the `ignorePatterns` parameter and custom ignore patterns.

Git exclusions apply independently of context rules. A context negation cannot
restore a path excluded by Git. See [Including Git-ignored files](#including-git-ignored-files)
for the per-collection option.
