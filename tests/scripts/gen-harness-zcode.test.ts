import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";

import {
  renderZcodeHarness,
  toZcodeSkill,
  writeZcodeHarness,
  ZCODE_HARNESS_DIR,
  ZCODE_HOOK_EVENTS,
  ZCODE_MARKETPLACE_PATH,
} from "../../scripts/gen-harness-zcode.js";
import { HARNESS_PACKAGES, ICON_ASSETS_DIR, PLUGIN_SRC, PLUGINS_DIR } from "../../scripts/harness/package.js";
import { parseFrontmatter } from "../../scripts/harness/transform.js";

const ROOT = resolve(__dirname, "../..");

/** Manifest fields ZCode's plugin reference documents (zcode-guide diagnosing-plugins §2). */
const MANIFEST_FIELDS = new Set([
  "name",
  "version",
  "description",
  "commands",
  "skills",
  "hooks",
  "mcpServers",
  "userConfig",
  "author",
  "keywords",
  "license",
]);

const FIXTURE = `---
name: filter-building
description: Build a raw filter. Use tea-rags:explore first.
user-invocable: true
---

# Filter Building

ReadMcpResourceTool(server: "tea-rags", uri: "tea-rags://schema/filters")
Chain Skill(tea-rags:explore), then \`tea-rags:test-first\`.
Run \${CLAUDE_PLUGIN_ROOT}/scripts/x.sh in "$CLAUDE_PROJECT_DIR".
`;

const CODE_SEARCH_SOURCE = `---
name: bug-hunt
description: Find source of concrete failure.
---

TODO markers → default code search tool, never tea-rags.
Print \`default code search tool "<phrase>" <dir> (literal) → find_symbol\`.
Wrapped: the default
  code search tool (not a tea-rags tool).
Never read with the default code read tool or
  the default code read tool again.
`;
const KNOWN = new Set(["explore", "filter-building", "test-first"]);

describe("toZcodeSkill", () => {
  const out = toZcodeSkill(FIXTURE, { skillNames: KNOWN });

  it("names the Bash rg channel for the default code search tool, folding the literal", () => {
    const text = toZcodeSkill(CODE_SEARCH_SOURCE, { skillNames: KNOWN });

    expect(text).toContain("TODO markers → Bash rg, never tea-rags.");
    expect(text).toContain('Print `Bash rg "<phrase>" <dir> (literal) → find_symbol`.');
    expect(text).toContain("Wrapped: Bash rg (not a tea-rags tool).");
    expect(text).toContain("Never read with Read tool or\n  Read tool again.");
    expect(text).not.toMatch(/default\s+code\s+(?:search|read)\s+tool/i);
  });

  it("keeps only name and description and mentions skills qualified (plugin:skill)", () => {
    const { fields } = parseFrontmatter(out);

    expect(Object.keys(fields)).toEqual(["name", "description"]);
    expect(fields.description).toBe("Build a raw filter. Use tea-rags:explore first.");
    expect(out).toContain("Chain tea-rags:explore, then `tea-rags:test-first`.");
  });

  it("keeps the full description and drops codex-description", () => {
    const withCodex = toZcodeSkill(
      "---\nname: explore\ndescription: Full text.\ncodex-description:\n  Short.\n---\n\n# Explore\n\nBody.\n",
      { skillNames: KNOWN },
    );
    const { fields } = parseFrontmatter(withCodex);

    expect(Object.keys(fields)).toEqual(["name", "description"]);
    expect(fields.description).toBe("Full text.");
    expect(withCodex).not.toContain("Short.");
  });

  it("routes resource reads to the CLI (ZCode has no model-side resource tool)", () => {
    expect(out).toContain('`tea-rags resource <uri>` (Bash)(server: "tea-rags", uri: "tea-rags://schema/filters")');
  });

  it("keeps CLAUDE_PLUGIN_ROOT (ZCode expands it) and replaces CLAUDE_PROJECT_DIR with $PWD", () => {
    expect(out).toContain(`Run \${CLAUDE_PLUGIN_ROOT}/scripts/x.sh in "$PWD".`);
    expect(out).not.toContain("CLAUDE_PROJECT_DIR");
  });
});

