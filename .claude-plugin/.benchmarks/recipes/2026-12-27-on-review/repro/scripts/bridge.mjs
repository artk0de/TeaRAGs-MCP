// Answers the cells' tea-rags calls from outside their sandbox. Reads go to the real index of the base commit;
// review_changes runs the real recipe sections over the cell's own diff, because the cell is not indexed.
// Usage: bridge.mjs <new checkout> <base checkout> <port file> <log>
import { execFile, execFileSync } from "node:child_process";
import { appendFileSync, existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";

const [NEW, BASE, portFile, log] = process.argv.slice(2);
const load = (p) => import(join(NEW, "build/core", p));
const { recipeTriggersSectionProvider, recipeReviewSectionProvider } = await load(
  "api/internal/ops/review-sections/index.js",
);
const { parseRecipe } = await load("domains/ingest/pipeline/chunker/recipe/recipe-format.js");
const { selectRecipesForReview } = await load("domains/explore/index.js");
const run = (root, args) =>
  new Promise((ok) =>
    execFile(
      "node",
      [join(root, "build/cli/index.js"), ...args],
      { cwd: BASE, encoding: "utf8", maxBuffer: 1 << 27, timeout: 90000 },
      (e, out, err) => ok({ status: e ? 1 : 0, stdout: out || (e ? err.slice(-600) : "") }),
    ),
  );
const recipesAt = (root) =>
  readdirSync(join(root, "recipes"), { recursive: true })
    .filter((f) => f.endsWith(".md"))
    .map((f) => `recipes/${f}`)
    .map((relativePath) => ({
      relativePath,
      recipe: parseRecipe(readFileSync(join(root, relativePath), "utf8"), relativePath).payload,
    }));
const recipes = { with: recipesAt(NEW), without: recipesAt(BASE) };
async function review(cwd, arm, wanted) {
  const git = (...a) => execFileSync("git", a, { cwd, encoding: "utf8", maxBuffer: 1 << 26 });
  const addedFiles = new Set(git("diff", "--name-only", "--diff-filter=A", "main").split("\n").filter(Boolean));
  const files = git("diff", "--name-only", "main").split("\n").filter(Boolean);
  const addedRanges = new Map();
  let file;
  for (const line of git("diff", "-U0", "main").split("\n")) {
    if (line.startsWith("+++ ")) file = line.slice(6);
    const h = /^@@ -\S+ \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (h && h[2] !== "0") {
      addedRanges.set(file, [...(addedRanges.get(file) ?? []), { start: +h[1], end: +h[1] + +(h[2] ?? 1) - 1 }]);
    }
  }
  const context = {
    recipeCollections: [{ name: "recipes", collectionName: "recipes", admits: (p) => /^recipes\/.*\.md$/.test(p) }],
    readRecipes: async () => recipes[arm],
    scope: { files, addedFiles, addedRanges },
    readTreeFileText: (p) => (existsSync(join(cwd, p)) ? readFileSync(join(cwd, p), "utf8") : undefined),
    treePathExists: (p) => existsSync(join(cwd, p)),
  };
  const ids = [
    "naming",
    "incompleteChange",
    "cohesion",
    "architecture",
    "norms",
    "docReferences",
    "recipeTriggers",
    ...(arm === "with" ? ["recipeReview"] : []),
  ];
  const bad = (wanted ?? []).filter((id) => !ids.includes(id));
  if (bad.length) return { error: `unknown section ${bad.join(", ")}` };
  const sections = {};
  for (const id of wanted ?? ids) {
    const provider = { recipeTriggers: recipeTriggersSectionProvider, recipeReview: recipeReviewSectionProvider }[id];
    sections[id] = provider
      ? { built: true, ...(await provider.run(context)) }
      : { built: false, reason: "this checkout has no code graph" };
  }
  return { review: { changedFiles: files.length, sections } };
}
function reviewRecipes({ relativePath, tag }) {
  const files = [relativePath ?? []].flat().map((f) => ({ relativePath: f }));
  const { selected, withoutReviewCondition } = selectRecipesForReview(
    recipes.with.filter(({ recipe }) => !tag || recipe.tags.includes(tag)),
    files,
  );
  return {
    match: selected.length ? "possible" : "none",
    recipes: selected.map(({ recipe: r, files: f }) => ({
      relativePath: r.relativePath,
      collection: "recipes",
      what: r.recipe.what,
      whenOnReview: r.recipe.whenOnReview,
      files: f,
    })),
    withoutReviewCondition,
  };
}
const READ = /^(find_|get_|semantic_search|hybrid_search|search_code|rank_chunks|trace_path|list_projects|review_docs)/;
async function answer({ op, cwd, arm, name, args }) {
  if (op === "cli") {
    return /^(prime|resource|project)$/.test(args[0] ?? "")
      ? run(
          arm === "with" ? NEW : BASE,
          args.map((a) => (a.startsWith(cwd) ? BASE : a)),
        )
      : { status: 0, stdout: "" };
  }
  if (name === "review_changes") return { text: JSON.stringify(await review(cwd, arm, args.sections)) };
  if (name === "find_recipe" && args.mode === "review") {
    return { text: JSON.stringify(arm === "with" ? reviewRecipes(args) : { error: "mode: create | edit" }) };
  }
  if (!READ.test(name)) return { text: `${name} is disabled here` };
  const { path: _p, ...rest } = args;
  const text = (await run(BASE, ["call", name, JSON.stringify({ ...rest, project: "tea-rags", path: BASE })])).stdout;
  return { text: text.replaceAll(BASE, cwd) };
}
const server = createServer(async (req, res) => {
  let body = "";
  for await (const c of req) body += c;
  const q = JSON.parse(body);
  let a;
  try {
    a = await answer(q);
  } catch (e) {
    a = { text: String(e?.stack ?? e).slice(0, 600), status: 1, stdout: "" };
  }
  appendFileSync(log, `${JSON.stringify({ ...q, size: JSON.stringify(a).length })}\n`);
  res.end(JSON.stringify(a));
});
server.listen(0, "127.0.0.1", () => writeFileSync(portFile, String(server.address().port)));
