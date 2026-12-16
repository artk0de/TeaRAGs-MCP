# Project config dir (`.tea-rags/`) — Implementation Plan (part 1 of 4)

> **For agentic workers:** REQUIRED SUB-SKILL: Use dinopowers:executing-plans
> (wraps superpowers:executing-plans / subagent-driven-development). Steps use
> checkbox (`- [ ]`) syntax for tracking.

**Goal:** a project's index settings live in `<project>/.tea-rags/config.yml` (+
`config.local.yml`), outrank the registry and the env, and an index's embedding
identity can only change through a rebuild. `tea-rags init` writes the dir from
the registry stamp.

**Architecture:** a filesystem adapter `ProjectConfigDir` reads one named file
plus its `.local.yml` overlay and validates env keys against
`REGISTRY_ENV_GROUPS`. Precedence switches from the ambient ROLE (`invocation` /
`server`) to a run MODE (`rebuild` / `live`) whose mechanics are exactly the two
existing branches of `outerEnvForRegistryStamp`; a project-config layer is
applied on top, with the identity exception and a drift report. The scanner
gains the `.tea-rags/.contextignore*` layer.

**Tech stack:** TypeScript (ESM, `.js` import suffixes), vitest, `yaml`,
commander CLI.

**Spec:**
`docs/superpowers/specs/2026-12-15-project-config-collections-federated-design.md`
§1, §2, §5, BREAKING. The later parts get their own plans once this one merges:
part 2 `collections.yml` (bd tea-rags-mcp-fl2q), part 2b collections skill +
wizard (bd tea-rags-mcp-ghdvs), part 3 federated + groups (bd
tea-rags-mcp-a9b3).

## Global Constraints

- Existing tests are immutable: only ADD `describe` / `it` blocks, fixtures and
  helpers. Owner-named exception (spec §2): tests pinning "an `invocation` env
  beats the registry stamp" for a NON-rebuild run change, each listed with its
  hunk in the Task report. b91f5 identity pins and o0qsw server pins stay.
- Domain boundaries (`.claude/rules/domain-boundaries.md`): domains import only
  `contracts` / `primitives` / `adapters`. `ProjectConfigDir` is an adapter
  (`src/core/adapters/filesystem/`); the registry domain receives a parsed
  `ProjectConfigEnv`, it never reads files.
- `src/core/contracts/types/registry.ts` is a hub (fanIn 49, transitiveImpact
  321): additive changes only.
- `EmbeddingModelGuard` is untouched: same error type, message, remedy.
- YAML lists in docs, templates and fixtures use block form (`- item`), never
  flow form `[a, b]` (owner, 2026-12-15).
- Names are fixed: `ProjectConfigDir`, `ProjectConfigEnv`, `ProjectEnvMode`,
  `outerEnvForProjectStamp`, `applyProjectConfigEnv`, `EmbeddingIdentityDrift`,
  `ProjectConfigError`. Naming: MISFIT → plan uses the lexicon suggestion;
  NEW_TERM → project term (topTerms / concept.terms) if same meaning, else
  one-line justification in the Task. (Checked 2026-12-15: `ProjectConfigDir`
  NEW_TERM — a directory of config files is the thing itself; no project term
  covers it.)
- Commit subjects carry the bead id: `(fl2q.1.N)` in the templates below is the
  Task's own bead from its heading. BREAKING lands in Task 4 only:
  `feat(config)!:` with a `BREAKING CHANGE:` footer.
- Silo files (`env-resolution.ts`, `env-replay.ts`, `project-ingest-factory.ts`
  — 100% one owner): commits touching them carry a `Why:` line
  (`silo-pairing.md`).
- Per-agent gate: targeted vitest files, `npx tsc --noEmit`,
  `npx eslint <files>`. `npm run test:coverage` runs ONCE on main after all
  merges (orchestrator, Task 8).
- Proven templates (`extract-project-patterns`) were not collected at plan time
  because the embedding host was down (2026-12-15). `dinopowers:executing-plans`
  runs them per Task before the first edit.

## Impact notes (tea-rags enrichment, rerank blastRadius via rank_chunks — embeddings were down)

