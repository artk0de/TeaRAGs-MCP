// Answers the cells' tea-rags calls from outside their sandbox: a lookup goes to the real build (the shared recipes
// collection), the end-of-turn check runs the real `recipeTriggers` section over the cell's own diff and recipe files.
// Usage: bridge.mjs <built checkout> <port file> <log> [alias and path of the project that holds the recipes]
import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const [main, portFile, log, project = "tea-rags", projectPath = main] = process.argv.slice(2);
const load = (path) => import(pathToFileURL(join(main, "build/core", path)).href);
const { recipeTriggersSectionProvider } = await load("api/internal/ops/review-sections/recipe-triggers-section.js");
const { parseRecipe } = await load("domains/ingest/pipeline/chunker/recipe/recipe-format.js");

function callTool(name, args) {
  const run = spawnSync("node", [join(main, "build/cli/index.js"), "call", name, JSON.stringify(args)], {
    cwd: projectPath,
    encoding: "utf8",
    maxBuffer: 1 << 26,
  });
  if (run.status !== 0) return { error: (run.stdout + run.stderr).slice(-400) };
  const answer = JSON.parse(run.stdout);
  delete answer.workingTree;
  return answer;
}

/** What the hooks of the tea-rags plugins ask the command line for; nothing that writes. */
const READ_COMMANDS = [/^prime /, /^resource /, /^project (indexed|exist) /, /^call (review_changes|find_symbol) /];

function commandLine(args, cwd) {
  if (!READ_COMMANDS.some((allowed) => allowed.test(`${args.join(" ")} `))) return { status: 1, stdout: "" };
  const run = spawnSync("node", [join(main, "build/cli/index.js"), ...args], { cwd, encoding: "utf8" });
  return { status: run.status, stdout: run.stdout };
}

function findRecipe({ intent, relativePath, mode, tag, limit }, cwd) {
  const inCell = relativePath?.startsWith(cwd) ? relativePath.slice(cwd.length + 1) : relativePath;
  // The real server derives the mode from the caller's tree; that tree is the cell, which it cannot see.
  const kind = mode ?? (/\.\w+$/.test(inCell ?? "") ? (existsSync(join(cwd, inCell)) ? "edit" : "create") : undefined);
  return callTool("find_recipe", { project, path: projectPath, intent, relativePath: inCell, mode: kind, tag, limit });
}

function recipesOf(cwd) {
  const files = readdirSync(join(cwd, "recipes"), { recursive: true }).filter((file) => file.endsWith(".md"));
  return files.map((file) => {
    const relativePath = `recipes/${file}`;
    return { relativePath, recipe: parseRecipe(readFileSync(join(cwd, relativePath), "utf8"), relativePath).payload };
  });
}

async function triggers(cwd) {
  const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8", maxBuffer: 1 << 26 });
  const untracked = git("ls-files", "-o", "--exclude-standard").split("\n").filter(Boolean);
  const staged = git("diff", "--name-only", "--diff-filter=A", "HEAD").split("\n").filter(Boolean);
  const addedRanges = new Map(untracked.map((file) => [file, [{ start: 1, end: Number.MAX_SAFE_INTEGER }]]));
  let file;
  for (const line of git("diff", "-U0", "HEAD").split("\n")) {
    if (line.startsWith("+++ ")) file = line.slice(6);
    const hunk = /^@@ -\S+ \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (!hunk || hunk[2] === "0") continue;
    const start = Number(hunk[1]);
    addedRanges.set(file, [...(addedRanges.get(file) ?? []), { start, end: start + Number(hunk[2] ?? 1) - 1 }]);
  }
  const section = await recipeTriggersSectionProvider.run({
    recipeCollections: [
      { name: "recipes", collectionName: "recipes", admits: (path) => /^recipes\/.*\.md$/.test(path) },
    ],
    readRecipes: async () => recipesOf(cwd),
    scope: { files: [...addedRanges.keys()], addedFiles: new Set([...untracked, ...staged]), addedRanges },
    readTreeFileText: (path) => (existsSync(join(cwd, path)) ? readFileSync(join(cwd, path), "utf8") : undefined),
    treePathExists: (path) => existsSync(join(cwd, path)),
  });
  return { review: { sections: { recipeTriggers: { built: true, ...section } } } };
}

const server = createServer(async (request, response) => {
  let body = "";
  for await (const chunk of request) body += chunk;
  let answer;
  const { op, cwd, args } = JSON.parse(body);
  try {
    if (op === "find_recipe") answer = findRecipe(args, cwd);
    else if (op === "triggers") answer = await triggers(cwd);
    else answer = commandLine(args, cwd);
  } catch (error) {
    answer = { error: String(error?.stack ?? error) };
  }
  appendFileSync(log, `${JSON.stringify({ op, cwd, args, answer })}\n`);
  response.end(JSON.stringify(answer));
});
server.listen(0, "127.0.0.1", () => writeFileSync(portFile, String(server.address().port)));
