/**
 * Collection suggester (bd tea-rags-mcp-ghdvs.2, spec §9 "suggest"): proposes
 * sub-collections for a project from its admitted file set — Markdown docs,
 * agent instruction files, recipes, tests, and a backend/frontend split — each with the
 * embedding model its own code-line shares select.
 *
 * Pure and deterministic: the caller (the `tea-rags collections suggest` CLI)
 * supplies `{ relativePath, lines }` per admitted file. A proposal's `files`
 * counts what the collection router would put in it, so every scope is matched
 * through `compileCollectionScope`, the matcher the indexer routes by.
 */

import { onnxEmbeddingModelName } from "../../../adapters/embeddings/model-catalog.js";
import {
  collectionTypeEmbeddingModel,
  selectEmbeddingModelForCollection,
} from "../../../adapters/embeddings/model-choice.js";
import {
  isLlamaServerManagedMarkerValue,
  layerEmbeddingEndpointKey,
  LLAMA_SERVER_MANAGED_KEY,
} from "../../../contracts/llama-server-marker.js";
import type { CollectionScope } from "../../../contracts/types/collection-route.js";
import {
  DEFAULT_RECIPES_INCLUDE,
  MAIN_COLLECTION_NAME,
  type CollectionContentType,
  type CollectionDeclaration,
  type TypedCollectionScope,
} from "../../../contracts/types/project-config.js";
import { detectLanguage } from "../../../domains/ingest/pipeline/chunker/language-config/index.js";
import { languageTestFileConventions } from "../../../domains/language/index.js";
import { childScopeAmong, compileCollectionScope, testPathPatterns } from "../../../primitives/paths/index.js";

/** `docs` is proposed at this many non-agent Markdown files. */
export const SUGGEST_MIN_DOC_FILES = 10;
/** `agent-docs` is proposed at this many `CLAUDE.md` / `AGENTS.md` files. */
export const SUGGEST_MIN_AGENT_FILES = 2;
/** `recipes` is proposed at this many Markdown files under the root `recipes/` directory. */
export const SUGGEST_MIN_RECIPE_FILES = 1;
/** `tests` is proposed at this many test files. */
export const SUGGEST_MIN_TEST_FILES = 20;
/** A top-level dir joins the split when it holds this share of all code lines. */
export const SUGGEST_MIN_SPLIT_SHARE = 0.2;
/** A split dir's majority language must hold this share of the dir's code lines. */
export const SUGGEST_MIN_MAJORITY_SHARE = 0.6;

export interface CollectionSuggestion {
  name: string;
  description: string;
  type: CollectionContentType;
  include: string[];
  exclude: string[];
  /** Admitted files the proposal's scope routes to it. */
  files: number;
  /** Embedding model id selected for the proposal's own language shares. */
  model: string;
  /** The model-choice rule that fired. */
  rule: string;
}

/**
 * A declaration's env with the defaults its content type implies (bd
 * tea-rags-mcp-bp46g.11): a `docs` or `recipes` collection has no call graph to
 * build, so it declares `CODEGRAPH_ENABLED: "false"` unless `env` already sets the key. The
 * one rule `collections add` and the suggest proposals' add commands apply.
 *
 * `projectEnv` yields the env the project itself resolves to; only a `recipes`
 * collection reads it, to declare the runtime of its model
 * (`recipesEmbeddingEnv`). Omitted → no embedding default is declared.
 */
export function withCollectionEnvDefaults(
  type: CollectionContentType,
  env: Readonly<Record<string, string>>,
  projectEnv?: () => Readonly<Record<string, string | undefined>>,
): Record<string, string> {
  return {
    ...(type === "recipes" && projectEnv ? recipesEmbeddingEnv(env, projectEnv) : {}),
    ...(type === "docs" || type === "recipes" ? { CODEGRAPH_ENABLED: "false" } : {}),
    ...env,
  };
}

/**
 * The embedding keys a `recipes` declaration gets beside the ones in `env`
 * (hyp8y.1.4): under llama-server the managed pool serves the type's model;
 * any other provider may not host it, so the collection runs the ONNX build.
 *
 * A provider or marker in `env` decides the runtime over the project's. None is
 * added beside a model or an endpoint the user named, nor beside a provider
 * that serves neither build: the user's binding stands as written.
 */