| File                                                         | dominantAuthor | commitCount | ageDays | bugFixRate | taskIds                            |
| ------------------------------------------------------------ | -------------- | ----------- | ------- | ---------- | ---------------------------------- |
| src/core/contracts/types/registry.ts                         | artk0de (97%)  | 27          | 11      | —          | 9vpnz, xi2r9, h4l6k, y1ynz, … (12) |
| src/core/api/internal/ops/explore-ops.ts                     | artk0de (100%) | 93          | 2       | —          | b91f5, xi2r9, zkd96, … (29)        |
| src/core/domains/maintenance/registry/env-resolution.ts      | artk0de (100%) | 19          | 11      | 58%        | o0qsw, 9vpnz, k8gac, pmfm4, … (12) |
| src/core/domains/maintenance/registry/env-replay.ts          | artk0de (100%) | 7           | 41      | 71%        | b91f5, o0qsw, pmfm4, 9vpnz         |
| src/core/domains/maintenance/registry/collection-registry.ts | artk0de (93%)  | 29          | 16      | 38%        | xi2r9, h4l6k, y1ynz, … (8)         |
| src/bootstrap/project-ingest-factory.ts                      | artk0de (100%) | 8           | 4       | —          | b91f5, o0qsw, pmfm4, zkd96, …      |
| src/bootstrap/registry-collection-embeddings-resolver.ts     | —              | —           | —       | —          | — (b91f5 lineage)                  |
| src/core/domains/ingest/pipeline/scanner.ts                  | artk0de (41%)  | 17          | 11      | —          | vx81b, d9w4o                       |
| src/cli/config/loader.ts                                     | artk0de (100%) | 1           | 239     | —          | —                                  |

**Coordinated change candidates:**

- o0qsw / b91f5 / pmfm4 → `env-replay.ts`, `env-resolution.ts`,
  `project-ingest-factory.ts`: Tasks 2–4 change them in that order; Task 2 keeps
  the old role API as a delegating shim so every intermediate commit is green.
- 9vpnz → `registry.ts`, `env-resolution.ts`, `env-replay.ts`: Task 2 adds the
  mode type next to the role type; no field of `CollectionEntry` changes in
  part 1.

**High blast radius:** `registry.ts` (hub) — untouched by part 1;
`explore-ops.ts` (fanOut 35, unstable) — untouched by part 1 (part 3 owns it);
`env-resolution.ts` (bugFixRate 58) — Task 2 lands the precedence matrix first.

## File structure

| File                                                                | Responsibility                                                       |
| ------------------------------------------------------------------- | -------------------------------------------------------------------- |
| `src/core/contracts/types/project-config.ts` (create)               | `ProjectConfigEnv`, `ProjectConfigSource`, `EmbeddingIdentityDrift`  |
| `src/core/adapters/filesystem/project-config-dir.ts` (create)       | read `<name>.yml` + `<name>.local.yml`, validate `env`               |
| `src/core/adapters/filesystem/project-config-errors.ts` (create)    | `ProjectConfigError`                                                 |
| `src/core/domains/maintenance/registry/env-replay.ts` (modify)      | `ProjectEnvMode`, `outerEnvForProjectStamp`, `applyProjectConfigEnv` |
| `src/core/domains/maintenance/registry/env-resolution.ts` (modify)  | `resolveProjectEnv`                                                  |
| `src/bootstrap/project-ingest-factory.ts` (modify)                  | mode per call, project config layer                                  |
| `src/bootstrap/registry-collection-embeddings-resolver.ts` (modify) | live mode + project config for the query path                        |
| every other `resolveRegistryEnv(` caller (modify)                   | choose a mode (Task 4 / 5 table)                                     |
| `src/core/domains/ingest/pipeline/scanner.ts` (modify)              | `.tea-rags/.contextignore`, `.tea-rags/.contextignore.local`         |
| `plugins/tea-rags-setup/scripts/contextignore.mjs` (modify)         | write `.tea-rags/.contextignore.local`                               |
| `src/core/api/internal/ops/project-config-ops.ts` (create)          | `init` use case                                                      |
| `src/cli/commands/init.ts` (create)                                 | `tea-rags init`                                                      |
| `src/cli/config/loader.ts` + its test (delete, Task 6)              | dead loader replaced by `ProjectConfigDir`                           |
| `website/docs/...` (modify, Task 7)                                 | config dir, precedence, init, BREAKING                               |

---

### Task 1: `ProjectConfigDir` adapter + contract types (bd tea-rags-mcp-fl2q.1.1)

**Files:**

- Create: `src/core/contracts/types/project-config.ts`
- Create: `src/core/adapters/filesystem/project-config-dir.ts`
- Create: `src/core/adapters/filesystem/project-config-errors.ts`
- Test: `tests/core/adapters/filesystem/project-config-dir.test.ts`

**Interfaces — Produces:**

```ts
// contracts/types/project-config.ts
export type ProjectConfigSource = "config.yml" | "config.local.yml";
export interface ProjectConfigEnv {
  /** Canonical registry env keys → string values, local overlay applied. */
  env: Record<string, string>;
  /** Which file each key's winning value came from. */
  sourceOf: Record<string, ProjectConfigSource>;
}
export interface EmbeddingIdentityDrift {
  key: string; // canonical, e.g. "EMBEDDING_MODEL"
  declared: string;
  indexed: string;
  source: ProjectConfigSource | "env";
}

// adapters/filesystem/project-config-dir.ts
export const PROJECT_CONFIG_DIR_NAME = ".tea-rags";
export type ProjectConfigFileName = "config" | "collections";
export interface ProjectConfigDirFs {
  readFile(path: string): string | null; // null = absent
}
export class ProjectConfigDir {
  constructor(root: string, fs?: ProjectConfigDirFs);
  readonly dir: string; // <root>/.tea-rags
  pathOf(name: ProjectConfigFileName, local?: boolean): string;
  /** base ⊕ local: nested maps merge key by key; scalars and lists in local replace. {} when both absent. */
  read(name: ProjectConfigFileName): Record<string, unknown>;
  /** `env` of config.yml ⊕ config.local.yml, validated. Empty env when absent. Throws ProjectConfigError. */
  readEnv(): ProjectConfigEnv;
}
```