describe("renderZcodeHarness", () => {
  let rendered: Map<string, string>;

  beforeAll(async () => {
    rendered = await renderZcodeHarness(ROOT);
  });

  it("renders byte-identically twice", async () => {
    expect(await renderZcodeHarness(ROOT)).toEqual(rendered);
  });

  it("emits parseable JSON everywhere", () => {
    const jsonFiles = [...rendered].filter(([path]) => path.endsWith(".json"));

    expect(jsonFiles.length).toBeGreaterThanOrEqual(3);
    for (const [path, content] of jsonFiles) {
      expect(() => JSON.parse(content), path).not.toThrow();
    }
  });

  it("writes manifests with documented fields only, names matching ZCode's pattern", () => {
    for (const path of [...rendered].filter(([p]) => p.endsWith(".zcode-plugin/plugin.json")).map(([p]) => p)) {
      const manifest = JSON.parse(rendered.get(path) ?? "");

      expect(
        Object.keys(manifest).filter((key) => !MANIFEST_FIELDS.has(key)),
        path,
      ).toEqual([]);
      expect(manifest.name, path).toMatch(/^[a-z0-9][a-z0-9._-]{0,127}$/);
      expect(manifest.version, path).toMatch(/^\d+\.\d+\.\d+/);
    }
    // ZCode reads the conventional `hooks/hooks.json` by itself; a manifest naming the same
    // file is reported as a duplicate (0.18.0: `plugin_hook_invalid`), so no `hooks` field.
    for (const plugin of ["tea-rags", "dinopowers"]) {
      expect(JSON.parse(rendered.get(`${plugin}/.zcode-plugin/plugin.json`) ?? ""), plugin).not.toHaveProperty("hooks");
      expect(rendered.has(`${plugin}/hooks/hooks.json`), plugin).toBe(true);
    }
    expect(JSON.parse(rendered.get("tea-rags/.zcode-plugin/plugin.json") ?? "")).toMatchObject({
      name: "tea-rags",
      skills: "./skills/",
      mcpServers: "./.mcp.json",
    });
  });

  it("ships the marketplace inside the package, sources resolving to the package folders", () => {
    const marketplace = JSON.parse(rendered.get("marketplace.json") ?? "");

    expect(marketplace.name).toBe("tea-rags");
    expect(marketplace.plugins.map((plugin: { name: string }) => plugin.name)).toEqual([
      "tea-rags",
      "dinopowers",
      "tea-rags-setup",
      "tea-rags-recipes",
    ]);
    const displayNames: Record<string, string> = {
      "tea-rags": "TeaRAGs",
      dinopowers: "Dinopowers",
      "tea-rags-setup": "TeaRAGs Setup",
      "tea-rags-recipes": "TeaRAGs Recipes",
    };
    for (const plugin of marketplace.plugins) {
      expect(rendered.has(`${plugin.source.replace(/^\.\//, "")}/.zcode-plugin/plugin.json`), plugin.source).toBe(true);
      expect(plugin.version).toMatch(/^\d+\.\d+\.\d+/);
      // The id stays lowercase; the brand spelling rides on displayName, which the UI shows.
      expect(plugin.displayName, plugin.name).toBe(displayNames[plugin.name]);
      // The app renderer only draws https:// icons, so the catalog points at the committed
      // assets/icons sources on GitHub (relative paths pass the parse but render nothing).
      expect(plugin.icon, plugin.name).toBe(
        `https://raw.githubusercontent.com/artk0de/TeaRAGs-MCP/main/assets/icons/${plugin.name}.png`,
      );
    }
  });

  it("registers only ZCode's seven events — no SubagentStart", () => {
    const { hooks } = JSON.parse(rendered.get("tea-rags/hooks/hooks.json") ?? "");

    expect(
      Object.keys(hooks).filter((event: string) => !(ZCODE_HOOK_EVENTS as readonly string[]).includes(event)),
    ).toEqual([]);
    expect(Object.keys(hooks)).toEqual(["SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse"]);
    expect(hooks.SubagentStart).toBeUndefined();
  });

  it("wires every hook command to a shipped script, timeouts in seconds", () => {
    const { hooks } = JSON.parse(rendered.get("tea-rags/hooks/hooks.json") ?? "") as {
      hooks: Record<string, { matcher?: string; hooks: { command: string; timeout: number; type: string }[] }[]>;
    };

    for (const entries of Object.values(hooks)) {
      for (const entry of entries) {
        for (const hook of entry.hooks) {
          expect(hook.type).toBe("command");
          expect(hook.timeout).toBeGreaterThan(0);
          const script = /\$\{CLAUDE_PLUGIN_ROOT\}\/scripts\/([\w.-]+)/.exec(hook.command)?.[1];
          expect(script, hook.command).toBeTruthy();
          expect(rendered.has(`tea-rags/scripts/${script}`), hook.command).toBe(true);
        }
      }
    }
    // The subagent block rides the Agent dispatch: ZCode has no SubagentStart event.
    const agentEntry = hooks.PreToolUse.find((entry) => entry.matcher === "^(Agent|Task)$");

    expect(agentEntry?.hooks[0].command).toContain("subagent-context.sh");
    // The drift deny rides PreToolUse on the Bash (and Grep, when configured) channel.
    expect(hooks.PreToolUse.find((entry) => entry.matcher === "Grep|Bash")).toBeTruthy();
  });

  it("ships the Claude plugin's hook scripts verbatim", () => {
    for (const script of [
      "turn-routing.sh",
      "search-drift.sh",
      "reread-ledger.mjs",
      "standard-zone.ere",
      "inject-rules.sh",
      "check-build-fresh.sh",
      "cleanup-worktree-clone.sh",
    ]) {
      expect(rendered.get(`tea-rags/scripts/${script}`), script).toBe(
        readFileSync(join(ROOT, PLUGIN_SRC, "scripts", script), "utf8"),
      );
    }
  });

  it("ships the core rules the SessionStart hook injects, in ZCode's dialect", () => {
    const core = rendered.get("tea-rags/rules/core.md") ?? "";

    expect(core.length).toBeGreaterThan(4000);
    expect(core).toContain("# tea-rags core");
    expect(core).not.toContain("SubagentStart");
    expect(core).toContain("the subagent dispatch hook");
    expect(core).toContain("Bash rg");
    expect(core).not.toMatch(/default code (search|read) tool/);
  });

  it("ships the subagent block and turn routing in ZCode's dialect", () => {
    const block = rendered.get("tea-rags/scripts/subagent-block.txt") ?? "";
    const routing = rendered.get("tea-rags/scripts/turn-routing.txt") ?? "";

    expect(block.length).toBeGreaterThan(200);
    expect(block).not.toContain("mcp__tea-rags__");
    expect(block).toContain("Read tool");
    expect(block).toContain("Bash rg");
    expect(routing).toContain("tea-rags routing (this turn):");
    expect(routing).toContain("Bash rg");
    expect(routing.length).toBeLessThanOrEqual(400);
  });

  it("declares a stdio MCP server for the plugin", () => {
    expect(JSON.parse(rendered.get("tea-rags/.mcp.json") ?? "")).toEqual({
      mcpServers: { "tea-rags": { type: "stdio", command: "tea-rags", args: ["server"] } },
    });
  });

  it("renames dinopowers wrappers dino-<s> and wires routing on SessionStart and Agent dispatch", () => {
    const { hooks } = JSON.parse(rendered.get("dinopowers/hooks/hooks.json") ?? "");
    const wrapperSkills = [...rendered.keys()].filter((path) => /^dinopowers\/skills\/[^/]+\/SKILL.md$/.test(path));

    expect(wrapperSkills.length).toBeGreaterThan(5);
    expect(wrapperSkills.every((path) => path.includes("/dino-"))).toBe(true);
    expect(Object.keys(hooks)).toEqual(["SessionStart", "PreToolUse"]);
    expect(hooks.PreToolUse[0].matcher).toBe("^(Agent|Task)$");
    expect(rendered.get("dinopowers/scripts/main-session-routing.txt")).toContain("dino-brainstorming");
    expect(rendered.has("dinopowers/scripts/wrapper-routing.txt")).toBe(true);
  });

  it("ships every referenced skill folder completely", () => {
    const shipped = new Set(
      [...rendered.keys()].filter((path) => /^tea-rags\/skills\/[^/]+\//.test(path)).map((path) => path.split("/")[2]),
    );

    expect(shipped.size).toBeGreaterThan(5);
    for (const name of shipped) {
      expect(rendered.get(`tea-rags/skills/${name}/SKILL.md`), name).toBeTruthy();
    }
  });

  // ZCode's frontmatter reader takes flat `key: value` lines and `>` / `|`
  // block scalars only [S:zcode-guide diagnosing-skills §2]; a long quoted
  // description that Prettier reflows onto indented continuation lines reads
  // as a MISSING description there and the whole skill is dropped from the
  // session (observed 2026-11-09: no tea-rags:* / dinopowers:* skill loaded).
  it("ships every SKILL.md loadable by ZCode's flat frontmatter reader", () => {
    const skills = [...rendered].filter(([path]) => /\/skills\/[^/]+\/SKILL\.md$/.test(path));

    expect(skills.length).toBeGreaterThan(20);
    for (const [path, content] of skills) {
      const block = /^---\n([\s\S]*?)\n---/.exec(content)?.[1];
      expect(block, `${path}: frontmatter block`).toBeDefined();
      const fields = parseYaml(block ?? "") as Record<string, unknown>;

      expect(typeof fields.description, `${path}: description`).toBe("string");
      expect((fields.description as string).length, `${path}: description not empty`).toBeGreaterThan(0);
      expect((fields.description as string).length, `${path}: within ZCode's 1024-char limit`).toBeLessThanOrEqual(
        1024,
      );

      // The zcode reader: a key line carries its value — flat text or a `>`/`|`
      // block indicator; `key:` with the value reflowed onto indented lines
      // (Prettier's wrap of a long quoted scalar) reads as missing → dropped.
      for (const line of (block ?? "").split("\n")) {
        if (!/^[A-Za-z][\w-]*:/.test(line)) continue;
        const value = line.replace(/^[A-Za-z][\w-]*:\s*/, "");
        expect(value, `${path}: "${line}" — value must sit on the key line (flat or > / | indicator)`).not.toBe("");
      }

      // Strict YAML and the generator's lenient reader must agree on the text.
      expect(parseFrontmatter(content).fields.description).toBe(fields.description as string);
    }
  });
});

/**
 * ZCode has no SubagentStart event, and a PreToolUse `additionalContext` reaches the
 * parent conversation, not the subagent (zcode.cjs 0.18.0, live 2026-11-25). The hooks of
 * one event each see the original tool input and the last `updatedInput` wins, so every
 * Agent-dispatch hook pools its block in a per-dispatch tray and the one that runs last
 * writes the prompt with all of them. The scripts run here the way ZCode runs them:
 * `bash <script>`, the hook payload on stdin, `CLAUDE_PLUGIN_ROOT` set.
 */
describe.skipIf(spawnSync("jq", ["--version"]).status !== 0)("ZCode Agent dispatch hooks", () => {
  const ALIAS_LINE =
    'tea-rags project alias for this repository: `demo` — pass project="demo" together with path=<your working directory> on every tea-rags call.';
  const dispatch = {
    cwd: "/repo/wt",
    hook_event_name: "PreToolUse",
    tool_name: "Agent",
    tool_use_id: "call_1",
    tool_input: { description: "probe", prompt: "Find every caller of settle.", subagent_type: "general-purpose" },
  };
  const TEA_RAGS_HOOK = "subagent-context.sh";
  const WRAPPER_HOOK = "wrapper-routing-agent.sh";
  let rendered: Map<string, string>;
  let dir: string;
  let trays = 0;

  beforeAll(async () => {
    rendered = await renderZcodeHarness(ROOT);
    dir = mkdtempSync(join(tmpdir(), "zcode-dispatch-"));
    for (const [path, content] of rendered) {
      if (!/^(tea-rags|dinopowers)\/scripts\/[^/]+\.(sh|txt)$/.test(path)) continue;
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), content);
    }
    // Stubs answer only the resolver call the tea-rags hook makes (tests/hooks/subagent-context.test.sh).
    for (const [name, body] of [
      ["resolver", '[ "$*" = "project exist --path /repo/wt --repository --print-name" ] || exit 1\necho "demo"\n'],
      ["no-alias", "exit 1\n"],
    ]) {
      mkdirSync(join(dir, name));
      writeFileSync(join(dir, name, "tea-rags"), `#!/bin/bash\n${body}`, { mode: 0o755 });
    }
  });

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  /** Hook environment with its own tray root, so pooled fragments never leak between tests. */
  const hookEnv = (resolver = "resolver") => {
    const tmp = join(dir, `tmp-${++trays}`);
    mkdirSync(tmp, { recursive: true });
    return { PATH: `${join(dir, resolver)}:${process.env.PATH ?? ""}`, TMPDIR: tmp };
  };

  const runHook = (plugin: string, script: string, input: unknown, env: Record<string, string>) => {
    try {
      return {
        status: 0,
        stdout: execFileSync("bash", [join(dir, plugin, "scripts", script)], {
          input: JSON.stringify(input),
          env: { ...process.env, CLAUDE_PLUGIN_ROOT: join(dir, plugin), ...env },
          encoding: "utf8",
          stdio: ["pipe", "pipe", "ignore"],
          timeout: 20_000,
        }),
      };
    } catch (error) {
      const failed = error as { status?: number; stdout?: string };
      return { status: failed.status ?? 1, stdout: failed.stdout ?? "" };
    }
  };
  const outputOf = (stdout: string) =>
    (JSON.parse(stdout) as { hookSpecificOutput?: Record<string, unknown> }).hookSpecificOutput;
  const promptOf = (stdout: string) => outputOf(stdout)?.updatedInput as { prompt?: string } | undefined;
  const block = (path: string) => rendered.get(path)?.trimEnd() ?? "";

  it("subagent-context.sh puts the alias line and the search block in front of the prompt through updatedInput", () => {
    const output = outputOf(runHook("tea-rags", TEA_RAGS_HOOK, dispatch, hookEnv()).stdout);

    expect(output?.hookEventName).toBe("PreToolUse");
    expect(output).not.toHaveProperty("additionalContext");
    expect(output?.updatedInput).toMatchObject({ description: "probe", subagent_type: "general-purpose" });
    expect((output?.updatedInput as { prompt?: string } | undefined)?.prompt).toBe(
      `${ALIAS_LINE}\n${block("tea-rags/scripts/subagent-block.txt")}\n\n${dispatch.tool_input.prompt}`,
    );
  });

  it("a dispatch that carries no prompt is left alone", () => {
    expect(
      runHook("tea-rags", TEA_RAGS_HOOK, { ...dispatch, tool_input: { description: "no prompt" } }, hookEnv()),
    ).toEqual({ status: 0, stdout: "" });
  });

  // Either plugin may be installed first; the hook order follows the install order.
  it.each([
    ["tea-rags", "dinopowers"],
    ["dinopowers", "tea-rags"],
  ])("both blocks reach the subagent whichever hook runs last (%s first)", (first, second) => {
    const env = hookEnv();
    const script = (plugin: string) => (plugin === "tea-rags" ? TEA_RAGS_HOOK : WRAPPER_HOOK);
    runHook(first, script(first), dispatch, env);

    const prompt = promptOf(runHook(second, script(second), dispatch, env).stdout)?.prompt;
    expect(prompt).toBe(
      `${ALIAS_LINE}\n${block("tea-rags/scripts/subagent-block.txt")}\n${block("dinopowers/scripts/wrapper-routing.txt")}\n\n${dispatch.tool_input.prompt}`,
    );
  });

  it("the dinopowers hook alone adds only its wrapper table", () => {
    const prompt = promptOf(runHook("dinopowers", WRAPPER_HOOK, dispatch, hookEnv()).stdout)?.prompt;

    expect(prompt).toBe(`${block("dinopowers/scripts/wrapper-routing.txt")}\n\n${dispatch.tool_input.prompt}`);
  });

  it("without a tool_use_id nothing is pooled", () => {
    const { tool_input, cwd, hook_event_name, tool_name } = dispatch;
    const env = hookEnv();
    runHook("tea-rags", TEA_RAGS_HOOK, dispatch, env);

    const prompt = promptOf(
      runHook("dinopowers", WRAPPER_HOOK, { cwd, hook_event_name, tool_name, tool_input }, env).stdout,
    )?.prompt;
    expect(prompt).toBe(`${block("dinopowers/scripts/wrapper-routing.txt")}\n\n${dispatch.tool_input.prompt}`);
  });

  it("a failing alias resolver still delivers the block and never fails the hook", () => {
    const run = runHook("tea-rags", TEA_RAGS_HOOK, dispatch, hookEnv("no-alias"));

    expect(run.status).toBe(0);
    expect(promptOf(run.stdout)?.prompt).toBe(
      `${block("tea-rags/scripts/subagent-block.txt")}\n\n${dispatch.tool_input.prompt}`,
    );
  });

  it("main-session-routing.sh emits the dialect-rendered table: dino- names, every one a shipped skill", () => {
    const run = runHook("dinopowers", "main-session-routing.sh", { hook_event_name: "SessionStart" }, hookEnv());
    const output = outputOf(run.stdout) as { hookEventName?: string; additionalContext?: string } | undefined;

    expect(run.status).toBe(0);
    expect(output?.hookEventName).toBe("SessionStart");
    expect(output?.additionalContext).toBe(block("dinopowers/scripts/main-session-routing.txt"));
    expect(output?.additionalContext).toContain("| dino-brainstorming |");
    expect(output?.additionalContext).not.toContain("Skill(dinopowers:");
    const named = [...(output?.additionalContext ?? "").matchAll(/\| (dino-[a-z-]+) \|/g)].map((match) => match[1]);
    expect(named.length).toBeGreaterThanOrEqual(10);
    for (const name of named) {
      expect(rendered.has(`dinopowers/skills/${name}/SKILL.md`), name).toBe(true);
    }
  });
});

