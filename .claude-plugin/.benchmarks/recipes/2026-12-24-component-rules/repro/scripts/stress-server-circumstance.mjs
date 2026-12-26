// How far the server-made circumstance holds: its wording, its cut-off, a crowded area, a corpus without component-wide rules.
// From the repository root, after a build: node <this file>
import { execSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = process.cwd();
const DATA = fileURLToPath(new URL("../data/", import.meta.url));
const CACHE = resolve(process.env.CLAUDE_JOB_DIR ?? homedir(), "tmp/recipe-vectors.json");
const load = async (path) => import(`${ROOT}/build/core/${path}`);
const { cosine, recipeScore } = await load("primitives/math/index.js");
const { recipeNullScores, computeRecipeCalibration } = await load("domains/ingest/infra/recipe-calibration.js");
const { parseRecipe } = await load("domains/ingest/pipeline/chunker/recipe/recipe-format.js");
const { recipeCoversPath } = await load("domains/explore/recipes/recipe-area.js");
const { env, pipeline } = await import(`${ROOT}/node_modules/@huggingface/transformers/dist/transformers.node.mjs`);
env.allowRemoteModels = false;
env.localModelPath = `${homedir()}/.tea-rags/models/`;
const cache = existsSync(CACHE) ? JSON.parse(readFileSync(CACHE, "utf8")) : {};
let extractor;
const vectorOf = async (text) => {
  extractor ??= await pipeline("feature-extraction", "onnx-community/granite-embedding-english-r2-ONNX", {
    dtype: "fp16",
    device: "cpu",
  });
  return (cache[text] ??= Array.from(
    (await extractor(text, { pooling: "cls", normalize: true })).data,
    (x) => +x.toFixed(6),
  ));
};
const read = (name) => JSON.parse(readFileSync(`${DATA}${name}.json`, "utf8"));
async function embedded(recipes) {
  const out = [];
  for (const recipe of recipes) {
    const lines = [];
    for (const line of recipe.when) lines.push(await vectorOf(line));
    out.push({ ...recipe, lines, document: await vectorOf([...recipe.when, recipe.what].join("\n")) });
  }
  return out;
}
const thresholdsOf = (recipes) =>
  computeRecipeCalibration(
    recipeNullScores(
      recipes.flatMap(({ lines }, recipeIndex) => lines.map((vector) => ({ recipeIndex, vector }))),
      recipes.map((r) => r.document),
    ),
    recipes.length,
  );
const bestLine = (vector, { lines }) => Math.max(...lines.map((line) => cosine(vector, line)));
const scored = (vector, recipes, score) =>
  recipes.map((recipe) => ({ recipe, score: score(vector, recipe) })).sort((a, b) => b.score - a.score);
const both = (vector, recipe) => recipeScore(cosine(vector, recipe.document), vector, recipe.lines);

const wide = read("rules");
const rules = await embedded(wide);
const oldRules = await embedded(wide.map((rule) => ({ ...rule, when: rule.whenOld ?? rule.when })));
const tasks = read("tasks");
const today = new Map(read("lookups-today").map(({ id, intent }) => [id, intent]));
const singular = (word) =>
  word
    .replace(/ies$/, "y")
    .replace(/(ss)$|s$/, "$1")
    .replace(/[-_]/g, " ");
const change = (kind, noun) =>
  kind === "create" ? `a new ${noun} is created` : `an existing ${noun} is changed or extended`;
const layerFolder = (path) => {
  const parts = dirname(path).split("/");
  return parts[1] === "javascript" ? parts[2] : parts[1];
};
const WORDINGS = {
  "layer folder (needs Rails knowledge)": ({ path, kind }) => [change(kind, singular(layerFolder(path)))],
  "last folder": ({ path, kind }) => [change(kind, singular(basename(dirname(path))))],
  "no noun: file": ({ kind }) => [change(kind, "file")],
  "all folders in one line": ({ path, kind }) => [change(kind, `file in ${dirname(path).split("/").join(" ")}`)],
  "every folder, best one per rule": ({ path, kind }) =>
    dirname(path)
      .split("/")
      .map((folder) => change(kind, singular(folder))),
};

function report(name, pool, circumstanceOf, listOf) {
  return (async () => {
    let complete = 0,
      recall = 0;
    const rows = [];
    for (const task of tasks) {
      const area = pool(task);
      const own = scored(await vectorOf(today.get(task.id)), area, both)
        .slice(0, 10)
        .map(({ recipe }) => recipe);
      const vectors = [];
      for (const text of circumstanceOf(task)) vectors.push(await vectorOf(text));
      const listed = new Set([...own, ...listOf(vectors, area)]);
      const mandatory = area.filter((r) => r.wide && r.layer === task.layer && r.kinds.includes(task.kind));
      const found = mandatory.filter((r) => listed.has(r)).length;
      complete += found === mandatory.length ? 1 : 0;
      recall += mandatory.length ? found / mandatory.length : 1;
      rows.push(listed.size);
    }
    rows.sort((a, b) => a - b);
    console.log(
      `  ${name.padEnd(46)} complete ${((100 * complete) / tasks.length).toFixed(0).padStart(3)}% recall ${((100 * recall) / tasks.length).toFixed(0).padStart(3)}% rows ${(rows.reduce((a, b) => a + b) / rows.length).toFixed(1)} p95 ${rows[76]}`,
    );
  })();
}
const topN = (count, score) => (vectors, area) =>
  scored(vectors, area, (all, recipe) => Math.max(...all.map((v) => score(v, recipe))))
    .slice(0, count)
    .map(({ recipe }) => recipe);
const above = (floor, score) => (vectors, area) =>
  scored(vectors, area, (all, recipe) => Math.max(...all.map((v) => score(v, recipe))))
    .filter((x) => x.score >= floor)
    .map(({ recipe }) => recipe);

const ownLayer = (set) => (task) => set.filter((r) => r.layer === task.layer);
const NEXT = { service: "endpoint", endpoint: "job", job: "service", component: "endpoint" };
const twoLayers = (set) => (task) => set.filter((r) => r.layer === task.layer || r.layer === NEXT[task.layer]);
const limits = thresholdsOf(rules);
console.log("thresholds", limits);
const rails = WORDINGS["layer folder (needs Rails knowledge)"];

console.log("\nwording of the circumstance, 10 rows of it, area of 24 rules");
for (const [name, words] of Object.entries(WORDINGS)) await report(name, ownLayer(rules), words, topN(10, both));
console.log("\nsame, scored by the best line alone");
for (const [name, words] of Object.entries(WORDINGS)) await report(name, ownLayer(rules), words, topN(10, bestLine));
console.log("\ncrowded area of 48 rules");
for (const [name, words] of Object.entries(WORDINGS)) await report(name, twoLayers(rules), words, topN(10, both));
console.log("\nold `when` style, 24 rules");
await report("layer folder", ownLayer(oldRules), rails, topN(10, both));
await report("every folder", ownLayer(oldRules), WORDINGS["every folder, best one per rule"], topN(10, both));
console.log("\nthreshold instead of 10 rows, layer folder / every folder");
for (const [label, words] of [
  ["layer", rails],
  ["every", WORDINGS["every folder, best one per rule"]],
]) {
  for (const [name, floor] of [
    ["possible", limits.possible],
    ["confident", limits.confident],
  ]) {
    await report(`${label}: score >= ${name}`, ownLayer(rules), words, above(floor, both));
    await report(`${label}: 48 rules, score >= ${name}`, twoLayers(rules), words, above(floor, both));
  }
}

console.log("\ntea-rags recipes, situational rules only: rows a circumstance adds to a list of 10");
const files = execSync("git ls-files recipes")
  .toString()
  .trim()
  .split("\n")
  .filter((f) => f.endsWith(".md"));
const own = await embedded(files.map((id) => ({ id, ...parseRecipe(readFileSync(id, "utf8"), id).payload })));
const ownLimits = thresholdsOf(own);
const seen = ["C", "D"].flatMap((s) =>
  JSON.parse(readFileSync(`.claude-plugin/.benchmarks/recipes/2026-12-24-mode/repro/intents/intents-${s}.json`, "utf8"))
    .filter((x) => x.expected)
    .slice(0, 60),
);
for (const [name, words] of Object.entries(WORDINGS)) {
  const added = { ten: [], possible: [], confident: [] };
  for (const { text, path } of seen) {
    const area = own.filter((r) => recipeCoversPath(r.paths, path));
    const first = new Set(
      scored(await vectorOf(text), area, both)
        .slice(0, 10)
        .map(({ recipe }) => recipe),
    );
    const vectors = [];
    for (const line of words({ path: path.includes(".") ? path : `${path}/x.ts`, kind: "edit" })) {
      vectors.push(await vectorOf(line));
    }
    const extra = (list) => list.filter((r) => !first.has(r)).length;
    added.ten.push(extra(topN(10, both)(vectors, area)));
    added.possible.push(extra(above(ownLimits.possible, both)(vectors, area)));
    added.confident.push(extra(above(ownLimits.confident, both)(vectors, area)));
  }
  console.log(
    `  ${name.padEnd(46)}`,
    Object.entries(added)
      .map(([k, v]) => `${k} +${(v.reduce((a, b) => a + b) / v.length).toFixed(1)}`)
      .join("  "),
  );
}
writeFileSync(CACHE, JSON.stringify(cache));