- [ ] **Step 1 (RED):** tests with an in-memory `ProjectConfigDirFs`:
  - absent dir → `read("config")` = `{}`, `readEnv()` =
    `{ env: {}, sourceOf: {} }`;
  - `config.yml` `env: { INGEST_CHUNK_SIZE: 2000 }` →
    `env.INGEST_CHUNK_SIZE === "2000"` (numbers and booleans stringified),
    source `config.yml`;
  - `config.local.yml` `env: { EMBEDDING_BASE_URL: http://h:1 }` merges with the
    base map; a key in both → local wins, `sourceOf` = `config.local.yml`;
  - deprecated alias `OLLAMA_URL` → stored under canonical `EMBEDDING_BASE_URL`;
  - `OPENAI_API_KEY` → `ProjectConfigError` whose message names the key, the
    file and says secrets are never read from project config;
  - `DEBUG` and `FOO_BAR` → `ProjectConfigError` "unknown key";
  - `env` that is a list or scalar → `ProjectConfigError` "env must be a map";
  - invalid YAML → `ProjectConfigError` carrying the file path (never a silent
    `{}`: a broken committed config must be loud);
  - `read("collections")` merges nested maps: base `collections.docs.include`
    list + local `collections.docs.env` map → both present; local `include`
    replaces base `include` (lists replace).
- [ ] **Step 2:**
      `npx vitest run tests/core/adapters/filesystem/project-config-dir.test.ts`
      → FAIL (module missing).
- [ ] **Step 3 (GREEN):** implement.

```ts
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { parse } from "yaml";

import { REGISTRY_ENV_GROUPS } from "../../contracts/registry-env-groups.js";
import type {
  ProjectConfigEnv,
  ProjectConfigSource,
} from "../../contracts/types/project-config.js";
import { ProjectConfigError } from "./project-config-errors.js";

export const PROJECT_CONFIG_DIR_NAME = ".tea-rags";

const nodeFs: ProjectConfigDirFs = {
  readFile: (path) => (existsSync(path) ? readFileSync(path, "utf-8") : null),
};

/** spelling → canonical, derived from the one contract table. */
const CANONICAL_BY_SPELLING: ReadonlyMap<string, string> = new Map(
  REGISTRY_ENV_GROUPS.flatMap((g) =>
    [g.canonical, ...g.aliases].map((s) => [s, g.canonical] as const),
  ),
);

const isSecret = (key: string): boolean => /_API_KEY$/.test(key);

export class ProjectConfigDir {
  readonly dir: string;
  constructor(
    root: string,
    private readonly fs: ProjectConfigDirFs = nodeFs,
  ) {
    this.dir = join(root, PROJECT_CONFIG_DIR_NAME);
  }

  pathOf(name: ProjectConfigFileName, local = false): string {
    return join(this.dir, local ? `${name}.local.yml` : `${name}.yml`);
  }

  read(name: ProjectConfigFileName): Record<string, unknown> {
    return mergeConfig(
      this.parseFile(this.pathOf(name)),
      this.parseFile(this.pathOf(name, true)),
    );
  }

  readEnv(): ProjectConfigEnv {
    const out: ProjectConfigEnv = { env: {}, sourceOf: {} };
    for (const local of [false, true]) {
      const path = this.pathOf("config", local);
      const source: ProjectConfigSource = local
        ? "config.local.yml"
        : "config.yml";
      const raw = this.parseFile(path).env;
      if (raw === undefined) continue;
      if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
        throw new ProjectConfigError(
          path,
          "env must be a map of canonical registry env keys",
        );
      }
      for (const [key, value] of Object.entries(
        raw as Record<string, unknown>,
      )) {
        if (isSecret(key))
          throw new ProjectConfigError(
            path,
            `${key}: secrets are never read from project config — keep them in the environment`,
          );
        const canonical = CANONICAL_BY_SPELLING.get(key);
        if (!canonical)
          throw new ProjectConfigError(
            path,
            `${key}: unknown key — project config accepts registry env keys only`,
          );
        if (value === null || typeof value === "object")
          throw new ProjectConfigError(
            path,
            `${key}: value must be a string, number or boolean`,
          );
        out.env[canonical] = String(value);
        out.sourceOf[canonical] = source;
      }
    }
    return out;
  }

  private parseFile(path: string): Record<string, unknown> {
    const text = this.fs.readFile(path);
    if (text === null) return {};
    let parsed: unknown;
    try {
      parsed = parse(text);
    } catch (error) {
      throw new ProjectConfigError(
        path,
        `invalid YAML — ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    if (parsed === null || parsed === undefined) return {};
    if (typeof parsed !== "object" || Array.isArray(parsed))
      throw new ProjectConfigError(path, "top level must be a map");
    return parsed as Record<string, unknown>;
  }
}

