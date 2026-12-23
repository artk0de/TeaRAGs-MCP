# Env variable drift — implementation plan

Epic: tea-rags-mcp-rgogz. Approved by the owner on 2026-12-23.

`review_docs` ignores env variables. This plan makes an env name a doc-reference
target: names the docs cite and nothing defines are reported, names the code
reads and no doc mentions are reported, and a changed read marks its section
dirty.

## Contract

- **Read rule** (one, every language). A key matching `^[A-Z][A-Z0-9_]{2,}$` is
  read when it is a string-literal argument or index, or a property, under a
  callee/receiver chain with a word segment `env`, `envs`, `environ`,
  `environment`, `getenv` or `envvar` (chain split on punctuation and
  camelCase). `env("NEW", "OLD")`: the first key is the read, later keys are
  aliases. A chain whose segment before `env` is `request` or `req` is a Rack or
  HTTP environment and never matches. Destructuring
  (`const { X } = process.env`), bash `$X` / `${X:-d}` for names the file does
  not assign, and Rust `env!`/`option_env!` count.
- **Fact**:
  `EnvVariableReadFact { name, isAlias, line, symbolId?, expression }`.
  `expression` is the whitespace-collapsed read, widened to its `??` / `||` /
  `or` parent so an inline default is part of it. Capped at 200 characters.
- **Channel**: `FileExtraction.envVariableReads`, produced by a kernel facet
  pass wired once in `composeExtractionWalker`, so a language with a walker gets
  it without registering anything.
- **Storage** (migration 076): `cg_env_variable_reads` (file-scoped, like
  `cg_symbols_edges_field`) and `cg_env_sample_names (rel_path, name)`.
- **Mentions**: backtick spans holding exactly one env-shaped name (optionally
  `NAME=value`), and assignment lines in fenced blocks (`X=`, `export X=`,
  `X:`). Changelog documents yield none.
- **Verdict of a mention**, in order:
  1. in the read inventory, aliases included → edge, `kind: "env"`;
  2. present as a word in any tracked non-doc file, tests included → ignored;
  3. its first segment is shared by at least 2 inventory names → broken,
     `kind: "env"`;
  4. otherwise ignored. No git → step 3 never fires.
- **Undocumented**: a non-alias read with no env edge from a live doc and no
  entry in an env sample file (`.env.example`, `.env.sample`, `.env.template`,
  `.env.*.sample`, `*.env.example`). OS and toolchain names (`PATH`, `HOME`,
  `CARGO_*`, ...) are dropped. A row whose family has a documented member sorts
  first and carries `familyDocumented: true`.
- **Dirty**: drift target `env\0<NAME>`, hashed over the sorted unique
  `expression` values of its reads. Moving a read between files is not drift.

## Tasks

| Task              | Scope                                                                                                 | Depends on |
| ----------------- | ----------------------------------------------------------------------------------------------------- | ---------- |
| T1 Read facts     | kernel pass, all walkers, inert files, walker versions                                                | -          |
| T2 Storage        | migration 076, DuckDB store, daemon port, sink write                                                  | -          |
| T3 Doc references | mention extraction, inventory, edges, broken rows, resolution keys, `env` drift target, revision bump | T1, T2     |
| T4 Surfaces       | `review_docs` `undocumentedEnv`, prime line, `review_changes`                                         | T3         |
| T5 Guidance       | doc-audit skill adds missing rows, docs, navigators, eval cases                                       | T4         |
| T6 Validation     | live run on tea-rags, read-only probes on other corpora, defects, merge                               | T5         |

Indexes built before this change have no read facts. A reader must answer "not
built" for them, never "everything is undocumented".
