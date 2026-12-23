/**
 * Does the GGUF build of ibm-granite/granite-embedding-english-r2 under
 * llama-server agree with the ONNX build (bd tea-rags-mcp-hyp8y.1.14)? The
 * llama-server path becomes the recipes default only when this says AGREE.
 *
 * The OWNER runs it against a llama-server already serving the GGUF in
 * embedding mode, from the repository root:
 *
 *   npx tsx scripts/compare-recipe-runtimes.ts --llama-url http://<host>:<port>
 *
 * Optional: `--json`, `--onnx-vectors <file>` (default: the committed fixture
 * vectors, measured on ONNX cpu+fp32). The script never starts, stops or
 * configures a server. The GGUF file name must contain the model name. Exit
 * code 0 on AGREE; 1 on DISAGREE or when the comparison could not run.
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import type { EmbeddingProvider } from "../src/core/adapters/embeddings/base.js";
import { LlamaServerEmbeddings } from "../src/core/adapters/embeddings/llama-server/provider.js";
import type { RecipeCalibration } from "../src/core/contracts/types/recipe.js";
import { zoneRecipes, type RecipeZone } from "../src/core/domains/explore/recipes/index.js";
import { percentile } from "../src/core/domains/ingest/infra/collection-stats.js";
import { computeRecipeCalibration, recipeNullScores } from "../src/core/domains/ingest/infra/recipe-calibration.js";
import { cosine, recipeScore } from "../src/core/primitives/math/index.js";

const FIXTURE_INTENTS = new URL("../tests/fixtures/recipes/recipe-intents.json", import.meta.url);
const FIXTURE_VECTORS = fileURLToPath(new URL("../tests/fixtures/recipes/recipe-vectors.json", import.meta.url));

/** The verdict's bounds (spec "Verification owed before the default ships"). */
const MIN_MEDIAN_COSINE = 0.99;
const MAX_DIFFERING_TOP1 = 2;
const MIN_RIGHT_AT_POSSIBLE = 68;

export interface RecipeIntentSet {
  recipes: { id: string; when: string[]; what: string }[];
  /** `expectedRecipeId` is null when no recipe of the set applies. */
  intents: { text: string; expectedRecipeId: string | null }[];
}

/** One runtime's vectors of an intent set. */
export interface RecipeRuntimeVectors {
  intentVectors: number[][];
  recipeVectors: number[][];
  whenVectors: { recipeIndex: number; vector: number[] }[];
}

/** Top-1 answers of one zone or better. */
export interface RecipeAnswerCounts {
  right: number;
  wrong: number;
  noMatch: number;
}

export interface RecipeRuntimeSide {
  /** Matched intents whose top-1 is the expected recipe. */
  top1: number;
  calibration: RecipeCalibration;
  atPossible: RecipeAnswerCounts;
  atConfident: RecipeAnswerCounts;
}

export interface RecipeRuntimeComparison {
  /** Between the two runtimes' vectors of the same text, over every text. */
  cosine: { min: number; median: number; p5: number };
  matchedIntents: number;
  /** Matched intents whose top-1 recipe differs between the runtimes. */
  differingTop1: number;
  onnx: RecipeRuntimeSide;
  gguf: RecipeRuntimeSide;
  failures: string[];
  verdict: "AGREE" | "DISAGREE";
}

interface TopAnswer {
  recipeIndex: number;
  /** Of every recipe, in the order of the set. */
  scores: number[];
}

interface EncodedMatrix {
  rows: number;
  data: string;
}

interface VectorFile {
  model: string;
  scale: number;
  dimensions: number;
  intents: EncodedMatrix;
  documents: EncodedMatrix;
  when: EncodedMatrix;
}

export function readRecipeIntentSet(): RecipeIntentSet {
  const { recipes, intents } = JSON.parse(readFileSync(FIXTURE_INTENTS, "utf8")) as RecipeIntentSet;
  return { recipes, intents };
}

function whenOwners(intentSet: RecipeIntentSet): number[] {
  return intentSet.recipes.flatMap((recipe, recipeIndex) => recipe.when.map(() => recipeIndex));
}

function decodeMatrix(name: string, matrix: EncodedMatrix, rows: number, file: VectorFile): number[][] {
  const bytes = Buffer.from(matrix.data, "base64");
  if (matrix.rows !== rows || bytes.length !== rows * file.dimensions * 2) {
    throw new Error(`vector file: "${name}" does not hold ${rows} rows of ${file.dimensions} Int16 components`);
  }
  return Array.from({ length: rows }, (_row, row) =>
    Array.from(
      { length: file.dimensions },
      (_column, column) => bytes.readInt16LE((row * file.dimensions + column) * 2) / file.scale,
    ),
  );
}