/** Nested maps merge key by key; anything else in `local` replaces. */
function mergeConfig(
  base: Record<string, unknown>,
  local: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(local)) {
    const prev = out[key];
    out[key] = isMap(prev) && isMap(value) ? mergeConfig(prev, value) : value;
  }
  return out;
}

const isMap = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);
```

`ProjectConfigError` (pattern: typed errors with a hint, e.g.
`LlamaServerPoolStartError`):
`constructor(readonly file: string, detail: string)`, message
`${file}: ${detail}`.

- [ ] **Step 4:** tests PASS; `npx tsc --noEmit`; `npx eslint` on the three
      files.
- [ ] **Step 5:** commit
      `feat(config): ProjectConfigDir reads .tea-rags/<name>.yml with a .local overlay (fl2q.1.N)`.

### Task 2: Run-mode precedence core (silo — matrix first) (bd tea-rags-mcp-fl2q.1.2)

**Files:**

- Modify: `src/core/domains/maintenance/registry/env-replay.ts`
  (`outerEnvForRegistryStamp`, new `ProjectEnvMode`, `outerEnvForProjectStamp`,
  `applyProjectConfigEnv`)
- Modify: `src/core/domains/maintenance/registry/env-resolution.ts` (new
  `resolveProjectEnv`; `resolveRegistryEnv` delegates)
- Modify: the `api` barrel that re-exports `resolveRegistryEnv` /
  `AmbientEnvRole` (find with
  `find_symbol(contains: ["AmbientEnvRole"], pathPattern: "src/core/api/**")`) —
  add the new names
- Test: `tests/core/domains/maintenance/registry/env-replay.test.ts` (add
  blocks),
  `tests/core/domains/maintenance/registry/project-env-precedence.test.ts`
  (create)

**Interfaces — Consumes:** `ProjectConfigEnv`, `EmbeddingIdentityDrift` (Task
1). **Produces:**

```ts
/** `rebuild` — first index of a collection, --force / forceReindex: env applies. `live` — everything else: the stamp holds. */
export type ProjectEnvMode = "live" | "rebuild";

/** live ≡ today's `server` branch, rebuild ≡ today's `invocation` branch. */
export function outerEnvForProjectStamp(
  stamp,
  ambient,
  mode: ProjectEnvMode,
): NodeJS.ProcessEnv | Record<string, string>;
/** Kept until Task 5 removes the last caller: server → live, invocation → rebuild. */
export function outerEnvForRegistryStamp(stamp, ambient, role: AmbientEnvRole); // delegates

/** Lays project config over a resolved overlay. live: identity keys that differ from the stamp are dropped with their endpoints and reported. */
export function applyProjectConfigEnv(input: {
  overlay: Record<string, string>;
  projectConfig: ProjectConfigEnv;
  stamp: Readonly<Record<string, string>>;
  mode: ProjectEnvMode;
}): {
  overlay: Record<string, string>;
  identityDrift: EmbeddingIdentityDrift[];
};

