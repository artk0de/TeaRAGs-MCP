import type { LanguageSupportVersions } from "../../../contracts/types/language.js";
import type { ChunkSetBumpScopes } from "../../../contracts/types/rechunk.js";

/**
 * Pseudo-language whose stamp vouches for every language at once. Defined in
 * contracts so the maintenance domain can compare it without importing this
 * one; re-exported here because this is where its numbers live.
 */
export { SHARED_LANGUAGE } from "../../../contracts/types/language.js";

/**
 * Versions of the sources every language vertical runs through. Bumped by
 * `.claude/rules/index-format-versions.md`; pinned by version-pins.test.ts.
 *
 * walker 2: the kernel gained return inference (4906f4fcc), type-fact channels
 * (fd51e5ce2), package re-export following (b88dd636b) and entry-narrowing
 * (2c321ba26) after every existing index stamped its languages at walker 1 —
 * edges moved for every language and no per-language number said so.
 *
 * walker 3: the resolution runner hands each file the run-global
 * `classAncestors` / `classPrependedAncestors` / `classExtends` and include-by
 * index of its own language FAMILY (bd tea-rags-mcp-nbf8q). One bare-name map
 * let a TypeScript `Error` answer `super`, the MRO and the include-by index for
 * a Ruby `Error`, so any polyglot index can hold edges resolved on another
 * language's hierarchy, whichever language the caller was.
 *
 * walker 4: the runner also hands each file its family's `functionReturnTypes`,
 * `structuredReturnTypes` and CHA hierarchy view (bd tea-rags-mcp-qea83). A Go
 * method `get` typed a Ruby `get`'s result, a Python `Store#load` answered for
 * a Ruby one, and a TypeScript `Error`'s subclasses joined a Ruby `Error`'s
 * cone. Bumped past an unreleased 3 because an index a worktree build already
 * stamped at 3 still holds those edges.
 *
 * codegraphSchema 2: `cg_symbols` gained `start_line` / `end_line` (migration
 * 024) and every writer of `codegraph.symbols.chunk.*` now maps a chunk to its
 * owner through one rule (bd tea-rags-mcp-9i2ow). Payload already on disk was
 * written under two disagreeing mappings, the heal reaches only symbols whose
 * signals move, and only a walk fills the new columns — so every index needs
 * `--force-enrichments codegraph`, across all languages.
 *
 * walker 5: `cg_symbols_edges_file` gained `imported_export_names` /
 * `reexported_export_names` (migration 030, bd tea-rags-mcp-r8hme.2). The
 * import→file engine and the runner's per-target dedupe carry them onto the
 * edge, unioned over every import of one target. No edge moves; only a walk
 * fills the columns, so the facade check reads the file-level rule until
 * `--force-enrichments codegraph` runs. `codegraphSchema` stays at 2: this
 * walker bump already routes every index to that same whole-collection
 * recompute, and a second axis would name the same remedy twice.
 *
 * The type-abstractness census (bd tea-rags-mcp-r8hme.8) — every language's
 * walker counts abstract / concrete type declarations per file, persisted on
 * `cg_symbols_files` (migration 032) for the main-sequence detector — ships
 * under this release's walker 5 and re-pins the digests without bumping
 * again. Only a walk fills the columns; until the release's
 * `--force-enrichments codegraph` runs, the detector reports those components
 * `unmeasured`.
 *
 * chunking 2 is this release's ONE chunking bump, shared by two changes:
 *   - an oversized symbol is cut on its statement boundaries into
 *     `#part1..#partN` parts, numbered once, each prefixed with its enclosing
 *     context instead of overlapping raw lines; markdown sections are cut
 *     between blocks and the character fallback between syntax-neutral units
 *     (bd tea-rags-mcp-y5vx4, tea-rags-mcp-308ff);
 *   - test files are chunked by EXAMPLE (bd tea-rags-mcp-msv3l, epic
 *     tea-rags-mcp-phftd) — `kernel/test-scope-chunks.ts` emits one chunk per
 *     example with the id `<top>.<scope>.<example>` and a `test_scope`
 *     parentType, and the engine honours a hook-provided parentType.
 * Every language's test-chunker migration onto the kernel shipped in the same
 * release lands under it and re-pins its own `chunking` digest without bumping
 * again. The chunk set moves in every language and no narrower drift scope is
 * declared, so every index needs `tea-rags index-codebase --force`.
 */
