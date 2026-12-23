/**
 * `tea-rags recipes validate <path>` — checks recipe files by the indexer's own
 * rules before they are indexed (bd tea-rags-mcp-hyp8y). Reads files only: no
 * index, Qdrant, embedding server or config, so it works on an unconfigured
 * machine and on a draft outside any project. `recipes misses` lives in
 * `recipes-misses.ts`.
 */

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";

import type { Argv, CommandModule } from "yargs";

import { unmatchedRecipePathsIn, validateRecipeSource, type RecipeValidationResult } from "../../core/api/index.js";
import { createColorizer } from "../infra/color.js";
import { runRecipesMisses } from "./recipes-misses.js";

interface RecipesValidateArgs {
  /** A recipe file, or a directory holding `recipes/` directories. */
  path: string;
  json?: boolean;
}

/** One validated file, or the given path itself when it offers nothing to validate. */
type RecipeFileResult = { path: string } & RecipeValidationResult & {
    /** `paths` globs naming no file of the project: a warning, the recipe stays valid. */
    unmatchedPaths?: string[];
  };

const RECIPES_DIRECTORY = "recipes";

/** The nearest directory at or above `directory` that holds `.git` (a directory, or a worktree's file). */
function findEnclosingGitRoot(directory: string): string | undefined {
  if (existsSync(join(directory, ".git"))) return directory;
  const parent = dirname(directory);
  return parent === directory ? undefined : findEnclosingGitRoot(parent);
}

/** The project a recipe's `paths` are read against: its own repository, else the one around the current directory. */
function projectRootOf(recipeFile: string): string {
  const cwd = process.cwd();
  return findEnclosingGitRoot(dirname(recipeFile)) ?? findEnclosingGitRoot(cwd) ?? cwd;
}

/** Every `*.md` below `directory` that is under a `recipes/` directory, dot directories and node_modules aside. */
function collectRecipeFiles(directory: string, underRecipes: boolean): string[] {
  return readdirSync(directory, { withFileTypes: true })
    .sort((a, b) => a.name.localeCompare(b.name))
    .flatMap((entry) => {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === "node_modules" || entry.name.startsWith(".")) return [];
        return collectRecipeFiles(path, underRecipes || entry.name === RECIPES_DIRECTORY);
      }
      return underRecipes && entry.name.endsWith(".md") ? [path] : [];
    });
}

/** Whether the given directory is named `recipes` or lies inside one, within its repository. */
function isInsideRecipes(directory: string): boolean {
  const root = findEnclosingGitRoot(directory);
  const path = root === undefined ? directory : relative(root, directory);
  return path.split(sep).includes(RECIPES_DIRECTORY);
}

function validateRecipeFile(path: string): RecipeFileResult {
  const absolutePath = resolve(process.cwd(), path);
  let source: string;
  try {
    source = readFileSync(absolutePath, "utf8");
  } catch (error) {
    return { path, ok: false, field: "file", reason: `cannot be read: ${(error as Error).message}` };
  }
  const verdict = validateRecipeSource(source, path);
  if (!verdict.ok) return { path, ...verdict };
  const unmatched = unmatchedRecipePathsIn(projectRootOf(absolutePath), [
    { relativePath: path, paths: verdict.recipe.paths },
  ]);
  return { path, ...verdict, ...(unmatched && { unmatchedPaths: unmatched.map(({ glob }) => glob) }) };
}

function validateRecipePath(path: string): RecipeFileResult[] {
  const target = resolve(process.cwd(), path);
  if (!existsSync(target)) return [{ path, ok: false, field: "path", reason: "does not exist" }];
  if (!statSync(target).isDirectory()) return [validateRecipeFile(path)];
  const files = collectRecipeFiles(target, isInsideRecipes(target));
  if (files.length === 0) {
    return [{ path, ok: false, field: "path", reason: "holds no recipe (*.md under a recipes/ directory)" }];
  }
  return files.map((file) => validateRecipeFile(join(path, relative(target, file))));
}

function writeReport(results: readonly RecipeFileResult[]): void {
  const c = createColorizer();
  for (const result of results) {
    if (result.ok) {
      const { paths, tags } = result.recipe;
      const facts = `area: ${paths.join(", ")}  tags: ${tags.join(", ") || "none"}`;
      process.stdout.write(`${c.ok("ok")} ${result.path}  ${c.dim(facts)}\n`);
      for (const glob of result.unmatchedPaths ?? []) {
        process.stdout.write(`  ${c.warn(`warning: paths: "${glob}" matches no file of the project`)}\n`);
      }
    } else {
      process.stdout.write(`${result.path}: ${c.alert(`${result.field}: ${result.reason}`)}\n`);
    }
  }
  const valid = results.filter((result) => result.ok).length;
  process.stdout.write(`${valid} valid, ${results.length - valid} invalid\n`);
}

export function runRecipesValidate(args: RecipesValidateArgs): void {
  const results = validateRecipePath(args.path);
  const valid = results.every((result) => result.ok);
  if (args.json) process.stdout.write(`${JSON.stringify({ valid, results }, null, 2)}\n`);
  else writeReport(results);
  if (!valid) process.exitCode = 1;
}

export const recipesCommand: CommandModule = {
  command: "recipes",
  describe: "Check a project's recipe files and list the lookups they left without a sure rule",
  builder: (yargs: Argv): Argv =>
    yargs
      .command(
        "validate <path>",
        "Validate a recipe file, or every recipe under a directory",
        (y) =>
          y
            .positional("path", { type: "string", demandOption: true, describe: "Recipe file or directory" })
            .option("json", { type: "boolean", describe: "Print the results as JSON" }),
        (argv) => {
          runRecipesValidate(argv);
        },
      )
      .command(
        "misses",
        "List the find_recipe lookups the project had no sure rule for, newest first",
        (y) =>
          y
            .option("project", { type: "string", describe: "Project alias" })
            .option("path", { type: "string", describe: "Project directory (default: the current one)" })
            .option("limit", { type: "number", describe: "Entries to print (default: all)" })
            .option("json", { type: "boolean", describe: "Print the entries as JSON" }),
        (argv) => {
          runRecipesMisses(argv);
        },
      )
      .demandCommand(1, "Please specify a recipes subcommand."),
  handler: () => {},
};
