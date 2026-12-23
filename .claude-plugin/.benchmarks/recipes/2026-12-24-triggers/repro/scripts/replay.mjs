// Replays recipe triggers over history: which commits would get an `unchecked` / `unverifiable` row.
// usage: [SKIP=n] [ROWS=400] node replay.mjs <checkout, built> <recipes dir> <commits> [--rows]
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const [repo, dir, count, flag] = process.argv.slice(2);
const load = (p) => import(pathToFileURL(join(repo, "build/core", p)).href);
const { parseRecipe } = await load("domains/ingest/pipeline/chunker/recipe/recipe-format.js");
const { describeRecipeTrigger, recipeCoversPath, recipeFitsMode, recipeTriggerMatcher } = await load(
  "domains/explore/recipes/index.js",
);
const recipes = readdirSync(dir, { recursive: true })
  .filter((f) => f.endsWith(".md"))
  .map((f) => ({ id: f.slice(0, -3), ...parseRecipe(readFileSync(join(dir, f), "utf8"), f).payload }))
  .filter((r) => r.triggers.length)
  .map((r) => ({ ...r, matchers: r.triggers.map((t) => [describeRecipeTrigger(t), recipeTriggerMatcher(t)]) }));
const git = (...a) => execFileSync("git", a, { cwd: repo, encoding: "utf8", maxBuffer: 1 << 30 });
const log = git(
  "log",
  `--skip=${process.env.SKIP ?? 0}`,
  "-n",
  count,
  "--no-merges",
  "-U0",
  "-M",
  "--no-color",
  "--no-ext-diff",
  "--format=%x01%h",
  "-p",
  "--",
  "src",
  "tests",
  "scripts",
  "plugins",
  "benchmarks",
);
const rows = [];
for (const block of log.split("\x01").slice(1)) {
  const commit = block.slice(0, block.indexOf("\n"));
  for (const part of block.split(/^diff --git /m).slice(1)) {
    const file = /^\+\+\+ b\/(.*)$/m.exec(part)?.[1];
    if (!file) continue;
    const mode = /^--- \/dev\/null$/m.test(part) ? "create" : "edit";
    const added = part
      .split("\n")
      .filter((l) => l.startsWith("+") && !l.startsWith("+++ "))
      .map((l) => l.slice(1));
    let text;
    for (const r of recipes) {
      if (!recipeCoversPath(r.paths, file) || !recipeFitsMode(r, mode)) continue;
      const hit = r.matchers.flatMap(([t, matches]) => {
        const l = added.find(matches);
        return l === undefined ? [] : [[t, l]];
      });
      if (!hit.length) continue;
      text ??= git("show", `${commit}:${file}`);
      const state = r.check === undefined ? "unverifiable" : text.includes(r.check) ? "followed" : "unchecked";
      rows.push({ commit, file, recipe: r.id, trigger: hit[0][0], line: hit[0][1].trim().slice(0, 140), state });
    }
  }
}
const by = {};
for (const r of rows) {
  const b = (by[r.recipe] ??= { followed: 0, unchecked: 0, unverifiable: 0 });
  b[r.state]++;
}
console.log(
  `commits=${log.split("\x01").length - 1} recipes=${recipes.length} commitsWithUnchecked=${new Set(rows.filter((r) => r.state === "unchecked").map((r) => r.commit)).size}`,
);
for (const r of recipes) console.log(r.id.padEnd(58), JSON.stringify(by[r.id] ?? {}));
if (flag === "--rows") {
  for (const r of rows.filter((x) => x.state !== "followed").slice(0, Number(process.env.ROWS ?? 400))) {
    console.log([r.state, r.commit, r.recipe, r.file, r.trigger, r.line].join(" | "));
  }
}
