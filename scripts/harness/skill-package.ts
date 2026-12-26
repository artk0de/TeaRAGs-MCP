/**
 * The plugins shipped as skills plus Node scripts and nothing harness-specific besides the manifest and
 * the hook wiring — tea-rags-setup and tea-rags-recipes — for every non-Claude harness: skills in the
 * harness dialect, `scripts/*.mjs` verbatim. The caller writes the manifest and any `hooks/hooks.json`.
 */

import { readFileSync } from "node:fs";
import { join, relative } from "node:path";

import {
  json,
  PLUGINS_DIR,
  readManifest,
  readSkills,
  RECIPES_NAME,
  selectSkills,
  walk,
  type PluginManifest,
} from "./package.js";
import type { SkillOptions } from "./transform.js";

export interface SkillPackageDialect {
  /** A source SKILL.md in the harness dialect. */
  skill: (md: string, options: SkillOptions) => string;
  /** Any other Markdown in the harness dialect. */
  text: (md: string, skillNames: ReadonlySet<string>) => string;
}

/** What a harness adds to the shared part of a skill package. */
export interface SkillPackageTarget {
  dialect: SkillPackageDialect;
  /** Manifest path inside the package. */
  manifestPath: string;
  manifest: (source: PluginManifest) => Record<string, unknown>;
  /** Content of `hooks/hooks.json`; absent → the package ships no hooks. */
  hooks?: Record<string, unknown>;
}

/** The recipes plugin's shipped skills as mention targets: `tea-rags-recipes:<skill>`. */
export function recipeSkillMentions(root: string): string[] {
  return selectSkills(readSkills(join(root, PLUGINS_DIR, RECIPES_NAME))).map(
    ({ skill }) => `${RECIPES_NAME}:${skill.name}`,
  );
}

/**
 * `<plugin>/<path>` → content: every shipped skill, every script, the manifest and the hooks.
 * `mentionable` = the skills a mention may point at, spelled as `SkillOptions.skillNames` takes them.
 */
export function renderSkillPackage(
  root: string,
  plugin: string,
  target: SkillPackageTarget,
  mentionable: ReadonlySet<string>,
): Map<string, string> {
  const pluginRoot = join(root, PLUGINS_DIR, plugin);
  const files = new Map<string, string>();
  for (const { skill } of selectSkills(readSkills(pluginRoot))) {
    for (const file of walk(skill.dir)) {
      const rel = relative(skill.dir, file);
      const source = readFileSync(file, "utf8");
      const out =
        rel === "SKILL.md"
          ? target.dialect.skill(source, { skillNames: mentionable, name: skill.name })
          : file.endsWith(".md")
            ? target.dialect.text(source, mentionable)
            : source;
      files.set(`${plugin}/skills/${skill.name}/${rel}`, out);
    }
  }
  for (const file of walk(join(pluginRoot, "scripts"))) {
    files.set(`${plugin}/${relative(pluginRoot, file)}`, readFileSync(file, "utf8"));
  }
  files.set(`${plugin}/${target.manifestPath}`, json(target.manifest(readManifest(pluginRoot))));
  if (target.hooks) files.set(`${plugin}/hooks/hooks.json`, json(target.hooks));
  return files;
}