export function readOnnxVectors(
  path: string,
  intentSet: RecipeIntentSet,
): { model: string; vectors: RecipeRuntimeVectors } {
  const file = JSON.parse(readFileSync(path, "utf8")) as VectorFile;
  const owners = whenOwners(intentSet);
  return {
    model: file.model,
    vectors: {
      intentVectors: decodeMatrix("intents", file.intents, intentSet.intents.length, file),
      recipeVectors: decodeMatrix("documents", file.documents, intentSet.recipes.length, file),
      whenVectors: decodeMatrix("when", file.when, owners.length, file).map((vector, line) => ({
        recipeIndex: owners[line],
        vector,
      })),
    },
  };
}

/** A recipe's document is its `when` lines followed by `what`, one per line — the text a recipe chunk embeds. */
export async function embedRecipeRuntime(
  intentSet: RecipeIntentSet,
  embedder: Pick<EmbeddingProvider, "embedBatch">,
): Promise<RecipeRuntimeVectors> {
  const embed = async (texts: string[]) => (await embedder.embedBatch(texts)).map((result) => result.embedding);
  const intentVectors = await embed(intentSet.intents.map((intent) => intent.text));
  const recipeVectors = await embed(intentSet.recipes.map((recipe) => [...recipe.when, recipe.what].join("\n")));
  const owners = whenOwners(intentSet);
  const whenVectors = (await embed(intentSet.recipes.flatMap((recipe) => recipe.when))).map((vector, line) => ({
    recipeIndex: owners[line],
    vector,
  }));
  return { intentVectors, recipeVectors, whenVectors };
}

function allVectors({ intentVectors, recipeVectors, whenVectors }: RecipeRuntimeVectors): number[][] {
  return [...intentVectors, ...recipeVectors, ...whenVectors.map((line) => line.vector)];
}

function textCosines(onnx: RecipeRuntimeVectors, gguf: RecipeRuntimeVectors): number[] {
  const others = allVectors(gguf);
  return allVectors(onnx).map((vector, i) => {
    if (others[i]?.length !== vector.length) {
      throw new Error(`the runtimes disagree on dimensions: ${vector.length} against ${others[i]?.length ?? 0}`);
    }
    return cosine(vector, others[i]);
  });
}

function topAnswers(vectors: RecipeRuntimeVectors): TopAnswer[] {
  const linesByRecipe = vectors.recipeVectors.map((_, recipe) =>
    vectors.whenVectors.filter(({ recipeIndex }) => recipeIndex === recipe).map(({ vector }) => vector),
  );
  return vectors.intentVectors.map((intentVector) => {
    const scores = vectors.recipeVectors.map((recipeVector, recipe) =>
      recipeScore(cosine(intentVector, recipeVector), intentVector, linesByRecipe[recipe]),
    );
    return { recipeIndex: scores.indexOf(Math.max(...scores)), scores };
  });
}

function runtimeSide(
  intentSet: RecipeIntentSet,
  vectors: RecipeRuntimeVectors,
  answers: TopAnswer[],
): RecipeRuntimeSide {
  const calibration = computeRecipeCalibration(
    recipeNullScores(vectors.whenVectors, vectors.recipeVectors),
    intentSet.recipes.length,
  );
  if (!calibration) throw new Error(`${intentSet.recipes.length} recipes are too few to calibrate on`);
  const judged = answers.map((answer, i) => {
    const expected = intentSet.intents[i].expectedRecipeId;
    const kind: keyof RecipeAnswerCounts =
      expected === null ? "noMatch" : intentSet.recipes[answer.recipeIndex].id === expected ? "right" : "wrong";
    const candidates = intentSet.recipes.map(({ id, when, what }, recipe) => ({
      collection: "fixture",
      relativePath: id,
      score: answer.scores[recipe],
      recipe: { when, what, triggers: [], tags: [], strength: "should" as const, paths: ["**"] },
    }));
    const zoned = zoneRecipes(candidates, calibration);
    const topId = intentSet.recipes[answer.recipeIndex].id;
    return { kind, zone: zoned.find(({ relativePath }) => relativePath === topId)?.zone };
  });
  const countsOf = (zones: readonly (RecipeZone | undefined)[]): RecipeAnswerCounts => {
    const counts = { right: 0, wrong: 0, noMatch: 0 };
    for (const { kind, zone } of judged) if (zones.includes(zone)) counts[kind]++;
    return counts;
  };
  return {
    top1: judged.filter(({ kind }) => kind === "right").length,
    calibration,
    atPossible: countsOf(["confident", "possible"]),
    atConfident: countsOf(["confident"]),
  };
}