describe("writeZcodeHarness icon assets", () => {
  it("ships <plugin>/icon.png from assets/icons beside the https catalog icons", async () => {
    const root = mkdtempSync(join(tmpdir(), "harness-zcode-icons-"));
    cpSync(join(ROOT, PLUGINS_DIR), join(root, PLUGINS_DIR), { recursive: true });
    cpSync(join(ROOT, ICON_ASSETS_DIR), join(root, ICON_ASSETS_DIR), { recursive: true });
    try {
      await writeZcodeHarness(root);
      const marketplace = JSON.parse(readFileSync(join(root, ZCODE_HARNESS_DIR, ZCODE_MARKETPLACE_PATH), "utf8"));
      for (const plugin of marketplace.plugins) {
        expect(plugin.icon.startsWith("https://"), plugin.name).toBe(true);
      }
      // The catalog points at GitHub, but the package still ships the bytes itself.
      for (const name of HARNESS_PACKAGES) {
        const icon = join(root, ZCODE_HARNESS_DIR, name, "icon.png");
        expect(existsSync(icon), name).toBe(true);
        expect(readFileSync(icon), name).toEqual(readFileSync(join(root, ICON_ASSETS_DIR, `${name}.png`)));
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("copies nothing without assets/icons, so render-only fixtures stay stable", async () => {
    const root = mkdtempSync(join(tmpdir(), "harness-zcode-noicons-"));
    cpSync(join(ROOT, PLUGINS_DIR), join(root, PLUGINS_DIR), { recursive: true });
    try {
      await writeZcodeHarness(root);
      for (const name of HARNESS_PACKAGES) {
        expect(existsSync(join(root, ZCODE_HARNESS_DIR, name, "icon.png")), name).toBe(false);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