function recipesEmbeddingEnv(
  env: Readonly<Record<string, string>>,
  projectEnv: () => Readonly<Record<string, string | undefined>>,
): Record<string, string> {
  const model = collectionTypeEmbeddingModel("recipes")?.model;
  if (!model || env.EMBEDDING_MODEL || layerEmbeddingEndpointKey(env) !== undefined) return {};
  const declaresRuntime =
    Boolean(env.EMBEDDING_PROVIDER) || isLlamaServerManagedMarkerValue(env[LLAMA_SERVER_MANAGED_KEY]);
  if (runsLlamaServer(declaresRuntime ? env : projectEnv())) return { EMBEDDING_MODEL: model.id };
  if (!model.onnx || (declaresRuntime && env.EMBEDDING_PROVIDER !== "onnx")) return {};
  return { EMBEDDING_PROVIDER: "onnx", EMBEDDING_MODEL: onnxEmbeddingModelName(model.onnx) };
}

function runsLlamaServer(env: Readonly<Record<string, string | undefined>>): boolean {
  return env.EMBEDDING_PROVIDER === "llama-server" || isLlamaServerManagedMarkerValue(env[LLAMA_SERVER_MANAGED_KEY]);
}

export interface SuggestInputFile {
  relativePath: string;
  lines: number;
}

const AGENT_DOC_GLOBS = ["**/CLAUDE.md", "**/AGENTS.md"];
const DOC_SCOPE: CollectionScope = { include: ["**/*.md"], exclude: AGENT_DOC_GLOBS };
const AGENT_DOC_SCOPE: CollectionScope = { include: AGENT_DOC_GLOBS, exclude: [] };
const RECIPES_SCOPE: CollectionScope = { include: [...DEFAULT_RECIPES_INCLUDE], exclude: [] };
const NON_CODE_LANGUAGES = new Set(["markdown", "unknown"]);
const COLLECTION_NAME = /^[a-z0-9-]{1,32}$/;
const VERSION_NAME = /^v\d+$/;

interface ClassifiedFile extends SuggestInputFile {
  language: string;
}

interface ProposalDraft {
  name: string;
  description: string;
  type: CollectionContentType;
  scope: CollectionScope;
  /** Language shares the model is selected over. */
  shares: Readonly<Record<string, number>>;
}

/**
 * Proposals for `files`, minus any whose name or include set a `declared`
 * collection already has; sorted by `files` desc, ties by name. A split dir
 * sanitising to a name an earlier rule already proposes yields to that rule.
 */
export function suggestCollections(
  files: readonly SuggestInputFile[],
  declared: readonly CollectionDeclaration[],
): CollectionSuggestion[] {
  const classified = files.map((file) => ({ ...file, language: detectLanguage(file.relativePath) }));
  const testScope = testScopeFor(classified);
  const isTest = compileCollectionScope(testScope);
  const code = classified.filter((file) => !NON_CODE_LANGUAGES.has(file.language) && !isTest(file.relativePath));

  const drafts: { draft: ProposalDraft; minFiles: number }[] = [
    { draft: markdownDraft("docs", "Markdown documentation", DOC_SCOPE), minFiles: SUGGEST_MIN_DOC_FILES },
    {
      draft: markdownDraft("agent-docs", "agent instruction files (CLAUDE.md, AGENTS.md)", AGENT_DOC_SCOPE),
      minFiles: SUGGEST_MIN_AGENT_FILES,
    },
    {
      draft: {
        name: "recipes",
        description: "project rules for code generation, served by find_recipe",
        type: "recipes",
        scope: RECIPES_SCOPE,
        shares: { markdown: 1 },
      },
      minFiles: SUGGEST_MIN_RECIPE_FILES,
    },
    {
      draft: {
        name: "tests",
        description: "test files",
        type: "tests",
        scope: testScope,
        shares: codeLineShares(classified.filter((file) => isTest(file.relativePath))),
      },
      minFiles: SUGGEST_MIN_TEST_FILES,
    },
    ...splitDrafts(code).map((draft) => ({ draft, minFiles: 1 })),
  ];

  // A proposal's files are counted as the index would route them: beside the
  // recipes collection already declared, or the one proposed with it.
  const siblings: TypedCollectionScope[] = [
    ...declared,
    ...drafts.filter(({ draft }) => !isDeclared(draft, declared)).map(({ draft }) => typedScopeOf(draft)),
  ];
  const named = new Set<string>();
  return drafts
    .filter(({ draft }) => !named.has(draft.name) && named.add(draft.name))
    .map(({ draft, minFiles }) => ({
      draft,
      minFiles,
      files: countRouted(classified, childScopeAmong(typedScopeOf(draft), siblings)),
    }))
    .filter(({ files: routed, minFiles }) => routed >= minFiles)
    .filter(({ draft }) => !isDeclared(draft, declared))
    .map(({ draft, files: routed }) => toSuggestion(draft, routed))
    .sort((a, b) => b.files - a.files || a.name.localeCompare(b.name));
}

