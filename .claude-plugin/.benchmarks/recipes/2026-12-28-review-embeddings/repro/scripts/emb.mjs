import { globSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";

const R = process.env.TEA_RAGS_CHECKOUT,
  W = process.env.RECIPES_TREE ?? R;
const [, , which] = process.argv;
const M = {
  granite: ["onnx-community/granite-embedding-english-r2-ONNX", "fp16", "cls"],
  jina: ["jinaai/jina-embeddings-v2-base-code", "fp16", "mean"],
}[which];
const { parseRecipe } = await import(`${R}/build/core/domains/ingest/pipeline/chunker/recipe/recipe-format.js`);
const { selectRecipesForReview } = await import(`${R}/build/core/domains/explore/recipes/recipe-review.js`);
const { env, pipeline } = await import(`${R}/node_modules/@huggingface/transformers/dist/transformers.node.mjs`);
env.allowRemoteModels = false;
env.localModelPath = `${homedir()}/.tea-rags/models/`;
const ex = await pipeline("feature-extraction", M[0], {
  dtype: M[1],
  device: "cpu",
  session_options: { intraOpNumThreads: 6 },
});
const cache = new Map();
const vec = async (text) => {
  const t = text.slice(0, 8000);
  if (!cache.has(t)) cache.set(t, (await ex(t, { pooling: M[2], normalize: true })).data);
  return cache.get(t);
};
const dot = (a, b) => {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
};
const recipes = globSync("recipes/*/**/*.md", { cwd: W }).map((p) => {
  const r = parseRecipe(readFileSync(`${W}/${p}`, "utf8"), p);
  const recipe = r.recipe ?? r.payload ?? r;
  return { relativePath: p, recipe };
});
if (!recipes[0].recipe.whenOnReview) {
  console.log(JSON.stringify(recipes[0]).slice(0, 500));
  process.exit(1);
}
const { queries, merges } = JSON.parse(readFileSync("data.json", "utf8"));
const RV = new Map();
for (const r of recipes) RV.set(r.relativePath, await Promise.all(r.recipe.whenOnReview.map(vec)));
const added = (t) =>
  t
    .split("\n")
    .filter((l) => /^\+(?!\+\+)/.test(l))
    .map((l) => l.slice(1))
    .join("\n") || t;
const hunks = (t) => {
  const out = [];
  let file = "";
  for (const part of t.split(/^(?=diff --git |@@ |(?:src|tests|plugins)\/\S+(?: \(new file\))?$)/m)) {
    const m = /^diff --git a\/(\S+)/.exec(part);
    if (m) {
      file = m[1];
      continue;
    }
    if (/[^\s]/.test(part)) out.push(`${file}\n${part}`);
  }
  return out;
};
const V = {
  whole: (q) => [q.text],
  added: (q) => [added(q.text)],
  hunks: (q) => hunks(q.text),
  described: (q) => q.lines,
};
const out = [];
for (const q of queries) {
  const cov = selectRecipesForReview(recipes, q.files).selected.map((s) => s.recipe.relativePath);
  const row = {
    id: q.id,
    set: q.set,
    applies: q.applies,
    need: q.need,
    list: cov.length,
    covered: cov.includes(q.need),
    rank: {},
    score: {},
  };
  for (const [n, f] of Object.entries(V)) {
    const qs = await Promise.all(f(q).map(vec));
    const s = cov
      .map((p) => [p, Math.max(...qs.flatMap((a) => RV.get(p).map((b) => dot(a, b))))])
      .sort((a, b) => b[1] - a[1]);
    row.rank[n] = s.findIndex((x) => x[0] === q.need) + 1;
    row.score[n] = s.find((x) => x[0] === q.need)?.[1];
  }
  out.push(row);
}
const sizes = merges.map((f) => selectRecipesForReview(recipes, f).selected.length).sort((a, b) => a - b);
const chars = (r) => r.relativePath.length + r.recipe.what.length + r.recipe.whenOnReview.join("").length;
writeFileSync(
  `${which}.json`,
  JSON.stringify({
    out,
    sizes,
    files: merges.map((m) => m.length),
    avgChars: recipes.reduce((s, r) => s + chars(r), 0) / recipes.length,
  }),
);