/** resolveRegistryEnv + project config + env identity drift, one call. */
export function resolveProjectEnv(
  entry: CollectionEntry | null,
  ambient: NodeJS.ProcessEnv | Record<string, string>,
  mode: ProjectEnvMode,
  projectConfig?: ProjectConfigEnv,
): { overlay: Record<string, string>; identityDrift: EmbeddingIdentityDrift[] };
```

- [ ] **Step 1 (RED) — precedence matrix** in `project-env-precedence.test.ts`,
      one `it` per row, stamp / ambient / config fixtures inline. Index-shaping
      group = `INGEST_CHUNK_SIZE`, runtime group =
      `INGEST_PIPELINE_CONCURRENCY`, identity = `EMBEDDING_MODEL` +
      `EMBEDDING_BASE_URL`:

  | mode    | stamp        | env                            | config.yml | config.local | expected winner                | drift      |
  | ------- | ------------ | ------------------------------ | ---------- | ------------ | ------------------------------ | ---------- |
  | live    | chunk 4500   | 2000                           | —          | —            | 4500 (stamp)                   | —          |
  | rebuild | chunk 4500   | 2000                           | —          | —            | 2000 (env)                     | —          |
  | live    | chunk 4500   | 2000                           | 3000       | —            | 3000 (config)                  | —          |
  | live    | chunk 4500   | —                              | 3000       | 3500         | 3500 (local)                   | —          |
  | rebuild | chunk 4500   | 2000                           | 3000       | —            | 3000 (config over env)         | —          |
  | live    | conc 4       | 8                              | —          | —            | 8 (runtime: env)               | —          |
  | live    | conc 4       | 8                              | 6          | —            | 6 (runtime: config)            | —          |
  | live    | model A      | model B                        | —          | —            | A, env endpoint dropped        | env B≠A    |
  | live    | model A      | —                              | model B    | —            | A, config endpoint dropped     | config B≠A |
  | rebuild | model A      | model B                        | —          | —            | B                              | —          |
  | rebuild | model A      | model B                        | model C    | —            | C                              | —          |
  | live    | model A      | model A                        | model A    | —            | A, config endpoint applies     | —          |
  | live    | — (no entry) | chunk 2000                     | —          | —            | 2000 (nothing stamped to hold) | —          |
  | live    | chunk 4500   | `CODE_CHUNK_SIZE`=2000 (alias) | —          | —            | 4500; alias group dropped      | —          |

  Negative controls: a key only in env and not in the stamp applies in live (row
  13); a config value equal to the stamp produces no drift (row 12).

- [ ] **Step 2 (RED) — shim pins** in `env-replay.test.ts` (ADD a block):
      `outerEnvForRegistryStamp(s, a, "server")` deep-equals
      `outerEnvForProjectStamp(s, a, "live")`; `"invocation"` equals
      `"rebuild"`.
- [ ] **Step 3:** `npx vitest run tests/core/domains/maintenance/registry/` →
      new tests FAIL, existing PASS.
- [ ] **Step 4 (GREEN):** move the body of `outerEnvForRegistryStamp` into
      `outerEnvForProjectStamp` with `if (mode === "rebuild") return ambient;`;
      the old function becomes
      `return outerEnvForProjectStamp(stamp, ambient, role === "server" ? "live" : "rebuild");`.
      `applyProjectConfigEnv`:

```ts
export function applyProjectConfigEnv({
  overlay,
  projectConfig,
  stamp,
  mode,
}: ApplyProjectConfigEnvInput) {
  const out = { ...overlay };
  const identityDrift: EmbeddingIdentityDrift[] = [];
  const identityHeld =
    mode === "live" &&
    [...EMBEDDING_IDENTITY_KEYS].some((key) => {
      const declared = projectConfig.env[key];
      const indexed = stamp[key];
      if (
        declared === undefined ||
        indexed === undefined ||
        declared === indexed
      )
        return false;
      identityDrift.push({
        key,
        declared,
        indexed,
        source: projectConfig.sourceOf[key] ?? "config.yml",
      });
      return true;
    });
  for (const [key, value] of Object.entries(projectConfig.env)) {
    if (
      identityHeld &&
      (EMBEDDING_IDENTITY_KEYS.has(key) || EMBEDDING_ENDPOINT_KEYS.has(key))
    )
      continue;
    for (const member of registryEnvGroupMembers(key)) delete out[member];
    out[key] = value;
  }
  return { overlay: out, identityDrift };
}
```

`resolveProjectEnv` = the body of `resolveRegistryEnv` with `mode`, then: in
live mode, an ambient identity value that differs from the stamp is reported as
`{ source: "env" }` drift (compute before replay, using `firstSetValue` over the
group members), then `applyProjectConfigEnv`. `resolveRegistryEnv` keeps its
signature and returns
`resolveProjectEnv(entry, ambient, role === "server" ? "live" : "rebuild").overlay`.

- [ ] **Step 5:** tests PASS (old and new); `npx tsc --noEmit`; eslint.
- [ ] **Step 6:** commit
      `feat(config): run-mode precedence with a project-config layer and identity drift (fl2q.1.N)`
      with a `Why:` line (silo: env-replay.ts / env-resolution.ts).

### Task 3: `.tea-rags/.contextignore` layer (scanner + setup wizard script) (bd tea-rags-mcp-fl2q.1.3)

**Files:**

- Modify: `src/core/domains/ingest/pipeline/scanner.ts`
  (`FileScanner#loadIgnorePatterns`)
- Modify: `plugins/tea-rags-setup/scripts/contextignore.mjs`,
  `plugins/tea-rags-setup/skills/install/SKILL.md` (Step 2 path, Step 4
  `Ignore:` line, `Cancel` sentence)
- Test: `tests/core/domains/ingest/pipeline/scanner.test.ts` (add blocks — find
  the scanner's existing test file with
  `find_symbol(contains: ["loadIgnorePatterns"], pathPattern: "tests/**")`); the
  script's test under `tests/plugins/` or `tests/scripts/` (same lookup on
  `contextignore.mjs`)
- Eval: `.claude-plugin/.benchmarks/` — one wizard case (Step 2 writes into
  `.tea-rags/`), one control (no `.tea-rags` dir yet → created)

