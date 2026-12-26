// A find_recipe MCP server over a rule set: the built scoring, no Qdrant, no lookup log. RECIPE_ARM=before answers as
// the previous release did; RECIPE_REF=<commit> serves the project's recipes of that commit. Usage: node recipe-server.mjs <checkout> <vector cache> ; MCP over stdio.
import { execSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const [ROOT, CACHE] = process.argv.slice(2);
const BEFORE = process.env.RECIPE_ARM === "before";
const load = async (path) => import(`${ROOT}/build/core/${path}`);
const { cosine, encodeVector } = await load("primitives/math/index.js");
const { recipeNullScores, computeRecipeCalibration } = await load("domains/ingest/infra/recipe-calibration.js");
const { parseRecipe } = await load("domains/ingest/pipeline/chunker/recipe/recipe-format.js");
const { changeCircumstancesOf, rankRecipesByCircumstance, recipeCoversPath, scoreRecipes } = await load(
  "domains/explore/recipes/index.js",
);
const { env, pipeline } = await import(`${ROOT}/node_modules/@huggingface/transformers/dist/transformers.node.mjs`);
env.allowRemoteModels = false;
env.localModelPath = `${homedir()}/.tea-rags/models/`;
const cache = existsSync(CACHE) ? JSON.parse(readFileSync(CACHE, "utf8")) : {};
let extractor;
async function vectorOf(text) {
  if (cache[text]) return cache[text];
  extractor ??= pipeline("feature-extraction", "onnx-community/granite-embedding-english-r2-ONNX", {
    dtype: "fp16",
    device: "cpu",
  });
  const model = await extractor;
  return (cache[text] = Array.from((await model(text, { pooling: "cls", normalize: true })).data));
}
const AREAS = {
  repository: "src/modules/*/repositories/**",
  handler: "src/modules/*/handlers/**",
  store: "web/src/stores/**",
  migration: "db/migrations/**",
  pipeline: "etl/pipelines/**",
  project: "**",
};
const own = execSync("git ls-files recipes", { cwd: ROOT })
  .toString()
  .trim()
  .split("\n")
  .filter((f) => f.endsWith(".md"));
const { RECIPE_REF } = process.env;
const textOf = (file) =>
  RECIPE_REF
    ? execSync(`git show "${RECIPE_REF}:${file}"`, { cwd: ROOT }).toString()
    : readFileSync(`${ROOT}/${file}`, "utf8");
const SETS = {
  acme: () =>
    JSON.parse(
      readFileSync(
        fileURLToPath(new URL(`../${process.env.RECIPE_RULES ?? "data2"}/rules.json`, import.meta.url)),
        "utf8",
      ),
    ).map(({ id, layer, when, what }) => ({
      relativePath: `recipes/${layer}/${id}.md`,
      recipe: { when, what, paths: [AREAS[layer]] },
    })),
  "tea-rags": () => own.map((f) => ({ relativePath: f, recipe: parseRecipe(textOf(f), f).payload })),
};
const loaded = {};
async function corpus(name) {
  const rules = SETS[name]();
  const lines = [];
  const documents = [];
  for (const [recipeIndex, { recipe }] of rules.entries()) {
    documents.push(await vectorOf([...recipe.when, recipe.what].join("\n")));
    for (const line of recipe.when) lines.push({ recipeIndex, vector: await vectorOf(line) });
  }
  const whenVectors = Object.fromEntries(
    rules.map(({ relativePath }, i) => [
      relativePath,
      lines.filter((l) => l.recipeIndex === i).map((l) => encodeVector(l.vector)),
    ]),
  );
  const calibration = computeRecipeCalibration(recipeNullScores(lines, documents), rules.length);
  return { rules, documents, stats: { areaTags: [], calibration, whenVectors } };
}
async function findRecipe({ project, path = "", intent = "", relativePath: named = "", mode, limit }) {
  // As the server does since 2026-12-24: a bare name counts from the folder in `path`. The stand has no files to look at.
  const folder = path.replace(/^\/repo\/?|^\.\/?|\/$/g, "");
  const relativePath = folder && !named.includes("/") ? `${folder}/${named}` : named;
  const { rules, documents, stats } = await (loaded[project] ??= corpus(project));
  const vector = await vectorOf(intent);
  const scored = scoreRecipes(
    rules.map((r, i) => ({ ...r, score: cosine(vector, documents[i]) })),
    vector,
    stats,
  ).recipes;
  const fits = ({ recipe }) =>
    recipeCoversPath(recipe.paths, relativePath) && (!recipe.mode || !mode || recipe.mode === mode);
  const list = scored
    .filter(fits)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit ?? Number(process.env.RECIPE_LIMIT || 10));
  if (!BEFORE && limit === undefined) {
    const vectors = [];
    for (const text of changeCircumstancesOf(relativePath, mode)) vectors.push(await vectorOf(text));
    const wide = rankRecipesByCircumstance(scored, vectors, stats).filter(fits).slice(0, 12);
    list.push(...wide.filter((rule) => !list.some((listed) => listed.relativePath === rule.relativePath)));
  }
  const columns = ["relativePath", "collection", "what", ...(BEFORE ? [] : ["when"])];
  const rows = list.map((r) => [r.relativePath, "recipes", r.recipe.what, ...(BEFORE ? [] : [r.recipe.when])]);
  return { match: list.length ? "possible" : "none", recipes: { columns, rows } };
}
const { registerFindRecipeTool } = await load("api/tools/find-recipe.js");
let description;
registerFindRecipeTool({}, { app: {}, register: (_server, _name, config) => ({ description } = config) });
const TOOL = {
  name: "find_recipe",
  description: BEFORE ? process.env.RECIPE_DESCRIPTION : description,
  inputSchema: {
    type: "object",
    properties: {
      project: { type: "string" },
      path: { type: "string" },
      intent: {
        type: "string",
        description: "What you will change in relativePath, not the whole task, in task words. Required unless tag.",
      },
      relativePath: {
        type: "string",
        description: "File or directory you will change; pass it whenever known: lists the rules covering it.",
      },
      mode: {
        type: "string",
        enum: ["create", "edit"],
        description: "New file or existing one; default: whether relativePath exists.",
      },
      limit: { type: "number" },
    },
  },
};
const send = (id, result) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, result })}\n`);
createInterface({ input: process.stdin }).on("line", async (line) => {
  const { id, method, params } = JSON.parse(line);
  if (method === "initialize") {
    send(id, {
      protocolVersion: params.protocolVersion,
      capabilities: { tools: {} },
      serverInfo: { name: "tea-rags", version: "0" },
    });
  } else if (method === "tools/list") send(id, { tools: [TOOL] });
  else if (method === "tools/call") {
    send(id, { content: [{ type: "text", text: JSON.stringify(await findRecipe(params.arguments)) }] });
  } else if (id !== undefined) send(id, {});
});
