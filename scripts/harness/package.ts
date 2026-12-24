/**
 * Harness-neutral package plumbing: reads the plugin sources under `plugins/`
 * (written in the Claude Code dialect), picks the skills a harness package ships,
 * and writes a rendered package. Shared by every `scripts/gen-harness-*.ts`.
 */

import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

import { format, resolveConfig } from "prettier";

import { firstSentence, parseFrontmatter } from "./transform.js";

/** Folder holding every plugin source, relative to the repository root. */
export const PLUGINS_DIR = "plugins";
/** Plugin source folder, relative to the repository root. */
export const PLUGIN_SRC = `${PLUGINS_DIR}/tea-rags`;
export const PLUGIN_NAME = "tea-rags";
/** The wrapper plugin, shipped as its own package next to tea-rags in every harness marketplace. */
export const DINOPOWERS_NAME = "dinopowers";
export const DINOPOWERS_SRC = `${PLUGINS_DIR}/${DINOPOWERS_NAME}`;
/** The install / re-tune plugin: skills plus the Node helper scripts they run. */
export const SETUP_NAME = "tea-rags-setup";
export const SETUP_SRC = `${PLUGINS_DIR}/${SETUP_NAME}`;
/** The project-rules plugin: recipe skills plus the `recipe-gate.mjs` edit hook. */
export const RECIPES_NAME = "tea-rags-recipes";
export const RECIPES_SRC = `${PLUGINS_DIR}/${RECIPES_NAME}`;
/** Package folders every harness renders, in marketplace order. */
export const HARNESS_PACKAGES: readonly string[] = [PLUGIN_NAME, DINOPOWERS_NAME, SETUP_NAME, RECIPES_NAME];
/** Brand spelling of each package, for the harnesses whose UI shows a display name (ZCode, Qwen Code). */
export const DISPLAY_NAMES: Readonly<Record<string, string>> = {
  [PLUGIN_NAME]: "TeaRAGs",
  [DINOPOWERS_NAME]: "Dinopowers",
  [SETUP_NAME]: "TeaRAGs Setup",
  [RECIPES_NAME]: "TeaRAGs Recipes",
};

/**
 * Per-plugin icon sources (`<plugin>.png`), derived from `public/logo.png` — the recipe lives in
 * `assets/icons/README.md`. Shipped by the harnesses whose manifests can show an icon: ZCode
 * marketplace entries (`icon`) and the Cursor / Codex plugin manifests (`logo`). Claude Code's
 * marketplace schema has no icon field, so the Claude packages ship none.
 */
export const ICON_ASSETS_DIR = "assets/icons";

/**
 * Hook scripts every harness ships verbatim from `plugins/tea-rags/scripts/` (bd tea-rags-mcp-nknkg.2):
 * one implementation for Claude Code, Codex and Cursor, the harness picked by `--harness`.
 * `turn-routing.sh` re-injects the routing lines each user turn; `search-drift.sh` denies once after
 * a streak of looks at source by text search with no tea-rags call (a chained command is judged part by part;
 * literal searches and config / spec / migration paths are neutral; reads alone are never denied, bd tea-rags-mcp-nxg76). `reread-ledger.mjs` owns
 * read steering: the re-read note and the find_symbol nudge for raw reads of indexed source.
 * `standard-zone.ere` is the zone pattern both read from beside them.
 */
export const SHARED_HOOK_SCRIPTS = [
  "turn-routing.sh",
  "search-drift.sh",
  "reread-ledger.mjs",
  "standard-zone.ere",
] as const;

/** Single source of the per-turn routing lines (fenced block under "## The block to inject"). */
export const TURN_ROUTING_SOURCE = "rules/references/turn-routing.md";

export interface SourceSkill {
  name: string;
  dir: string;
  internal: boolean;
  fields: Record<string, string>;
  body: string;
  /** SKILL.md + every Markdown file under the skill folder, joined — reference scan. */
  text: string;
}

export interface PluginManifest {
  version: string;
  description: string;
  author?: { name: string; email?: string };
  keywords?: string[];
}

/** Every file under `dir`, sorted, depth-first. */
export function walk(dir: string): string[] {
  return readdirSync(dir)
    .sort()
    .flatMap((entry) => {
      const full = join(dir, entry);
      return statSync(full).isDirectory() ? walk(full) : [full];
    });
}

export function readManifest(pluginRoot: string): PluginManifest {
  return JSON.parse(readFileSync(join(pluginRoot, ".claude-plugin/plugin.json"), "utf8")) as PluginManifest;
}

export function readSkills(pluginRoot: string): SourceSkill[] {
  const skillsDir = join(pluginRoot, "skills");
  return readdirSync(skillsDir)
    .sort()
    .filter((name) => existsSync(join(skillsDir, name, "SKILL.md")))
    .map((name) => {
      const dir = join(skillsDir, name);
      const { fields, body } = parseFrontmatter(readFileSync(join(dir, "SKILL.md"), "utf8"));
      const text = walk(dir)
        .filter((file) => file.endsWith(".md"))
        .map((file) => readFileSync(file, "utf8"))
        .join("\n");
      return { name, dir, internal: fields["user-invocable"] === "false", fields, body, text };
    });
}

function mentions(text: string, name: string): boolean {
  return new RegExp(`(?<![\\w-])${name}(?![\\w-])`).test(text);
}

/**
 * Every user-invocable skill, plus each internal (`user-invocable: false`) skill
 * a shipped skill names — transitively, since the referencing skill calls it at
 * runtime. Internal skills get a short description naming their callers.
 */