- [ ] **Step 1 (RED):** scanner tests on a temp dir: root `.contextignore` has
      `docs/`, `.tea-rags/.contextignore` has `!docs/keep.md` → `docs/keep.md`
      scanned, `docs/other.md` not; `.tea-rags/.contextignore.local` `secret/` →
      excluded; no `.tea-rags/` dir → behaviour identical to today (negative
      control). Codegraph parity: the matcher the scanner exposes
      (`FileSignalOptions.ignoreFilter`) ignores the same paths.
- [ ] **Step 2:** run → FAIL.
- [ ] **Step 3 (GREEN):** extend the list in `loadIgnorePatterns`, after
      `.contextignore.local`:

```ts
const ignoreFiles = [
  ".gitignore",
  ".dockerignore",
  ".npmignore",
  ".contextignore",
  ".contextignore.local",
  join(PROJECT_CONFIG_DIR_NAME, ".contextignore"),
  join(PROJECT_CONFIG_DIR_NAME, ".contextignore.local"),
];
```

Import `PROJECT_CONFIG_DIR_NAME` from the Task 1 adapter (ingest → adapters is
allowed). Update the method's docblock order list (step 3 gains the two files).

- [ ] **Step 4:** script: write to `<project>/.tea-rags/.contextignore.local`,
      `mkdir -p` the dir; when a root `.contextignore.local` exists and the new
      one does not, keep reading the root one for `kept` and never delete it.
      Moving files is `init`'s job, not the wizard's. Test: output path,
      idempotent re-run, user lines preserved.
- [ ] **Step 5:** `SKILL.md`: Step 2 text → `.tea-rags/.contextignore.local`;
      plan block `Ignore:` line →
      `.tea-rags/.contextignore.local +<added count> patterns`; `Cancel`
      sentence path. Run `npm run gen:plugins`.
- [ ] **Step 6:** tests PASS; tsc; eslint; run the two eval cases (`AGENTS.md`
      gate) and persist transcripts + verdicts.
- [ ] **Step 7:** commit
      `feat(ingest): .tea-rags/.contextignore layer outranks root ignore files (fl2q.1.N)`.

### Task 4: Index paths choose a mode (BREAKING) (bd tea-rags-mcp-fl2q.1.4)

**Files:**

- Modify: `src/bootstrap/project-ingest-factory.ts` (`forPath`, `envForPath`,
  `overlayFor`; deps gain `projectConfigOf`)
- Modify: CLI `src/cli/commands/index-codebase.ts` (worker env seeding),
  `src/cli/commands/auto-update.ts` (`applyRegistryEnvForUpdater`),
  `src/bootstrap/effective-index-env-snapshot.ts`
  (`buildEffectiveIndexEnvSnapshot`), the MCP `index_codebase` handler (find
  with
  `find_symbol(contains: ["forceReindex"], pathPattern: "src/core/api/**")`),
  `src/bootstrap/factory.ts` `createIngestSection` (one call site)
- Test: `tests/bootstrap/project-ingest-factory.test.ts` (add blocks), the CLI
  index-codebase env-seeding test (add blocks)

**Mode table — the rule every caller follows:**

| Caller situation                                                      | Mode      |
| --------------------------------------------------------------------- | --------- |
| index run with `--force` / `forceReindex: true`                       | `rebuild` |
| index run of a path with no own registry entry (first index)          | `rebuild` |
| any other index run (incremental, auto-update, `--force-enrichments`) | `live`    |

**Interfaces — Produces:**

```ts
interface ProjectIngestFactoryDeps {
  /* existing */
  /** Parsed project config of a root; `{ env: {}, sourceOf: {} }` when absent. Throws ProjectConfigError. */
  projectConfigOf: (root: string) => ProjectConfigEnv;
}
forPath(path: string, options?: { mode?: ProjectEnvMode }): Promise<IngestFacade>; // default: own entry → live, none → rebuild
envForPath(path: string, options?: { mode?: ProjectEnvMode }): Record<string, string>;
/** Identity drift of the last resolution for `path`, for the caller's warning line. */
identityDriftFor(path: string, options?: { mode?: ProjectEnvMode }): EmbeddingIdentityDrift[];
```

