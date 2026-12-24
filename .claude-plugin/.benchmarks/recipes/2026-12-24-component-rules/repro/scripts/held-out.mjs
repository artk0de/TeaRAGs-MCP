// The built read path on a rule set, no server: what a find_recipe answer lists, before and after (bd tea-rags-mcp-hyp8y.11).
// From the repository root, after a build: node <this file> [data|data2] [--missed]
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = process.cwd();
const DATA = fileURLToPath(new URL(`../${process.argv[2] ?? "data2"}/`, import.meta.url));
const CACHE = resolve(process.env.CLAUDE_JOB_DIR ?? homedir(), "tmp/recipe-vectors.json");
const load = async (path) => import(`${ROOT}/build/core/${path}`);
const { cosine, encodeVector } = await load("primitives/math/index.js");
const { recipeNullScores, computeRecipeCalibration } = await load("domains/ingest/infra/recipe-calibration.js");
const { changeCircumstancesOf, rankRecipesByCircumstance, scoreRecipes } = await load(
  "domains/explore/recipes/index.js",
);
const { env, pipeline } = await import(`${ROOT}/node_modules/@huggingface/transformers/dist/transformers.node.mjs`);
env.allowRemoteModels = false;
env.localModelPath = `${homedir()}/.tea-rags/models/`;
const cache = existsSync(CACHE) ? JSON.parse(readFileSync(CACHE, "utf8")) : {};
const extractor = await pipeline("feature-extraction", "onnx-community/granite-embedding-english-r2-ONNX", {
  dtype: "fp16",
  device: "cpu",
});
const vectorOf = async (text) =>
  (cache[text] ??= Array.from((await extractor(text, { pooling: "cls", normalize: true })).data, (x) => +x.toFixed(6)));
// data3 holds rules only: the tasks and lookups are those of data2.
const read = (name) => {
  const own = `${DATA}${name}.json`;
  return JSON.parse(readFileSync(existsSync(own) ? own : own.replace("data3", "data2"), "utf8"));
};

const rules = read("rules");
const tasks = read("tasks");
const intents = new Map(read("lookups-today").map(({ id, intent }) => [id, intent]));
const documents = [];
const lines = [];
for (const [recipeIndex, { when, what }] of rules.entries()) {
  documents.push(await vectorOf([...when, what].join("\n")));
  for (const line of when) lines.push({ recipeIndex, vector: await vectorOf(line) });
}
const stats = {
  areaTags: [],
  calibration: computeRecipeCalibration(recipeNullScores(lines, documents), rules.length),
  whenVectors: Object.fromEntries(
    rules.map(({ id }, index) => [id, lines.filter((l) => l.recipeIndex === index).map((l) => encodeVector(l.vector))]),
  ),
};

const missed = {};
async function measure(name, added) {
  const kinds = {};
  const rows = [];
  let complete = 0;
  let recall = 0;
  for (const task of tasks) {
    const inArea = ({ rule }) => rule.layer === task.layer || rule.layer === "project";
    const intent = await vectorOf(intents.get(task.id));
    const candidates = rules.map((rule, index) => ({
      rule,
      relativePath: rule.id,
      recipe: { when: rule.when, paths: ["**"] },
      score: cosine(intent, documents[index]),
    }));
    const byIntent = scoreRecipes(candidates, intent, stats)
      .recipes.filter(inArea)
      .sort((a, b) => b.score - a.score);
    const vectors = [];
    for (const text of changeCircumstancesOf(task.path, task.kind === "create" ? "create" : "edit")) {
      vectors.push(await vectorOf(text));
    }
    const byCircumstance = rankRecipesByCircumstance(candidates, vectors, stats).filter(inArea);
    const listed = new Set([...byIntent.slice(0, 10), ...byCircumstance.slice(0, added)].map(({ rule }) => rule.id));
    const mandatory = rules.filter((r) => r.wide && r.layer === task.layer && r.kinds.includes(task.kind));
    const lost = mandatory.filter(({ id }) => !listed.has(id));
    if (added) for (const { id } of lost) missed[`${task.kind} ${id}`] = (missed[`${task.kind} ${id}`] ?? 0) + 1;
    recall += mandatory.length ? 1 - lost.length / mandatory.length : 1;
    rows.push(listed.size);
    const kind = (kinds[task.kind] ??= [0, 0]);
    kind[1]++;
    if (lost.length === 0) {
      complete++;
      kind[0]++;
    }
  }
  const percent = (part) => `${((100 * part) / tasks.length).toFixed(0)}%`;
  rows.sort((a, b) => a - b);
  console.log(
    `${name}: complete ${complete}/${tasks.length} (${percent(complete)}), recall ${percent(recall)},`,
    `rows ${(rows.reduce((a, b) => a + b) / rows.length).toFixed(1)} p95 ${rows[Math.floor(rows.length * 0.95)]} |`,
    Object.entries(kinds)
      .map(([kind, [hit, all]]) => `${kind} ${hit}/${all}`)
      .join(" "),
  );
}
console.log(`${rules.length} rules, ${tasks.length} tasks`);
await measure("before, 10 by the intent", 0);
await measure("built, 10 + 12", 12);
if (process.argv.includes("--missed")) console.log(missed);
writeFileSync(CACHE, JSON.stringify(cache));
