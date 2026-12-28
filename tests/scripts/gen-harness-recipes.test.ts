import { appendFileSync, cpSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { renderCodexHarness, renderCodexMarketplace } from "../../scripts/gen-harness-codex.js";
import { renderCursorHarness, renderCursorMarketplace } from "../../scripts/gen-harness-cursor.js";
import { renderQwenHarness } from "../../scripts/gen-harness-qwen.js";
import { renderZcodeHarness } from "../../scripts/gen-harness-zcode.js";
import { PLUGINS_DIR } from "../../scripts/harness/package.js";
import { parseFrontmatter } from "../../scripts/harness/transform.js";

const ROOT = resolve(__dirname, "../..");
const SOURCE = join(ROOT, "plugins/tea-rags-recipes");
const { version, description } = JSON.parse(readFileSync(join(SOURCE, ".claude-plugin/plugin.json"), "utf8")) as {
  version: string;
  description: string;
};
const SKILLS = readdirSync(join(SOURCE, "skills"));
const MENTIONS =
  "\nMENTION-PROBE `tea-rags-recipes:write-recipe`; Skill(tea-rags-recipes:write-recipe); /tea-rags-recipes:write-recipe; `tea-rags:explore`; tea-rags-recipes:unknown.\n";

/** Skill per shipped package that carries the probe line; dinopowers skills ship as `dino-<s>`. */
const PROBED = [
  ["tea-rags", "collections", "collections"],
  ["dinopowers", "brainstorming", "dino-brainstorming"],
  ["tea-rags-setup", "install", "install"],
  ["tea-rags-recipes", "write-recipe", "write-recipe"],
] as const;

let probedRoot: string;

beforeAll(() => {
  probedRoot = mkdtempSync(join(tmpdir(), "harness-recipes-"));
  cpSync(join(ROOT, PLUGINS_DIR), join(probedRoot, PLUGINS_DIR), { recursive: true });
  for (const [plugin, skill] of PROBED) {
    appendFileSync(join(probedRoot, PLUGINS_DIR, plugin, "skills", skill, "SKILL.md"), MENTIONS);
  }
});

afterAll(() => {
  rmSync(probedRoot, { recursive: true, force: true });
});

interface HookCommand {
  matcher?: string;
  command: string;
}

/** Every hook of a rendered hooks.json as `event → {matcher, command}[]`, Cursor's flat form included. */
function hookCommands(content: string): Record<string, HookCommand[]> {
  const { hooks } = JSON.parse(content) as {
    hooks: Record<string, { matcher?: string; command?: string; hooks?: { command: string }[] }[]>;
  };
  return Object.fromEntries(
    Object.entries(hooks).map(([event, entries]) => [
      event,
      entries.flatMap((entry) =>
        (entry.hooks ?? [{ command: entry.command ?? "" }]).map(({ command }) => ({ matcher: entry.matcher, command })),
      ),
    ]),
  );
}

const CLAUDE_EDITS = ["Edit", "Write", "MultiEdit", "NotebookEdit"];

describe.each([
  {
    harness: "codex",
    render: renderCodexHarness,
    manifest: ".codex-plugin/plugin.json",
    rootVar: "PLUGIN_ROOT",
    events: { edit: "PreToolUse", lookup: "PostToolUse", contextLoss: "SessionStart", stop: ["Stop", "SubagentStop"] },
    edits: ["apply_patch", "Edit", "Write", "Bash", "shell", "exec_command"],
    mention: "$write-recipe",
    core: "$explore",
  },
  {
    harness: "cursor",
    render: renderCursorHarness,
    manifest: ".cursor-plugin/plugin.json",
    rootVar: "CURSOR_PLUGIN_ROOT",
    events: { edit: "preToolUse", lookup: "afterMCPExecution", contextLoss: "preCompact", stop: ["stop"] },
    edits: ["Write"],
    mention: "/write-recipe",
    core: "/explore",
  },
  {
    harness: "zcode",
    render: renderZcodeHarness,
    manifest: ".zcode-plugin/plugin.json",
    rootVar: "CLAUDE_PLUGIN_ROOT",
    // ZCode has no hook for the end of a subagent.
    events: { edit: "PreToolUse", lookup: "PostToolUse", contextLoss: "SessionStart", stop: ["Stop"] },
    edits: CLAUDE_EDITS,
    mention: "tea-rags-recipes:write-recipe",
    core: "tea-rags:explore",
  },
  {
    harness: "qwen",
    render: renderQwenHarness,
    manifest: "qwen-extension.json",
    rootVar: "CLAUDE_PLUGIN_ROOT",
    events: { edit: "PreToolUse", lookup: "PostToolUse", contextLoss: "SessionStart", stop: ["Stop", "SubagentStop"] },
    edits: ["edit", "write_file", "notebook_edit"],
    mention: "tea-rags-recipes:write-recipe",
    core: "tea-rags:explore",
  },
])("tea-rags-recipes package for $harness", ({ harness, render, manifest, rootVar, events, edits, mention, core }) => {
  let rendered: Map<string, string>;

  beforeAll(async () => {
    rendered = await render(probedRoot);
  });

  it("ships a manifest carrying the source version and description", () => {
    expect(JSON.parse(rendered.get(`tea-rags-recipes/${manifest}`) ?? "{}")).toMatchObject({
      name: "tea-rags-recipes",
      version,
      description,
    });
  });

  it("ships every source skill under its own name, and the hook scripts verbatim", () => {
    for (const skill of SKILLS) {
      const content = rendered.get(`tea-rags-recipes/skills/${skill}/SKILL.md`) ?? "";
      expect(parseFrontmatter(content).fields.name, skill).toBe(skill);
      expect(content, skill).not.toContain("codex-description");
    }
    for (const script of ["recipe-gate.mjs", "recipe-check.mjs", "recipe-hook.mjs"]) {
      expect(rendered.get(`tea-rags-recipes/scripts/${script}`), script).toBe(
        readFileSync(join(SOURCE, "scripts", script), "utf8"),
      );
    }
  });

  it("wires the gate on edits, on the two tool results it reads and on a lost context, the check on the end of a turn, nothing else", () => {
    const hooks = hookCommands(rendered.get("tea-rags-recipes/hooks/hooks.json") ?? '{"hooks":{}}');

    expect(Object.keys(hooks).sort()).toEqual([events.edit, events.lookup, events.contextLoss, ...events.stop].sort());
    for (const [event, entries] of Object.entries(hooks)) {
      const script = events.stop.includes(event) ? "recipe-check" : "recipe-gate";
      expect(entries).toHaveLength(1);
      expect(entries[0].command).toBe(`node "\${${rootVar}}/scripts/${script}.mjs" --harness ${harness}`);
    }
    const editMatcher = new RegExp(hooks[events.edit][0].matcher ?? "(?!)");
    for (const tool of edits) expect(editMatcher.test(tool), tool).toBe(true);
    // Codex alone: a model without the apply_patch tool sends its patch through the shell.
    const readOnly = ["Read", "read_file", "Bash", "shell"].filter((tool) => !edits.includes(tool));
    for (const tool of readOnly) expect(editMatcher.test(tool), tool).toBe(false);
    if (harness === "cursor") return;
    const lookupMatcher = new RegExp(hooks[events.lookup][0].matcher ?? "(?!)");
    for (const tool of [
      "mcp__tea-rags__find_recipe",
      "mcp__tea_rags__find_recipe",
      "mcp__TeaRAGs__find_recipe",
      "mcp__plugin_tea-rags_tea-rags__find_recipe",
      "mcp__tea-rags__review_changes",
    ]) {
      expect(lookupMatcher.test(tool), tool).toBe(true);
    }
    expect(lookupMatcher.test("mcp__tea-rags__find_symbol")).toBe(false);
    expect(lookupMatcher.test("mcp__other__find_recipe")).toBe(false);
  });

  it.each(PROBED)(
    "names a recipes skill the way the harness lists it, in the %s package",
    (plugin, _skill, shipped) => {
      const probe = (rendered.get(`${plugin}/skills/${shipped}/SKILL.md`) ?? "").split("MENTION-PROBE")[1] ?? "";
      const flat = probe.replace(/\s+/g, " ").trim();
      // The ZCode wrapper package names tea-rags skills bare; the plugin prefix of a recipes skill stays.
      const explore = harness === "zcode" && plugin === "dinopowers" ? "explore" : core;

      expect(flat).toBe(`\`${mention}\`; ${mention}; ${mention}; \`${explore}\`; tea-rags-recipes:unknown.`);
    },
  );

  it("names the callers of an internal tea-rags skill the way the harness lists them", () => {
    const { fields } = parseFrontmatter(rendered.get("tea-rags/skills/analytics-rerank/SKILL.md") ?? "");

    expect(fields.description).toMatch(/^Internal step invoked by /);
    expect(fields.description).toContain(core.replace("explore", "risk-assessment"));
  });

  it("names the package in the README", () => {
    expect(rendered.get("README.md")).toContain("`tea-rags-recipes/`");
  });
});

describe("tea-rags-recipes for Claude Code", () => {
  it("wires the gate on a session start, the event of a compacted or cleared context", () => {
    const manifest = readFileSync(join(SOURCE, ".claude-plugin/plugin.json"), "utf8");

    expect(hookCommands(manifest).SessionStart?.map(({ command }) => command)).toEqual([
      `node "\${CLAUDE_PLUGIN_ROOT}/scripts/recipe-gate.mjs" --harness claude`,
    ]);
  });
});

describe("tea-rags-recipes marketplace entries", () => {
  it("is listed by Codex, Cursor and ZCode under its package folder", async () => {
    const codex = JSON.parse(await renderCodexMarketplace(ROOT)) as {
      plugins: { name: string; source: { path: string } }[];
    };
    const cursor = JSON.parse(await renderCursorMarketplace(ROOT)) as { plugins: { name: string; source: string }[] };
    const zcode = JSON.parse((await renderZcodeHarness(ROOT)).get("marketplace.json") ?? "") as {
      plugins: { name: string; displayName: string }[];
    };

    expect(codex.plugins.find(({ name }) => name === "tea-rags-recipes")?.source.path).toBe(
      "./harness/codex/tea-rags-recipes",
    );
    expect(cursor.plugins).toContainEqual({ name: "tea-rags-recipes", source: "./harness/cursor/tea-rags-recipes" });
    expect(zcode.plugins.find(({ name }) => name === "tea-rags-recipes")?.displayName).toBe("TeaRAGs Recipes");
  });

  it("is listed by the hand-kept Claude Code marketplace", () => {
    const claude = JSON.parse(readFileSync(join(ROOT, ".claude-plugin/marketplace.json"), "utf8")) as {
      plugins: { name: string; source: string }[];
    };

    expect(claude.plugins.find(({ name }) => name === "tea-rags-recipes")?.source).toBe(
      "./.claude-plugin/tea-rags-recipes",
    );
  });
});