// walker 14: bd tea-rags-mcp-58rsl — inferred parameter bounds do not authorize ambiguous subtype families.
export const sharedVersions: LanguageSupportVersions = {
  // chunking 3, bd tea-rags-mcp-nu05a: a heading-less markdown document and an
  // oversized preamble are split under maxChunkSize instead of emitted whole.
  // Only markdown files move — scoped in `sharedChunkSetBumpScopes`.
  // chunking 4 (one unscoped bump for the release — plain `--force`):
  //   - bd tea-rags-mcp-1xnij: `.tsx` files are chunked under the `tsx` grammar
  //     instead of the plain `typescript` one (JSX parsed into ERROR nodes and
  //     the component was never chunked), and every code file gains its MODULE
  //     remainder — the top-level statements no chunk carried (a
  //     `const loaders = { … }` beside a function was dropped whole).
  //   - bd tea-rags-mcp-8gbh3: small markdown h1/h2 sections share a chunk with
  //     their siblings and a section under 50 chars joins a neighbour instead of
  //     being dropped.
  //   - bd tea-rags-mcp-5xpq4: test setup is stored once per scope, packed
  //     across consecutive scopes with per-member scope spans; tiny examples are
  //     grouped instead of dropped.
  //   - bd tea-rags-mcp-g5i0a: adjacent examples of one scope are packed into
  //     one test chunk up to 1500 chars, each member addressable by its id,
  //     own line range and row count.
  // chunking 5: Rust attribute and nested-impl context are now preserved by
  // the shared tree-sitter chunker (tea-rags-mcp-2g2og.8), alongside the
  // existing release-wide chunking changes above.
  // chunking 6, bd tea-rags-mcp-6xdwe: a non-blank file never yields zero
  // chunks — a small file the 50-char gate emptied becomes ONE whole-file
  // chunk — and a remainder under the floor rides in its nearest chunk instead
  // of being dropped. Only small files and files with tiny top-level / member
  // statements move, but no narrower scope can name them, so plain `--force`.
  // Same chunking 6, bd tea-rags-mcp-30qdc: the engine composes a body chunk's
  // `declaredMethodMembers` into `memberSymbolIds`; only Ruby declares them, so
  // every other language's output is byte-identical.
  // Same chunking 6, bd tea-rags-mcp-mpen8: a top-level statement a chunk only
  // partly carries (a function inside a top-level `if`, an ambient
  // `declare module` with non-chunkable members) adds its unowned rows to the
  // module remainder instead of losing them.
  // Same chunking 6, bd tea-rags-mcp-mfnvp: a below-floor remainder is hosted
  // line by line by the ADJACENT chunk — for a container, one of its own
  // members — so a nested container's member chunk no longer takes the outer
  // class's `private` and its span no longer runs over the outer methods.
  // Same chunking 6, bd tea-rags-mcp-5ndal / 0k8zt: every row has one owning
  // chunk — a single-line node's `endLine` is its own row (it claimed the next
  // statement's row), the character fallback's overlap is content, not a claim,
  // and a leaf value-class container opens with its `Const =` assignment row.
  // Same chunking 6: a top-level leaf chunk opens with the comment rows
  // `LanguageChunkerHooks.leadingCommentRows` names; only Ruby declares it, so
  // every other language's output is byte-identical.
  // chunking 7, bd tea-rags-mcp-adt4d (6 shipped in v1.53.0): a scope's setup
  // chunk (`kernel/test-scope-chunks.ts`) holds its setup and other lines in
  // source order, and one over the content budget carries the source line of
  // each row, so the engine's hard-cap split gives each part the span of the
  // rows it holds — counting rows down from `startLine` read the container
  // header as a source row and dropped the first row of a comment block under
  // `describe … do`, plus the tail of a setup that skips blank lines or child
  // scopes. Unscoped: Rake namespaces and inline test blocks (Rust
  // `#[cfg(test)]`, Vitest in-source) run the same kernel outside test files.
  // Same chunking 7, bd tea-rags-mcp-7m6lf: markdown heading text keeps its
  // inline code spans (`### Recipe \`x\`` → `Recipe x`, was `Recipe `), so
  // only markdown chunks whose headings carry inline code move.
  chunking: 7,
  // walker 3: release v1.44.2 shipped shared walker 2 and a release cycle gets
  // ONE bump, so the branch-local 3..5 collapse into 3. Same walker 3, bd
  // tea-rags-mcp-r8hme.12: the resolution runner resolves `typeOnlyImports`
  // into `GraphEdges.typeOnlyFileEdges`. Same walker 3, bd
  // tea-rags-mcp-39xca.14: the barrier derives `structural` hierarchy rows
  // (`kernel/structural-conformance.ts`), so the CHA cone reaches implementers
  // no `implements` / subclass clause names. Same walker 3, bd
  // tea-rags-mcp-7t2ee: the runner records each file's hierarchy dependencies
  // (`cg_hierarchy_dependencies`, migration 039) so an incremental run
  // re-resolves the unchanged callers whose cone moved. No edge of a full run
  // moves; only a walk fills the table, which this walker's
  // `--force-enrichments codegraph` already does — so `codegraphSchema` stays.
  // walker 4, bd tea-rags-mcp-89k7k.31: the resolution runner merges resolved
  // type-only imports into `GraphEdges.fileEdges` (callWeight 0 — no method
  // edge behind them) beside the dedicated `typeOnlyFileEdges` channel, so
  // fanIn / instability / transitiveImpact count compile-time dependencies.
  // No table shape moves — the edges land in existing `cg_symbols_edges_file`
  // rows — so `codegraphSchema` stays.
  // walker 5, bd tea-rags-mcp-0qaht.64: the cone declines a receiver whose
  // type the locator's `isProjectType` says the project does not declare when
  // a project class extends it (not `implements`), so a library receiver
  // (`Map`, `Rack::Response`) no longer fans to the one project override.
  // walker 6, bd tea-rags-mcp-44cpv (c-1=a): the census facet grows the shared
  // behaviour-free fold (`isBehaviourFreeClassBody`) — a class whose members
  // are only a constructor, fields and accessors counts in neither bucket. The
  // languages that read it (typescript, javascript, python, java, ruby, swift)
  // bump their own walker too; go and rust keep their reading.
  // walker 7, bd tea-rags-mcp-2g2og.28: extraction merges preserve own
  // prototype-named keys in local bindings and nested maps across languages.
  // walker 8, bd tea-rags-mcp-q1g6s.10: a union fan-out edge's confidence is
  // the arms reaching its target over every nominal arm (a missed arm no
  // longer lifts a lone hit to 1), and a class method's bare self reads are no
  // self-dispatch hooks.
  // walker 9: every union arm reaching one symbol is exact; partial agreement stays cone (bd zb9l2).
  // 10: absolute type references retain lookup provenance until declaration materialization (rseza).
  // 11: union agreement identifies a declaration by its file and symbol (zb9l2).
  // 12: association reference scope persists beside its canonical spelling until materialization (nlgnr).
  // 13: extraction merges retain explicit association declaration provenance (nlgnr).
  // walker 15: lone include hosts redirect only explicit delegated members (bd spei3).
  // walker 16: every composed walker collects env variable reads into
  // `envVariableReads` (bd rgogz). The languages bump their own walker too.
  walker: 16,
  codegraphSchema: 2,
};

/**
 * Which files each shared chunk-set bump touched (bd tea-rags-mcp-j4oww) — the
 * `*` half of `LanguageCapability.chunkSetBumpScopes`. A `sharedVersions.chunking`
 * revision with no entry here is unscoped and routes to the plain `--force`; one
 * that changed only test chunking declares `{ testFile: "only" }` under its
 * revision, and the drift report names the scoped force instead.
 */
export const sharedChunkSetBumpScopes: ChunkSetBumpScopes = {
  chunking: { 3: { fileExtensions: [".md", ".markdown"] } },
};