export function compareRecipeRuntimes(
  intentSet: RecipeIntentSet,
  onnxVectors: RecipeRuntimeVectors,
  ggufVectors: RecipeRuntimeVectors,
): RecipeRuntimeComparison {
  const cosines = textCosines(onnxVectors, ggufVectors).sort((a, b) => a - b);
  const onnxAnswers = topAnswers(onnxVectors);
  const ggufAnswers = topAnswers(ggufVectors);
  const matched = intentSet.intents.flatMap((intent, i) => (intent.expectedRecipeId === null ? [] : [i]));
  const differingTop1 = matched.filter((i) => onnxAnswers[i].recipeIndex !== ggufAnswers[i].recipeIndex).length;
  const onnx = runtimeSide(intentSet, onnxVectors, onnxAnswers);
  const gguf = runtimeSide(intentSet, ggufVectors, ggufAnswers);
  const median = percentile(cosines, 50);

  const failures: string[] = [];
  if (median < MIN_MEDIAN_COSINE) failures.push(`median cosine ${median.toFixed(4)} is under ${MIN_MEDIAN_COSINE}`);
  if (differingTop1 > MAX_DIFFERING_TOP1) {
    failures.push(`${differingTop1} top-1 answers differ, at most ${MAX_DIFFERING_TOP1} may`);
  }
  if (gguf.atPossible.right < MIN_RIGHT_AT_POSSIBLE) {
    failures.push(
      `GGUF keeps ${gguf.atPossible.right} right top-1 at or above possible, ${MIN_RIGHT_AT_POSSIBLE} needed`,
    );
  }
  if (gguf.atConfident.noMatch > 0) failures.push(`GGUF answers ${gguf.atConfident.noMatch} no-match as confident`);
  if (gguf.atConfident.wrong > onnx.atConfident.wrong) {
    failures.push(`GGUF delivers ${gguf.atConfident.wrong} wrong recipe as confident, ONNX ${onnx.atConfident.wrong}`);
  }

  return {
    cosine: { min: cosines[0], median, p5: percentile(cosines, 5) },
    matchedIntents: matched.length,
    differingTop1,
    onnx,
    gguf,
    failures,
    verdict: failures.length === 0 ? "AGREE" : "DISAGREE",
  };
}

/** Human-readable report; its last line is the verdict alone. */
export function renderRecipeRuntimeComparison(comparison: RecipeRuntimeComparison): string {
  const { cosine: between, matchedIntents, differingTop1 } = comparison;
  const side = (name: string, { top1, calibration, atPossible, atConfident }: RecipeRuntimeSide) => {
    const at = (label: string, threshold: number, counts: RecipeAnswerCounts) =>
      `  ${label.padEnd(9)} ${threshold.toFixed(4)}  right ${counts.right}, wrong ${counts.wrong}, no-match ${counts.noMatch}`;
    return [
      `${name}: top-1 ${top1} of ${matchedIntents}`,
      at("possible", calibration.possible, atPossible),
      at("confident", calibration.confident, atConfident),
    ];
  };
  return [
    `cosine ONNX/GGUF per text: min ${between.min.toFixed(4)}, median ${between.median.toFixed(4)}, p5 ${between.p5.toFixed(4)}`,
    `matched intents whose top-1 differs: ${differingTop1}`,
    ...side("ONNX", comparison.onnx),
    ...side("GGUF", comparison.gguf),
    ...comparison.failures.map((failure) => `failed: ${failure}`),
    comparison.verdict,
  ].join("\n");
}

export interface CompareArguments {
  llamaUrl: string;
  onnxVectorsPath: string;
  json: boolean;
}

export function parseCompareArguments(argv: string[]): CompareArguments {
  const valueOf = (flag: string) => {
    const index = argv.indexOf(flag);
    return index === -1 ? undefined : argv[index + 1];
  };
  const llamaUrl = valueOf("--llama-url");
  if (!llamaUrl) throw new Error("--llama-url <http://host:port> is required");
  return { llamaUrl, onnxVectorsPath: valueOf("--onnx-vectors") ?? FIXTURE_VECTORS, json: argv.includes("--json") };
}

async function main(argv: string[]): Promise<RecipeRuntimeComparison["verdict"]> {
  const { llamaUrl, onnxVectorsPath, json } = parseCompareArguments(argv);
  const intentSet = readRecipeIntentSet();
  const onnx = readOnnxVectors(onnxVectorsPath, intentSet);
  const server = new LlamaServerEmbeddings(onnx.model, undefined, {}, llamaUrl);
  const comparison = compareRecipeRuntimes(intentSet, onnx.vectors, await embedRecipeRuntime(intentSet, server));
  process.stdout.write(`${json ? JSON.stringify(comparison, null, 2) : renderRecipeRuntimeComparison(comparison)}\n`);
  return comparison.verdict;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  // The embedding client keeps probe timers, so the process is ended explicitly, after stdout has drained.
  const exit = (code: number) => process.stdout.write("", () => process.exit(code));
  main(process.argv.slice(2)).then(
    (verdict) => exit(verdict === "AGREE" ? 0 : 1),
    (error: unknown) => {
      console.error(error instanceof Error ? error.message : String(error));
      exit(1);
    },
  );
}
