// Rank of the right recipe over the 580 blind tasks (sets C and D), for the recipes of a commit or of the working tree.
// The built scoring, no Qdrant. Usage: node retrieval.mjs <checkout> <vector cache> <git ref | tree> <out.json>
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename } from "node:path";

const [ROOT, CACHE, REF, OUT] = process.argv.slice(2);
const load = async (path) => import(`${ROOT}/build/core/${path}`);
const { cosine, encodeVector } = await load("primitives/math/index.js");
const { recipeNullScores, computeRecipeCalibration } = await load("domains/ingest/infra/recipe-calibration.js");
const { parseRecipe } = await load("domains/ingest/pipeline/chunker/recipe/recipe-format.js");
const { recipeCoversPath, scoreRecipes, zoneRecipes, changeCircumstancesOf, rankRecipesByCircumstance } = await load(
  "domains/explore/recipes/index.js",
);
const { env, pipeline } = await import(`${ROOT}/node_modules/@huggingface/transformers/dist/transformers.node.mjs`);
env.allowRemoteModels = false;
env.localModelPath = `${homedir()}/.tea-rags/models/`;
const cache = existsSync(CACHE) ? JSON.parse(readFileSync(CACHE, "utf8")) : {};
let extractor;
async function vectorOf(text) {
  if (cache[text]) return cache[text];
  extractor ??= await pipeline("feature-extraction", "onnx-community/granite-embedding-english-r2-ONNX", {
    dtype: "fp16",
    device: "cpu",
  });
  const { data } = await extractor(text, { pooling: "cls", normalize: true });
  return (cache[text] = Array.from(data, (x) => +x.toFixed(6)));
}

const git = (...args) => execFileSync("git", args, { cwd: ROOT, maxBuffer: 1 << 26 }).toString();
const files = git("ls-files", "recipes")
  .trim()
  .split("\n")
  .filter((file) => file.endsWith(".md"));
const textOf = (file) => (REF === "tree" ? readFileSync(`${ROOT}/${file}`, "utf8") : git("show", `${REF}:${file}`));
const rules = files.map((file) => ({ relativePath: file, recipe: parseRecipe(textOf(file), file).payload }));

const documents = [];
const lines = [];
for (const [recipeIndex, { recipe }] of rules.entries()) {
  documents.push(await vectorOf([...recipe.when, recipe.what].join("\n")));
  for (const line of recipe.when) lines.push({ recipeIndex, vector: await vectorOf(line) });
}
const stats = {
  areaTags: [],
  calibration: computeRecipeCalibration(recipeNullScores(lines, documents), rules.length),
  whenVectors: Object.fromEntries(
    rules.map(({ relativePath }, at) => [
      relativePath,
      lines.filter((line) => line.recipeIndex === at).map((line) => encodeVector(line.vector)),
    ]),
  ),
};

const intents = new URL("../../../2026-12-24-mode/repro/intents/", import.meta.url);
const read = (name) => JSON.parse(readFileSync(new URL(name, intents), "utf8"));
const merged = read("merged.json");
const rows = [];
for (const set of ["C", "D"]) {
  for (const { text, expected, also = [], path } of read(`intents-${set}.json`)) {
    const vector = await vectorOf(text);
    const { recipes, calibration } = scoreRecipes(
      rules.map((rule, at) => ({ ...rule, score: cosine(vector, documents[at]) })),
      vector,
      stats,
    );
    const fits = ({ recipe }) =>
      (!path || recipeCoversPath(recipe.paths, path)) && (!recipe.mode || recipe.mode === "edit");
    const listed = zoneRecipes(recipes, calibration, { keepRest: true })
      .filter(fits)
      .sort((a, b) => b.score - a.score);
    const nameOf = ({ relativePath }) => basename(relativePath, ".md");
    const right = new Set([expected, ...also].filter(Boolean).flatMap((name) => [name, merged[name] ?? name]));
    const vectors = [];
    for (const circumstance of path ? changeCircumstancesOf(path, "edit") : []) {
      vectors.push(await vectorOf(circumstance));
    }
    const component = rankRecipesByCircumstance(recipes, vectors, stats).filter(fits).slice(0, 12).map(nameOf);
    const rank = listed.findIndex((rule) => right.has(nameOf(rule))) + 1;
    rows.push({
      set,
      text,
      expected,
      rank,
      confident: listed[0]?.zone === "confident",
      first: listed[0] && nameOf(listed[0]),
      seen: (rank > 0 && rank <= 10) || component.some((name) => right.has(name)),
      component,
    });
  }
}
writeFileSync(CACHE, JSON.stringify(cache));
writeFileSync(OUT, `${JSON.stringify(rows, null, 1)}\n`);
const governed = rows.filter((row) => row.expected);
const free = rows.filter((row) => !row.expected);
const at = (k) => governed.filter(({ rank }) => rank > 0 && rank <= k).length;
const wrong = governed.filter(({ confident, rank }) => confident && rank !== 1).length;
console.log(
  `${REF}: ${governed.length} tasks with a rule: @1 ${at(1)} @3 ${at(3)} @5 ${at(5)} @10 ${at(10)}, in the whole list ${governed.filter((row) => row.seen).length}; ` +
    `confident ${governed.filter((row) => row.confident).length}, of them wrong ${wrong}; confident without a rule ${free.filter((row) => row.confident).length}/${free.length}; ` +
    `component rules per task ${(rows.reduce((sum, row) => sum + row.component.length, 0) / rows.length).toFixed(1)}`,
);