/** The indexer's test-file notion restricted to the languages present: common test dirs + per-language globs. */
function testScopeFor(files: readonly ClassifiedFile[]): CollectionScope {
  const present = new Set(files.map((file) => file.language));
  const conventions = Object.fromEntries(
    Object.entries(languageTestFileConventions()).filter(([language]) => present.has(language)),
  );
  return { include: [...testPathPatterns(conventions).all], exclude: [] };
}

function markdownDraft(name: string, description: string, scope: CollectionScope): ProposalDraft {
  return { name, description, type: "docs", scope, shares: { markdown: 1 } };
}

/**
 * One `code` draft per top-level dir holding ≥ {@link SUGGEST_MIN_SPLIT_SHARE} of
 * the code lines with a ≥ {@link SUGGEST_MIN_MAJORITY_SHARE} majority language —
 * proposed only when those majorities name at least two different languages.
 */
function splitDrafts(code: readonly ClassifiedFile[]): ProposalDraft[] {
  const totalLines = sumLines(code);
  if (totalLines === 0) return [];
  const byDir = new Map<string, ClassifiedFile[]>();
  for (const file of code) {
    const slash = file.relativePath.indexOf("/");
    if (slash <= 0) continue;
    const dir = file.relativePath.slice(0, slash);
    byDir.set(dir, [...(byDir.get(dir) ?? []), file]);
  }

  const candidates = [...byDir.entries()]
    .filter(([, dirFiles]) => sumLines(dirFiles) / totalLines >= SUGGEST_MIN_SPLIT_SHARE)
    .map(([dir, dirFiles]) => ({ dir, shares: codeLineShares(dirFiles) }))
    .map(({ dir, shares }) => ({ dir, shares, majority: majorityLanguage(shares) }))
    .filter((candidate): candidate is typeof candidate & { majority: string } => candidate.majority !== null);
  if (new Set(candidates.map((candidate) => candidate.majority)).size < 2) return [];

  return candidates.flatMap(({ dir, shares, majority }) => {
    const name = collectionNameFor(dir);
    if (name === null) return [];
    return [
      {
        name,
        description: `${dir}/ — ${majority} code`,
        type: "code" as const,
        scope: { include: [`${dir}/**`], exclude: [] },
        shares,
      },
    ];
  });
}

/** Language → fraction of `files`' code lines (markdown / unknown excluded). */
function codeLineShares(files: readonly ClassifiedFile[]): Record<string, number> {
  const codeFiles = files.filter((file) => !NON_CODE_LANGUAGES.has(file.language));
  const total = sumLines(codeFiles);
  const lines: Record<string, number> = {};
  for (const file of codeFiles) lines[file.language] = (lines[file.language] ?? 0) + file.lines;
  return total === 0 ? {} : Object.fromEntries(Object.entries(lines).map(([language, n]) => [language, n / total]));
}

function majorityLanguage(shares: Readonly<Record<string, number>>): string | null {
  const top = Object.entries(shares).find(([, share]) => share >= SUGGEST_MIN_MAJORITY_SHARE);
  return top ? top[0] : null;
}

/** A dir name sanitised to the collection-name rule; `null` when nothing valid remains. */
function collectionNameFor(dir: string): string | null {
  const name = dir
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 32)
    .replace(/-$/, "");
  if (!COLLECTION_NAME.test(name) || VERSION_NAME.test(name) || name === MAIN_COLLECTION_NAME) return null;
  return name;
}

function typedScopeOf({ type, scope }: ProposalDraft): TypedCollectionScope {
  return { ...scope, type };
}

function countRouted(files: readonly ClassifiedFile[], scope: CollectionScope): number {
  const routes = compileCollectionScope(scope);
  return files.filter((file) => routes(file.relativePath)).length;
}

function isDeclared(draft: ProposalDraft, declared: readonly CollectionDeclaration[]): boolean {
  const include = new Set(draft.scope.include);
  return declared.some(
    (collection) =>
      collection.name === draft.name ||
      (collection.include.length === include.size && collection.include.every((glob) => include.has(glob))),
  );
}

function toSuggestion(draft: ProposalDraft, files: number): CollectionSuggestion {
  const choice = selectEmbeddingModelForCollection(draft.type, draft.shares);
  return {
    name: draft.name,
    description: draft.description,
    type: draft.type,
    include: [...draft.scope.include],
    exclude: [...draft.scope.exclude],
    files,
    model: choice.model.id,
    rule: choice.rule,
  };
}

function sumLines(files: readonly SuggestInputFile[]): number {
  return files.reduce((sum, file) => sum + file.lines, 0);
}
