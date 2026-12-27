import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";

import { QWEN_HOOK_EVENTS, renderQwenHarness, toQwenSkill } from "../../scripts/gen-harness-qwen.js";
import { PLUGIN_SRC } from "../../scripts/harness/package.js";
import { parseFrontmatter } from "../../scripts/harness/transform.js";

const ROOT = resolve(__dirname, "../..");

/** Manifest fields the Qwen Code extension reference documents (extension-creator skill). */
const MANIFEST_FIELDS = new Set([
  "name",
  "version",
  "displayName",
  "description",
  "contextFileName",
  "mcpServers",
  "settings",
  "hooks",
  "channels",
  "lspServers",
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

describe("toQwenSkill", () => {
  const out = toQwenSkill(FIXTURE, { skillNames: KNOWN });

  it("names the grep_search/read_file tools for the code roles, no folded shell literals", () => {
    const text = toQwenSkill(CODE_SEARCH_SOURCE, { skillNames: KNOWN });

    expect(text).toContain("TODO markers → grep_search tool, never tea-rags.");
    expect(text).toContain('Print `grep_search tool "<phrase>" <dir> (literal) → find_symbol`.');
    expect(text).toContain("Wrapped: grep_search tool (not a tea-rags tool).");
    expect(text).toContain("Never read with read_file tool or\n  read_file tool again.");
    expect(text).not.toMatch(/default\s+code\s+(?:search|read)\s+tool/i);
  });

  it("keeps only name and description and mentions skills by qualified tea-rags: name", () => {
    const { fields } = parseFrontmatter(out);

    expect(Object.keys(fields)).toEqual(["name", "description"]);
    expect(fields.description).toBe("Build a raw filter. Use tea-rags:explore first.");
    expect(out).toContain("Chain tea-rags:explore, then `tea-rags:test-first`.");
    // The `Skill(…)` call wrapper folds away; a bare name would fail on qwen-code
    // 0.30.0 (`Skill "explore" not found`), so mentions stay qualified.
    expect(out).not.toContain("Skill(tea-rags:");
  });

  it("routes resource reads to read_mcp_resource (Qwen ships the tool)", () => {
    expect(out).toContain('read_mcp_resource(server: "tea-rags", uri: "tea-rags://schema/filters")');
  });

  it("keeps CLAUDE_PLUGIN_ROOT (Qwen substitutes it) and replaces CLAUDE_PROJECT_DIR with $PWD", () => {
    expect(out).toContain(`Run \${CLAUDE_PLUGIN_ROOT}/scripts/x.sh in "$PWD".`);
    expect(out).not.toContain("CLAUDE_PROJECT_DIR");
  });
});

describe("renderQwenHarness", () => {
  let rendered: Map<string, string>;

  beforeAll(async () => {
    rendered = await renderQwenHarness(ROOT);
  });

  it("renders byte-identically twice", async () => {
    expect(await renderQwenHarness(ROOT)).toEqual(rendered);
  });

  it("emits parseable JSON everywhere", () => {
    const jsonFiles = [...rendered].filter(([path]) => path.endsWith(".json"));

    expect(jsonFiles.length).toBeGreaterThanOrEqual(3);
    for (const [path, content] of jsonFiles) {
      expect(() => JSON.parse(content), path).not.toThrow();
    }
  });

  it("writes one qwen-extension.json per package, documented fields only, valid names", () => {
    const manifests = [...rendered].filter(([path]) => path.endsWith("qwen-extension.json"));

    expect(manifests.map(([path]) => path).sort()).toEqual([
      "dinopowers/qwen-extension.json",
      "tea-rags-recipes/qwen-extension.json",
      "tea-rags-setup/qwen-extension.json",
      "tea-rags/qwen-extension.json",
    ]);
    for (const [path, content] of manifests) {
      const manifest = JSON.parse(content) as Record<string, unknown>;

      expect(
        Object.keys(manifest).filter((key) => !MANIFEST_FIELDS.has(key)),
        path,
      ).toEqual([]);
      expect(String(manifest.name), path).toMatch(/^[A-Za-z0-9][A-Za-z0-9._-]*$/);
      expect(String(manifest.version), path).toMatch(/^\d+\.\d+\.\d+/);
      expect(typeof manifest.displayName, path).toBe("string");
    }
    // Hooks load from the conventional hooks/hooks.json; the manifest carries no hooks field.
    expect(JSON.parse(rendered.get("tea-rags/qwen-extension.json") ?? "")).not.toHaveProperty("hooks");
  });

  it("declares the stdio MCP server through the tea-rags manifest", () => {
    expect(JSON.parse(rendered.get("tea-rags/qwen-extension.json") ?? "")).toMatchObject({
      name: "tea-rags",
      mcpServers: { "tea-rags": { command: "tea-rags", args: ["server"] } },
    });
    expect(JSON.parse(rendered.get("dinopowers/qwen-extension.json") ?? "")).not.toHaveProperty("mcpServers");
  });

  // Without it Qwen Code lists the tools by name only, behind tool_search + tool_call, and the model takes grep_search.
  it("has Qwen Code declare the server's tools for direct calls", () => {
    const { mcpServers } = JSON.parse(rendered.get("tea-rags/qwen-extension.json") ?? "");

    expect(mcpServers["tea-rags"].alwaysLoadTools).toBe(true);
  });

  it("declares only the code-search tools up front and leaves every other tool on demand (34g46)", () => {
    const { mcpServers } = JSON.parse(rendered.get("tea-rags/qwen-extension.json") ?? "");
    const direct = mcpServers["tea-rags"];
    const onDemand = mcpServers["tea-rags-more"];

    expect(direct.includeTools).toEqual(expect.arrayContaining(["find_symbol", "semantic_search", "review_changes"]));
    // One server in two halves: what the first withholds the second offers, with nothing in both.
    expect(onDemand.excludeTools).toEqual(direct.includeTools);
    expect([onDemand.command, onDemand.args]).toEqual([direct.command, direct.args]);
    expect(onDemand.alwaysLoadTools).toBeUndefined();
    const core = readFileSync(join(process.cwd(), "plugins/tea-rags/rules/core.md"), "utf8");
    for (const tool of direct.includeTools) expect(core).toContain(tool);
  });

  it("runs the read ledger before grep_search, where it caps an unbounded sweep (34g46)", () => {
    const { hooks } = JSON.parse(rendered.get("tea-rags/hooks/hooks.json") ?? "");
    const ledger = hooks.PreToolUse.filter((entry: { hooks: { command: string }[] }) =>
      entry.hooks.some((hook) => hook.command.includes("reread-ledger.mjs")),
    );

    expect(ledger.some((entry: { matcher: string }) => new RegExp(entry.matcher).test("grep_search"))).toBe(true);
  });

  it("registers only Qwen Code's events — and NOT SubagentStart (the foreground agent flow drops its additionalContext)", () => {
    const { hooks } = JSON.parse(rendered.get("tea-rags/hooks/hooks.json") ?? "");

    expect(
      Object.keys(hooks).filter((event: string) => !(QWEN_HOOK_EVENTS as readonly string[]).includes(event)),
    ).toEqual([]);
    expect(Object.keys(hooks)).toEqual(["SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse"]);
    expect(hooks.SubagentStart).toBeUndefined();
  });

  it("wires every hook command to a shipped script, timeouts in seconds, qwen tool matchers", () => {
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
    // The subagent block rides the agent dispatch: PreToolUse(agent|task) + updatedInput pooling.
    const dispatchEntry = hooks.PreToolUse.find((entry) => entry.matcher === "^(agent|task)$");

    expect(dispatchEntry?.hooks[0].command).toContain("subagent-context.sh");
    // The drift deny rides PreToolUse on the Qwen Code text-search and shell channels.
    expect(hooks.PreToolUse.find((entry) => entry.matcher === "^(grep_search|exec|run_shell_command)$")).toBeTruthy();
    // The ledger runs with the qwen harness flag.
    expect(
      hooks.UserPromptSubmit.flatMap((entry) => entry.hooks).some(
        (hook) => hook.command.includes("reread-ledger.mjs") && hook.command.includes("--harness qwen"),
      ),
    ).toBe(true);
    const dinopowers = JSON.parse(rendered.get("dinopowers/hooks/hooks.json") ?? "") as {
      hooks: Record<string, { matcher?: string; hooks: { command: string }[] }[]>;
    };

    expect(Object.keys(dinopowers.hooks)).toEqual(["SessionStart", "PreToolUse"]);
    expect(dinopowers.hooks.PreToolUse[0].matcher).toBe("^(agent|task)$");
    expect(dinopowers.hooks.PreToolUse[0].hooks[0].command).toContain("wrapper-routing-agent.sh");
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

  it("ships the core rules the SessionStart hook injects, in Qwen's dialect", () => {
    const core = rendered.get("tea-rags/rules/core.md") ?? "";

    expect(core.length).toBeGreaterThan(4000);
    expect(core).toContain("# tea-rags core");
    // Qwen Code HAS SubagentStart — the source's own channel stays named.
    expect(core).toContain("SubagentStart");
    expect(core).toContain("grep_search tool");
    expect(core).toContain("read_file tool");
    expect(core).not.toMatch(/default code (search|read) tool/);
  });

  it("ships the subagent block and turn routing in Qwen's dialect", () => {
    const block = rendered.get("tea-rags/scripts/subagent-block.txt") ?? "";
    const routing = rendered.get("tea-rags/scripts/turn-routing.txt") ?? "";

    expect(block.length).toBeGreaterThan(200);
    expect(block).not.toContain("mcp__tea-rags__");
    expect(block).toContain("read_file tool");
    expect(routing).toContain("tea-rags routing (this turn):");
    expect(routing).toContain("grep_search tool");
    expect(routing.length).toBeLessThanOrEqual(400);
  });

  it("renames dinopowers wrappers dino-<s> and routes at SessionStart + SubagentStart", () => {
    const wrapperSkills = [...rendered.keys()].filter((path) => /^dinopowers\/skills\/[^/]+\/SKILL.md$/.test(path));

    expect(wrapperSkills.length).toBeGreaterThan(5);
    expect(wrapperSkills.every((path) => path.includes("/dino-"))).toBe(true);
    const main = rendered.get("dinopowers/scripts/main-session-routing.txt") ?? "";

    expect(main).toContain("dino-brainstorming");
    expect(main).not.toContain("Skill(dinopowers:");
    expect(rendered.has("dinopowers/scripts/wrapper-routing.txt")).toBe(true);
    expect(rendered.get("dinopowers/scripts/wrapper-routing-agent.sh")).toContain("updatedInput");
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

  // Qwen Code reads the SKILL.md frontmatter strictly; a description Prettier
  // reflowed onto indented continuation lines reads as missing and drops the
  // skill from the session — the `>-` block scalar every reader folds back is
  // what the generator emits (the ZCode lesson, bd tea-rags-mcp-21k3y).
  it("ships every SKILL.md with a strict-YAML name + block-scalar description", () => {
    const skills = [...rendered].filter(([path]) => /\/skills\/[^/]+\/SKILL\.md$/.test(path));

    expect(skills.length).toBeGreaterThan(20);
    for (const [path, content] of skills) {
      const block = /^---\n([\s\S]*?)\n---/.exec(content)?.[1];

      expect(block, `${path}: frontmatter block`).toBeDefined();
      const fields = parseYaml(block ?? "") as Record<string, unknown>;

      expect(typeof fields.name, `${path}: name`).toBe("string");
      expect(typeof fields.description, `${path}: description`).toBe("string");
      expect((fields.description as string).length, `${path}: description not empty`).toBeGreaterThan(0);
      // The generator's lenient reader and strict YAML agree on the text.
      expect(parseFrontmatter(content).fields.description).toBe(fields.description as string);
      for (const line of (block ?? "").split("\n")) {
        if (!/^[A-Za-z][\w-]*:/.test(line)) continue;
        const value = line.replace(/^[A-Za-z][\w-]*:\s*/, "");
        expect(value, `${path}: "${line}" — value must sit on the key line`).not.toBe("");
      }
    }
  });
});

/**
 * The agent-dispatch channel: Qwen Code 0.30.0 fires SubagentStart but the
 * foreground `agent`-tool flow never consumes its additionalContext, so both
 * plugins rewrite the dispatch prompt through PreToolUse `updatedInput` — and
 * only the LAST valid updatedInput survives the merge, hence the per-dispatch
 * $TMPDIR tray (mkdir lock + re-read after a beat). The scripts run here the
 * way Qwen Code runs them: `bash <script>`, the hook payload on stdin,
 * `CLAUDE_PLUGIN_ROOT` set, `TMPDIR` per test (the sandboxed session's TMPDIR).
 */
describe.skipIf(spawnSync("jq", ["--version"]).status !== 0)("Qwen Code agent-dispatch hooks", () => {
  const ALIAS_LINE =
    'tea-rags project alias for this repository: `demo` — pass project="demo" together with path=<your working directory> on every tea-rags call.';
  const dispatch = {
    session_id: "s1",
    cwd: "/repo/wt",
    hook_event_name: "PreToolUse",
    tool_name: "agent",
    tool_use_id: "toolu_1",
    tool_input: {
      subagent_type: "general-purpose",
      description: "probe",
      prompt: "Find every caller of settle.",
      run_in_background: false,
    },
  };
  let rendered: Map<string, string>;
  let dir: string;
  let trays = 0;

  beforeAll(async () => {
    rendered = await renderQwenHarness(ROOT);
    dir = mkdtempSync(join(tmpdir(), "qwen-subagent-"));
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

  /** Fresh per-test TMPDIR: the dispatch tray lives there and must not leak between tests. */
  const hookEnv = (resolver = "resolver") => {
    const tmp = join(dir, `tmp-${++trays}`);
    mkdirSync(tmp, { recursive: true });
    return { PATH: `${join(dir, resolver)}:${process.env.PATH ?? ""}`, TMPDIR: tmp };
  };

  const runHook = (plugin: string, script: string, input: unknown, env: Record<string, string>) => {
    const stdout = execFileSync("bash", [join(dir, plugin, "scripts", script)], {
      input: JSON.stringify(input),
      env: { ...process.env, CLAUDE_PLUGIN_ROOT: join(dir, plugin), ...env },
      encoding: "utf8",
      stdio: ["pipe", "pipe", "ignore"],
      timeout: 20_000,
    });
    // A pass-through (no output) is the "allow unchanged" answer.
    return stdout.trim()
      ? (JSON.parse(stdout) as {
          hookSpecificOutput?: { hookEventName?: string; updatedInput?: Record<string, unknown> };
        })
      : {};
  };
  const block = (path: string) => rendered?.get(path)?.trimEnd() ?? "";
  const promptOf = (output: ReturnType<typeof runHook>) =>
    output.hookSpecificOutput?.updatedInput?.prompt as string | undefined;

  it("subagent-context.sh prepends the alias line + the search block to the dispatch prompt through updatedInput", () => {
    const output = runHook("tea-rags", "subagent-context.sh", dispatch, hookEnv());

    expect(output.hookSpecificOutput?.hookEventName).toBe("PreToolUse");
    expect(promptOf(output)).toBe(
      `${ALIAS_LINE}\n${block("tea-rags/scripts/subagent-block.txt")}\n\n${dispatch.tool_input.prompt}`,
    );
    // The dispatch keeps its other fields — only the prompt is rewritten.
    expect(output.hookSpecificOutput?.updatedInput).toMatchObject({
      subagent_type: "general-purpose",
      description: "probe",
      run_in_background: false,
    });
  });

  it("a failing alias resolver still delivers the block and never fails the hook", () => {
    const output = runHook("tea-rags", "subagent-context.sh", dispatch, hookEnv("no-alias"));

    expect(promptOf(output)).toBe(`${block("tea-rags/scripts/subagent-block.txt")}\n\n${dispatch.tool_input.prompt}`);
  });

  it("the alias resolves from the hook stdin's cwd, not the parent's project dir", () => {
    const output = runHook("tea-rags", "subagent-context.sh", { ...dispatch, cwd: "/elsewhere" }, hookEnv());

    // /elsewhere is not the stubbed resolver path → no alias, block unchanged.
    expect(promptOf(output)).toBe(`${block("tea-rags/scripts/subagent-block.txt")}\n\n${dispatch.tool_input.prompt}`);
  });

  it("a dispatch without a prompt and a non-agent tool pass through untouched", () => {
    const env = hookEnv();
    const noPrompt = runHook(
      "tea-rags",
      "subagent-context.sh",
      { ...dispatch, tool_input: { description: "no prompt" } },
      env,
    );
    const otherTool = runHook("tea-rags", "subagent-context.sh", { ...dispatch, tool_name: "grep_search" }, env);

    expect(noPrompt).toEqual({});
    expect(otherTool).toEqual({});
  });

  // One event's hooks run concurrently and only the last updatedInput survives
  // the merge — the shared tray must therefore carry every plugin's fragment
  // whichever hook runs last (the order follows the install order).
  it.each([
    ["tea-rags", "dinopowers"],
    ["dinopowers", "tea-rags"],
  ])("both blocks reach the subagent whichever dispatch hook runs last (%s first)", (first, second) => {
    const env = hookEnv();
    const script = (plugin: string) => (plugin === "tea-rags" ? "subagent-context.sh" : "wrapper-routing-agent.sh");
    runHook(first, script(first), dispatch, env);

    const prompt = promptOf(runHook(second, script(second), dispatch, env));
    const fragments =
      first === "tea-rags"
        ? `${ALIAS_LINE}\n${block("tea-rags/scripts/subagent-block.txt")}\n${block("dinopowers/scripts/wrapper-routing.txt")}`
        : `${block("dinopowers/scripts/wrapper-routing.txt")}\n${ALIAS_LINE}\n${block("tea-rags/scripts/subagent-block.txt")}`;

    expect(prompt).toBe(`${fragments}\n\n${dispatch.tool_input.prompt}`);
  });

  it("main-session-routing.sh emits the dialect-rendered table: dino- names, every one a shipped skill", () => {
    const output = runHook("dinopowers", "main-session-routing.sh", { hook_event_name: "SessionStart" }, hookEnv())
      .hookSpecificOutput as { hookEventName?: string; additionalContext?: string };

    expect(output.hookEventName).toBe("SessionStart");
    expect(output.additionalContext).toBe(block("dinopowers/scripts/main-session-routing.txt"));
    expect(output.additionalContext).toContain("| dinopowers:dino-brainstorming |");
    expect(output.additionalContext).not.toContain("Skill(dinopowers:");
    const named = [...(output.additionalContext ?? "").matchAll(/\| dinopowers:(dino-[a-z-]+) \|/g)].map(
      (match) => match[1],
    );

    expect(named.length).toBeGreaterThanOrEqual(10);
    for (const name of named) {
      expect(rendered?.has(`dinopowers/skills/${name}/SKILL.md`), name).toBe(true);
    }
  });

  it("wrapper-routing-agent.sh prepends the wrapper routing table to the dispatch prompt alone", () => {
    const output = runHook("dinopowers", "wrapper-routing-agent.sh", dispatch, hookEnv());

    expect(output.hookSpecificOutput?.hookEventName).toBe("PreToolUse");
    expect(promptOf(output)).toBe(
      `${block("dinopowers/scripts/wrapper-routing.txt")}\n\n${dispatch.tool_input.prompt}`,
    );
    expect(promptOf(output)).toContain("| dinopowers:dino-brainstorming |");
  });
});
