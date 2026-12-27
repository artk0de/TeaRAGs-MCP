import { globSync, readFileSync } from "node:fs";

const R = process.env.TEA_RAGS_CHECKOUT,
  W = process.env.RECIPES_TREE ?? R;
const { parseRecipe } = await import(R + "/build/core/domains/ingest/pipeline/chunker/recipe/recipe-format.js");
const { selectRecipesForReview } = await import(R + "/build/core/domains/explore/recipes/recipe-review.js");
const rs = globSync("recipes/*/**/*.md", { cwd: W }).map((p) => {
  const r = parseRecipe(readFileSync(W + "/" + p, "utf8"), p);
  return { relativePath: p, recipe: r.recipe ?? r.payload ?? r };
});
const { queries } = JSON.parse(readFileSync("data.json", "utf8"));
for (const s of ["short", "mr"]) {
  const k = queries
    .filter((q) => q.set === s && q.applies)
    .map((q) => selectRecipesForReview(rs, q.files).selected.findIndex((x) => x.recipe.relativePath === q.need) + 1);
  console.log(
    s,
    k.join(),
    "top5",
    k.filter((x) => x <= 5).length,
    "top10",
    k.filter((x) => x <= 10).length,
    "worst",
    Math.max(...k),
  );
}