- [ ] **Step 1 (RED):** factory tests — own entry stamped chunk 4500 + ambient
      2000 with `ambientEnvRole: "invocation"`: `forPath(p)` (live default)
      builds with 4500 (**owner-named behaviour change** — list the replaced
      pin's hunk); `forPath(p, { mode: "rebuild" })` builds with 2000;
      `config.yml` chunk 3000 beats both; `config.yml` model B vs stamp A in
      live → facade env has A and `identityDriftFor(p)` returns one `config.yml`
      drift; no own entry → rebuild. CLI: `index-codebase` without `--force`
      seeds the worker with the stamp over the shell's chunk size; with
      `--force` the shell wins.
- [ ] **Step 2:** run → FAIL.
- [ ] **Step 3 (GREEN):** `overlayFor` calls
      `resolveProjectEnv(entry, ambient, mode, own ? this.deps.projectConfigOf(entry.path) : this.deps.projectConfigOf(target))`;
      memo key = fingerprint(overlay) unchanged. Callers per the mode table.
      Wire `projectConfigOf: (root) => new ProjectConfigDir(root).readEnv()` in
      `factory.ts` `createIngestSection` (one line).
- [ ] **Step 4 — drift output:** only the CLI index command reports
      `source: "env"` drift, because there the shell env is an explicit
      declaration. The MCP `index_codebase` handler and auto-update drop it: a
      server spawn env holds the server's default model, not this project's
      declaration (b91f5). The CLI prints one stderr line per drift
      (`[config] declared EMBEDDING_MODEL=<declared> (<source>), index built with <indexed> — Run: tea-rags index-codebase --project <alias> --force`);
      `--json` result gains `envDrift: EmbeddingIdentityDrift[]` (always
      present, `[]` when none). MCP `index_codebase` result text carries the
      same line.
- [ ] **Step 5:** tests PASS; tsc; eslint.
- [ ] **Step 6:** commit
      `feat(config)!: index runs keep the registry stamp outside a rebuild; project config outranks both (fl2q.1.N)`
      with `Why:` and footer:

```text
BREAKING CHANGE: an env value (shell export before `tea-rags index-codebase`,
or the MCP server's spawn env) no longer overrides a project's registry stamp
for index-shaping settings unless the run rebuilds the index (`--force` /
`forceReindex`, or the project's first index). Put per-project settings in
`<project>/.tea-rags/config.yml` (`tea-rags init` writes it from the registry).
```

### Task 5: Read paths in live mode; remove the role API (bd tea-rags-mcp-fl2q.1.5)

**Files:**

- Modify: `src/bootstrap/registry-collection-embeddings-resolver.ts`
  (`configForCollection` uses live + project config), `src/bootstrap/factory.ts`
  (`createAppContext`, `createIndexDriftReporter`),
  `src/bootstrap/transport/server-runtime.ts`,
  `src/bootstrap/llama-server-managed-models.ts`,
  `src/cli/commands/llama-server-models.ts`,
  `src/cli/commands/resolve-codegraph-residual.ts`,
  `ProjectIngestFactory#envForEntry`
- Modify: `env-replay.ts` / `env-resolution.ts` — delete `AmbientEnvRole`,
  `outerEnvForRegistryStamp`, the role parameter of `resolveRegistryEnv`
  (`resolveRegistryEnv` itself goes once no caller remains;
  `find_symbol(contains: ["resolveRegistryEnv(", "AmbientEnvRole"])` must return
  0 rows in `src/`)
- Modify: drift reporter / `get_index_status` / prime output — identity drift
  line next to the existing env-drift findings
- Test: add blocks to
  `tests/bootstrap/registry-collection-embeddings-resolver.test.ts` and the
  drift reporter test; re-point the Task 2 shim pins to the mode API
  (owner-named: the shim is gone)

- [ ] **Step 1 (RED):** resolver — collection stamped model A, process env model
      B, project `config.yml` model C → binding built for A, never B or C;
      `config.yml` `EMBEDDING_BASE_URL` with model equal to the stamp → binding
      uses that URL. Drift reporter: `config.yml` model ≠ stamp → one finding
      carrying the `Run: … --force` remedy; equal → none (control); process env
      model ≠ stamp with no project config → NO finding (read paths report
      project-config drift only — a server spawn env serving many models is not
      a declaration).
- [ ] **Step 2:** run → FAIL.
- [ ] **Step 3 (GREEN):** every caller in the Files list passes `"live"`; the
      resolver's `envForEntry` dep becomes
      `(entry) => ProjectIngestFactory#envForEntry(entry, { mode: "live" })`
      including project config. Delete the role API.
- [ ] **Step 4:**
      `npx vitest run tests/core/domains/maintenance/registry/ tests/bootstrap/ tests/cli/commands/`
      PASS; tsc; eslint.
- [ ] **Step 5:** commit
      `refactor(config): read paths resolve the project env in live mode; drop AmbientEnvRole (fl2q.1.N)`
      with `Why:`.

### Task 6: `tea-rags init` (bd tea-rags-mcp-fl2q.1.6)

**Files:**

- Create: `src/core/api/internal/ops/project-config-ops.ts`
  (`ProjectConfigOps#init`)
- Create: `src/cli/commands/init.ts`; register it where the CLI registers
  commands (pattern: `src/cli/commands/projects.ts` and its registration site)
- Delete: `src/cli/config/loader.ts`, `tests/cli/config/loader.test.ts` — only
  after
  `find_symbol(contains: ["config/loader"], pathPattern: "{src,tests}/**")`
  shows no import besides that test (the two other test files that mention
  `loadConfig` must be checked: a string fixture is fine, an import blocks the
  deletion → keep the loader and note it in the report)
- Test: `tests/core/api/internal/ops/project-config-ops.test.ts`,
  `tests/cli/commands/init.test.ts`

**Interfaces — Produces:**

```ts
export interface ProjectConfigInitDeps {
  registry: RegistryLookup; // findByPath
  snapshotEnv: () => Record<string, string>; // effective env of an unregistered project (buildEffectiveIndexEnvSnapshot)
  fs: {
    exists(p: string): boolean;
    read(p: string): string | null;
    write(p: string, text: string): void;
    mkdir(p: string): void;
    move(from: string, to: string): void;
  };
  git: {
    isTracked(root: string, rel: string): boolean;
    mv(root: string, from: string, to: string): void;
  };
}
export interface ProjectConfigInitResult {
  written: string[];
  moved: Array<{ from: string; to: string }>;
  skipped: Array<{ path: string; reason: "exists" }>;
  gitignoreLines: string[];
}
export class ProjectConfigOps {
  init(root: string, options?: { force?: boolean }): ProjectConfigInitResult;
}
```

**Split rule** (spec §5): a canonical key goes to `config.local.yml` when it is
`EMBEDDING_BASE_URL`, `EMBEDDING_FALLBACK_URL`, `QDRANT_URL`, or matches
`/^(OLLAMA|QDRANT)_/`; everything else, `EMBEDDING_MODEL` included, goes to
`config.yml`. Throughput-tuned keys (`THROUGHPUT_TUNED_ENV_KEYS`) that the
operator did not pin (`operatorPinnedEnvKeys`) are left out — they are run
measurements, not settings.

- [ ] **Step 1 (RED):**
  - registered project → `config.yml` holds model + chunking + codegraph,
    `config.local.yml` holds base URLs and Qdrant; keys sorted; header comment
    names the source (`# written by tea-rags init from the registry stamp`);
  - unregistered → from `snapshotEnv()`;
  - existing `config.yml` without `force` → `skipped` with reason `exists`, file
    untouched; with `force` → rewritten;
  - root `.contextignore` tracked → `git.mv` into `.tea-rags/.contextignore`;
    untracked `.contextignore.local` → `fs.move`; target exists → skipped;
  - `collections.yml` written as a commented example using block lists only
    (`- "docs/**/*.md"`), parseable by `ProjectConfigDir#read` to `{}` or a
    commented-out map;
  - `.gitignore` gains `.tea-rags/*.local.yml` and
    `.tea-rags/.contextignore.local` once (idempotent re-run adds nothing);
  - round-trip: `new ProjectConfigDir(root).readEnv().env` after init equals the
    split input (control — the file is valid project config).
- [ ] **Step 2:** run → FAIL.
- [ ] **Step 3 (GREEN):** implement the op (pure over deps) and the CLI command
      `tea-rags init [path] [--project <alias>] [--force] [--json]`; human
      output lists written / moved / skipped.
- [ ] **Step 4:** delete the dead loader per the Files rule.
- [ ] **Step 5:** tests PASS; tsc; eslint.
- [ ] **Step 6:** commit
      `feat(config): tea-rags init writes .tea-rags/ from the registry stamp (fl2q.1.N)`.

### Task 7: Documentation (bd tea-rags-mcp-fl2q.1.7)

**Files:** the website config pages (locate with
`find_symbol(relativePath: "website/docs")` → the configuration section), the
CLI reference page, the env-variable reference where it states "outer env >
registry", `README.md` only where it states that rule.

- [ ] New page "Project config (`.tea-rags/`)": files, `.local` overlay, key
      validation, live / rebuild precedence table (spec §2 verbatim values),
      identity rule + drift warning, `tea-rags init`, ignore layer order.
- [ ] Rewrite every "outer env > registry env" statement in docs to the mode
      rule.
- [ ] Changelog-facing BREAKING note mirrors the Task 4 footer.
- [ ] Commit
      `docs(config): project config dir, run-mode precedence, tea-rags init (fl2q.1.N)`.

### Task 8: Orchestrator gate (not agent work) (bd tea-rags-mcp-fl2q.1.8)

- [ ] Merge Tasks 1–7 into the integration branch; `npm run build`.
- [ ] `npm run test:coverage` ONCE on main after merge.
- [ ] Live validation — ask the user first, state the commands:
  1. `tea-rags init --project tea-rags` → inspect the written files.
  2. `INGEST_CHUNK_SIZE=1234 DEBUG=1 tea-rags index-codebase --project tea-rags --json`
     → `chunksCount` delta 0 for unchanged files, stamp keeps the old size.
  3. Edit `.tea-rags/config.yml` `EMBEDDING_MODEL` to another model → the index
     run and `semantic_search` keep working; one drift line in both; no guard
     error.
  4. Revert the model edit → no drift line.
- [ ] Bead comments with the commands, commit, numbers; close per
      `beads-close-after-live-validation.md`.