export function selectSkills(skills: SourceSkill[]): { skill: SourceSkill; callers: string[] }[] {
  const shipped = new Set(skills.filter((skill) => !skill.internal).map((skill) => skill.name));
  let grew = true;
  while (grew) {
    grew = false;
    for (const skill of skills) {
      if (shipped.has(skill.name)) continue;
      if (skills.some((other) => shipped.has(other.name) && mentions(other.text, skill.name))) {
        shipped.add(skill.name);
        grew = true;
      }
    }
  }
  return skills
    .filter((skill) => shipped.has(skill.name))
    .map((skill) => ({
      skill,
      callers: skills
        .filter((other) => other.name !== skill.name && shipped.has(other.name) && mentions(other.text, skill.name))
        .map((other) => other.name),
    }));
}

/** Short description of an internal skill, naming its callers in the harness's mention form. */
export function internalDescription(
  skill: SourceSkill,
  callers: string[],
  skillMention: (name: string) => string,
): string {
  const purpose = firstSentence(skill.fields.description || skill.body);
  return `Internal step invoked by ${callers.map((name) => skillMention(name)).join(", ")}. ${purpose}`;
}

/**
 * Plugin files outside `skills/` that shipped Markdown links to by relative path
 * (`../../repair/<family>.md` → the whole `repair/` folder), transitively.
 */
export function linkedPluginFiles(pluginRoot: string, seeds: string[]): string[] {
  const skillsDir = join(pluginRoot, "skills");
  const found = new Set<string>();
  const queue = seeds.filter((file) => file.endsWith(".md"));
  while (queue.length > 0) {
    const from = queue.pop() as string;
    for (const [link] of readFileSync(from, "utf8").matchAll(/(?:\.\.\/)+[\w./<>-]+/g)) {
      const target = resolve(dirname(from), link.split("<")[0]);
      const inside = relative(pluginRoot, target);
      if (inside.startsWith("..") || !relative(skillsDir, target).startsWith("..") || !existsSync(target)) continue;
      for (const file of statSync(target).isDirectory() ? walk(target) : [target]) {
        if (found.has(file)) continue;
        found.add(file);
        if (file.endsWith(".md")) queue.push(file);
      }
    }
  }
  return [...found].sort();
}

/** A hook of the recipes package, run by `node` with the harness named: the gate before edits, the check at a turn's end. */
export function recipeHookCommand(
  script: "recipe-gate" | "recipe-check",
  pluginRootVar: string,
  harness: string,
): string {
  return `node "${pluginRootVar}/scripts/${script}.mjs" --harness ${harness}`;
}

/** Seconds the end-of-turn check may take: its `review_changes` call stops itself at 15. */
export const RECIPE_CHECK_TIMEOUT = 20;

/**
 * Tool names of `find_recipe` and `review_changes` at PostToolUse: the server as named, Codex code mode's `mcp__tea_rags__`,
 * the display spelling a manually added server may carry, a plugin prefix.
 */
export const RECIPE_ANSWER_TOOL_MATCHER = "^mcp__.*[Tt][Ee][Aa][-_]?[Rr][Aa][Gg][Ss].*__(find_recipe|review_changes)$";

/** Pretty-printed JSON with a trailing newline. */
export function json(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

/**
 * The package sorted by path, `.md` / `.json` / `.mdc` files Prettier-formatted
 * with the config that applies at their committed place, so the render is
 * byte-identical to what lint-staged would leave there.
 */
export async function formatPackage(
  root: string,
  packageDir: string,
  files: Map<string, string>,
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const [path, content] of [...files].sort(([a], [b]) => a.localeCompare(b))) {
    if (!/\.(md|mdc|json)$/.test(path)) {
      out.set(path, content);
      continue;
    }
    const filepath = join(root, packageDir, path);
    const config = await resolveConfig(filepath);
    const parser = path.endsWith(".mdc") ? { parser: "markdown" } : {};
    out.set(path, await format(content, { ...config, ...parser, filepath }));
  }
  return out;
}

/** Replace `<root>/<packageDir>` with `rendered`; shell scripts made executable. */
export function writePackage(root: string, packageDir: string, rendered: Map<string, string>): number {
  const dir = join(root, packageDir);
  rmSync(dir, { recursive: true, force: true });
  for (const [path, content] of rendered) {
    const target = join(dir, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content, "utf8");
    if (path.endsWith(".sh")) chmodSync(target, 0o755);
  }
  return rendered.size;
}

/**
 * Copy `<plugin>.png` icon sources into `<harnessDir>/<plugin>/icon.png` after a text render.
 * Binary files cannot ride through the Prettier text pipeline, so this runs after `writePackage`.
 * A root without `assets/icons/` (unit-test fixtures) copies nothing, keeping render-only
 * fixtures byte-stable; write tests that copy `assets/` in assert the shipped bytes.
 */
export function copyIconAssets(root: string, harnessDir: string, plugins: readonly string[]): number {
  const iconsDir = join(root, ICON_ASSETS_DIR);
  if (!existsSync(iconsDir)) return 0;
  let copied = 0;
  for (const name of plugins) {
    const source = join(iconsDir, `${name}.png`);
    if (!existsSync(source)) continue;
    const target = join(root, harnessDir, name, "icon.png");
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(source, target);
    copied += 1;
  }
  return copied;
}

/** A repository-root file (a marketplace manifest), Prettier-formatted like the committed one. */
export async function formatRootFile(root: string, path: string, content: string): Promise<string> {
  return (await formatPackage(root, ".", new Map([[path, content]]))).get(path) as string;
}

/** Write a repository-root file, creating its folder. */
export function writeRootFile(root: string, path: string, content: string): void {
  const target = join(root, path);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content, "utf8");
}
