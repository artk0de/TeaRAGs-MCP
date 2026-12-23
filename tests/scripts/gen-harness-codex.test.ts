import { execFileSync, spawnSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  CODEX_CORE_HOOK_BUDGET,
  CODEX_DESCRIPTION_MAX_CHARS,
  CODEX_HARNESS_DIR,
  CODEX_HOOK_CONTEXT_BUDGET,
  CODEX_MARKETPLACE_PATH,
  renderCodexHarness,
  renderCodexMarketplace,
  toCodexSkill,
  writeCodexHarness,
} from "../../scripts/gen-harness-codex.js";
import { HARNESS_PACKAGES, PLUGINS_DIR } from "../../scripts/harness/package.js";
import { dropLoadTimeBlocks, extractInjectionBlock, parseFrontmatter } from "../../scripts/harness/transform.js";

const ROOT = resolve(__dirname, "../..");

const FIXTURE = `---
name: bug-hunt
description:
  Find source of concrete failure. Triggers on "debug X". NOT for scans — use
  tea-rags:explore.
argument-hint: [symptom]
user-invocable: true
---

# Bug Hunt

Need thresholds → read tea-rags://project/<alias>/metrics?section=thresholds
!\`tea-rags resource "tea-rags://project/x/metrics?section=thresholds" --path "$PWD" || true\`
Inline \`\` !\`tea-rags resource tea-rags://guide/filters || true\` \`\` here.
Keep \`!\`/\`?\` suffixes as written.

Read the catalog: ReadMcpResourceTool(server: "tea-rags", uri: "tea-rags://guide/filters").
Call mcp__tea-rags__find_symbol then mcp__tea-rags__hybrid_search.
Chain Skill(tea-rags:data-driven-generation), then /tea-rags:explore, then \`tea-rags:test-first\`.
Plan via \`dinopowers:writing-plans\`.
Unknown tea-rags:setup stays; tea-rags://guide/navigation stays.

- Spawn a subagent (Agent tool) — too slow.

\`\`\`
Agent tool:
  subagent_type: general-purpose
  prompt: |
    Call mcp__tea-rags__index_codebase
\`\`\`

Ask for explicit confirmation using \`AskUserQuestion\`:
escalate: AskUserQuestion (subagent → hand back).
Run \${CLAUDE_PLUGIN_ROOT}/scripts/x.sh in "$CLAUDE_PROJECT_DIR".
`;

const CODE_SEARCH_SOURCE = `---
name: bug-hunt
description: Find source of concrete failure.
---

TODO markers → default code search tool, never tea-rags.
Print \`default code search tool "<phrase>" (literal) → find_symbol\`.
Wrapped: the default
  code search tool (not a tea-rags tool).
Never read with the default code read tool or
  the default code read tool again.
- **Default code read tool after a hit** — no.
`;
const KNOWN = new Set(["bug-hunt", "data-driven-generation", "explore", "test-first"]);

function listFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = join(dir, entry);
    return statSync(full).isDirectory() ? listFiles(full) : [full];
  });
}

describe("parseFrontmatter", () => {
  it("joins folded continuation lines and keeps the body", () => {
    const { fields, body } = parseFrontmatter(FIXTURE);

    expect(fields.name).toBe("bug-hunt");
    expect(fields.description).toBe(
      'Find source of concrete failure. Triggers on "debug X". NOT for scans — use tea-rags:explore.',
    );
    expect(fields["user-invocable"]).toBe("true");
    expect(body.startsWith("\n# Bug Hunt")).toBe(true);
  });

  it("unquotes single- and double-quoted folded values", () => {
    const { fields } = parseFrontmatter(`---\nname: "a"\ndescription:\n  'It''s a\n  folded value'\n---\n`);

    expect(fields).toEqual({ name: "a", description: "It's a folded value" });
  });

  it("reads folded (>-) and literal (|) block scalars as YAML does", () => {
    const { fields } = parseFrontmatter(
      `---\nname: a\ndescription: >-\n  Rank chunks: {custom: weights}\n  by signal.\nnote: |\n  line one\n  line two\n---\n`,
    );

    expect(fields).toEqual({
      name: "a",
      description: "Rank chunks: {custom: weights} by signal.",
      note: "line one\nline two",
    });
  });

  it("returns empty fields for a file without frontmatter", () => {
    expect(parseFrontmatter("# Title\n").fields).toEqual({});
  });
});

describe("dropLoadTimeBlocks", () => {
  it("drops a block standing alone on its line and keeps the model-read line beside it", () => {
    const out = dropLoadTimeBlocks("Need X → read tea-rags://guide/x\n!`tea-rags resource tea-rags://guide/x`\nnext\n");

    expect(out).toBe("Need X → read tea-rags://guide/x\nnext\n");
  });

  it("drops an inline block with its double-backtick wrapper", () => {
    expect(dropLoadTimeBlocks("Inline `` !`cmd || true` `` here.")).toBe("Inline here.");
  });

  it("leaves a backtick-preceded `!` alone", () => {
    expect(dropLoadTimeBlocks("Keep `!`/`?` suffixes.")).toBe("Keep `!`/`?` suffixes.");
  });
});

describe("toCodexSkill", () => {
  const out = toCodexSkill(FIXTURE, { skillNames: KNOWN });

  it("keeps only name and description in the frontmatter", () => {
    const { fields } = parseFrontmatter(out);

    expect(Object.keys(fields)).toEqual(["name", "description"]);
    expect(fields.description).toBe(
      'Find source of concrete failure. Triggers on "debug X". NOT for scans — use $explore.',
    );
  });

  it("emits codex-description as the description when the source carries one", () => {
    const source = FIXTURE.replace(
      "argument-hint:",
      "codex-description:\n  Concrete failure → rank buggy code. NOT for scans — use\n  tea-rags:explore.\nargument-hint:",
    );
    const { fields } = parseFrontmatter(toCodexSkill(source, { skillNames: KNOWN }));

    expect(Object.keys(fields)).toEqual(["name", "description"]);
    expect(fields.description).toBe("Concrete failure → rank buggy code. NOT for scans — use $explore.");
  });

  it("drops load-time blocks", () => {
    expect(out).not.toContain("!`tea-rags resource");
    expect(out).toContain("Need thresholds → read tea-rags://project/<alias>/metrics?section=thresholds");
    expect(out).toContain("Keep `!`/`?` suffixes as written.");
  });

  it("rewrites resource and MCP tool names to Codex's", () => {
    expect(out).toContain('read_mcp_resource(server: "tea-rags", uri: "tea-rags://guide/filters")');
    expect(out).toContain("Call find_symbol then hybrid_search.");
    expect(out).not.toContain("mcp__tea-rags__");
  });

  it("turns skill references into $-mentions", () => {
    expect(out).toContain("Chain $data-driven-generation, then $explore, then `$test-first`.");
    expect(out).toContain("Plan via `writing-plans`.");
    expect(out).toContain("Unknown tea-rags:setup stays; tea-rags://guide/navigation stays.");
  });

  it("rewrites Agent-tool passages to spawning a subagent", () => {
    expect(out).toContain("- Spawn a subagent — too slow.");
    expect(out).toContain("Spawn a subagent:\n  prompt: |\n    Call index_codebase");
    expect(out).not.toContain("subagent_type");
  });

  it("rewrites AskUserQuestion to asking the user", () => {
    expect(out).toContain("Ask for explicit confirmation by asking the user:");
    expect(out).toContain("escalate: ask the user (subagent → hand back).");
  });

  it("replaces Claude Code environment variables", () => {
    expect(out).toContain(`Run \${PLUGIN_ROOT}/scripts/x.sh in "$PWD".`);
  });

  // bd tea-rags-mcp-onli7: rg ships inside Codex; a whole-repo `grep -rl` walks node_modules/.git and never completes.
  it("names Codex's bundled rg -l for the default code search tool and a one-file sed range for the default code read tool, wrapped and capitalised lines included", () => {
    const text = toCodexSkill(CODE_SEARCH_SOURCE, { skillNames: KNOWN });
    const read = "shell sed -n '<start>,<end>p' <one file>";

    const search = "shell rg -l --hidden --glob '!.git'";

    expect(text).toContain(`TODO markers → ${search}, never tea-rags.`);
    expect(text).toContain(`Print \`${search} "<phrase>" (literal) → find_symbol\`.`);
    expect(text).toContain(`Wrapped: ${search} (not a tea-rags tool).`);
    expect(text).toContain(`Never read with ${read} or\n  ${read} again.`);
    expect(text).toContain("- **Shell sed -n '<start>,<end>p' <one file> after a hit** — no.");
    expect(text).not.toMatch(/default\s+code\s+(?:search|read)\s+tool/i);
  });

  // bd tea-rags-mcp-5xbfc: the mapping sat OUTSIDE the `"<X>" <src dir>` span, so Codex composed rg itself and
  // aimed it at the cwd (repo root) — one copyable literal keeps the dir slot in the planned line.
  it("folds the default code search tool and its following pattern + dir span into one copyable rg literal", () => {
    const text = toCodexSkill(
      '# Usages\n\nWhere X is used → default code search tool `"<X>" <src dir>` (literal, `-l`) → find_symbol.\n' +
        'Every call → The default code search tool\n`"<X>" <dir>` (literal).\n',
      { skillNames: KNOWN, name: "usages" },
    );

    expect(text).toContain("Where X is used → `shell rg -l --hidden --glob '!.git' \"<X>\" <src dir>` (literal, `-l`)");
    expect(text).toContain("Every call → `shell rg -l --hidden --glob '!.git' \"<X>\" <dir>` (literal).");
  });

  it("falls back to the folder name and a body-derived description", () => {
    const bare = toCodexSkill("---\nuser-invocable: false\n---\n\n# Scan\n\nInternal scan step. More.\n", {
      skillNames: KNOWN,
      name: "refactoring-scan",
    });

    expect(parseFrontmatter(bare).fields).toEqual({
      name: "refactoring-scan",
      description: "Internal scan step.",
    });
  });
});

describe("extractInjectionBlock", () => {
  it("returns the first fenced block under the inject heading", () => {
    const md =
      "# X\n```\nnot this\n```\n## The block to inject\n\nprose\n\n```\nline 1\nline 2\n```\n```\nnor this\n```\n";

    expect(extractInjectionBlock(md)).toBe("line 1\nline 2");
  });
});

describe("renderCodexHarness", () => {
  it("keeps the Codex Explore entrypoint below 4800 characters without removing its references", async () => {
    const rendered = await renderCodexHarness(ROOT);
    const explore = rendered.get("tea-rags/skills/explore/SKILL.md") ?? "";
    expect(parseFrontmatter(explore).fields.name).toBe("explore");
    expect(explore.length).toBeLessThanOrEqual(4800);
    for (const reference of ["architecture-pattern", "usage-pattern", "pre-gen-pattern", "exemplar-pattern"]) {
      expect(rendered.has(`tea-rags/skills/explore/references/${reference}.md`), reference).toBe(true);
    }
  });

  it("ships direct content routing for known configuration files through the executable SessionStart hook", async () => {
    const rendered = await renderCodexHarness(ROOT);
    const pluginRoot = mkdtempSync(join(tmpdir(), "codex-content-routing-"));
    try {
      mkdirSync(join(pluginRoot, "scripts"));
      for (const name of ["session-start.sh", "core.txt"]) {
        writeFileSync(join(pluginRoot, "scripts", name), rendered.get(`tea-rags/scripts/${name}`) ?? "");
      }
      const injected = (script: string, event: string) =>
        JSON.parse(
          execFileSync("bash", [join(pluginRoot, "scripts", script), "--harness", "codex"], {
            input: JSON.stringify({ hook_event_name: event }),
            encoding: "utf8",
          }),
        ).hookSpecificOutput.additionalContext as string;
      const core = injected("session-start.sh", "SessionStart");
      expect(core).not.toContain("filenames first for config/inventory/absence");
      expect(core).toContain("unknown filenames/inventory/absence; known file → content;");
      expect(core).toContain("`| head` ≠ absence proof");
      expect(core).toContain("path unknown → shell rg -l");
    } finally {
      rmSync(pluginRoot, { recursive: true, force: true });
    }
  });

  it("keeps a batching reminder per turn and the full scheduling contract at startup", async () => {
    const rendered = await renderCodexHarness(ROOT);
    const pluginRoot = mkdtempSync(join(tmpdir(), "codex-routing-"));
    try {
      mkdirSync(join(pluginRoot, "scripts"));
      for (const name of ["turn-routing.sh", "turn-routing.txt"]) {
        writeFileSync(join(pluginRoot, "scripts", name), rendered.get(`tea-rags/scripts/${name}`) ?? "");
      }
      const output = JSON.parse(
        execFileSync("bash", [join(pluginRoot, "scripts/turn-routing.sh"), "--harness", "codex"], {
          input: JSON.stringify({ hook_event_name: "UserPromptSubmit" }),
          encoding: "utf8",
        }),
      );
      const context = output.hookSpecificOutput.additionalContext;
      expect(output.hookSpecificOutput.hookEventName).toBe("UserPromptSubmit");
      expect(context).toContain("missing flow/impact fact");
      expect(context).not.toContain("how it works / impact →");
      expect(context).toContain("ONE find_symbol(symbols:[…])");
      expect(context).not.toContain("Before the first evidence call");
      const startup = rendered.get("tea-rags/scripts/codex-rules.txt") ?? "";
      expect(startup).toContain("independent reference/absence searches");
      expect(startup).toContain("at most 20 targets per call");
      expect(context).toContain("ambiguous suggestions");
      expect(context).toContain("enclosing namespaces");
      expect(context).toContain("bounded file header");
    } finally {
      rmSync(pluginRoot, { recursive: true, force: true });
    }
  });

  it("describes every Codex hook source and handler for the hook UI", async () => {
    const rendered = await renderCodexHarness(ROOT);
    for (const pkg of ["tea-rags", "dinopowers"]) {
      const config = JSON.parse(rendered.get(`${pkg}/hooks/hooks.json`) ?? "") as {
        description?: string;
        hooks: Record<string, { hooks: { statusMessage?: string }[] }[]>;
      };
      expect(config.description?.trim(), pkg).toBeTruthy();
      for (const [event, groups] of Object.entries(config.hooks)) {
        for (const group of groups) {
          for (const handler of group.hooks) {
            expect(handler.statusMessage?.trim(), `${pkg}/${event}`).toBeTruthy();
          }
        }
      }
    }
  });

  it("renders byte-identically twice", async () => {
    expect(await renderCodexHarness(ROOT)).toEqual(await renderCodexHarness(ROOT));
    expect(await renderCodexMarketplace(ROOT)).toBe(await renderCodexMarketplace(ROOT));
  });

  it("emits parseable JSON with the plugin manifest paths", async () => {
    const rendered = await renderCodexHarness(ROOT);
    const manifest = JSON.parse(rendered.get("tea-rags/.codex-plugin/plugin.json") ?? "");

    expect(manifest).toMatchObject({
      name: "tea-rags",
      skills: "./skills/",
      mcpServers: "./.mcp.json",
      hooks: "./hooks/hooks.json",
    });
    expect(JSON.parse(rendered.get("tea-rags/.mcp.json") ?? "").mcpServers["tea-rags"]).toMatchObject({
      command: "tea-rags",
      args: ["server"],
    });
    const { hooks } = JSON.parse(rendered.get("tea-rags/hooks/hooks.json") ?? "");
    expect(Object.keys(hooks).sort()).toEqual([
      "PostToolUse",
      "PreToolUse",
      "SessionStart",
      "SubagentStart",
      "UserPromptSubmit",
    ]);
    expect(JSON.stringify(hooks)).not.toContain("CLAUDE_");
    // Core hook only cats a file; a cold `tea-rags prime` boots the server (measured 12–26 s).
    expect(hooks.SessionStart[0].hooks[0].timeout).toBe(10);
    expect(hooks.SessionStart[1].hooks[0].timeout).toBe(10);
    expect(hooks.SessionStart[2].hooks[0].timeout).toBeGreaterThanOrEqual(60);
    expect(hooks.SubagentStart[0].hooks[0].timeout).toBeGreaterThanOrEqual(30);
    const marketplace = JSON.parse(await renderCodexMarketplace(ROOT));
    expect(marketplace.plugins[0].source).toEqual({ source: "local", path: "./harness/codex/tea-rags" });
    expect(rendered.has("tea-rags/.codex-plugin/plugin.json")).toBe(true);
  });

  it("SessionStart runs three context hooks — core, the Codex-only rules, then the prime digest — and the reread ledger; the digest hook is silent without the CLI", async () => {
    const rendered = await renderCodexHarness(ROOT);
    const { hooks } = JSON.parse(rendered.get("tea-rags/hooks/hooks.json") ?? "");
    expect(hooks.SessionStart.map((entry: { hooks: { command: string }[] }) => entry.hooks[0].command)).toEqual([
      `\${PLUGIN_ROOT}/scripts/session-start.sh`,
      `\${PLUGIN_ROOT}/scripts/session-codex-rules.sh`,
      `\${PLUGIN_ROOT}/scripts/session-digest.sh`,
      `node "\${PLUGIN_ROOT}/scripts/reread-ledger.mjs" --harness codex`,
    ]);

    const pluginRoot = mkdtempSync(join(tmpdir(), "codex-tea-rags-"));
    const bin = mkdtempSync(join(tmpdir(), "codex-bin-"));
    try {
      mkdirSync(join(pluginRoot, "scripts"));
      for (const [path, content] of rendered) {
        if (!path.startsWith("tea-rags/scripts/")) continue;
        writeFileSync(join(pluginRoot, path.replace(/^tea-rags\//, "")), content, { flag: "w" });
      }
      writeFileSync(join(bin, "tea-rags"), '#!/bin/bash\necho "PRIME-DIGEST for $3 ($2)"\n', { mode: 0o755 });
      const run = (script: string, path: string): string =>
        execFileSync("bash", [join(pluginRoot, "scripts", script)], {
          env: { ...process.env, PWD: undefined, PLUGIN_ROOT: pluginRoot, PATH: path },
          cwd: bin,
          input: "{}",
        }).toString();
      const contextOf = (stdout: string): string => JSON.parse(stdout).hookSpecificOutput.additionalContext;

      for (const path of [`${bin}:/usr/bin:/bin`, "/usr/bin:/bin"]) {
        const core = contextOf(run("session-start.sh", path));
        expect(core).toContain("# tea-rags core");
        expect(core).not.toContain("PRIME-DIGEST");
        expect(core).not.toContain("**Skills are not loaded for you");
        const codexRules = contextOf(run("session-codex-rules.sh", path));
        expect(codexRules).toContain("**Skills are not loaded for you");
        expect(codexRules).not.toContain("# tea-rags core");
      }

      const coreText = rendered.get("tea-rags/scripts/core.txt") ?? "";
      const codexRulesText = rendered.get("tea-rags/scripts/codex-rules.txt") ?? "";
      expect(coreText).not.toContain("**Read ONE file per command");
      expect(codexRulesText.startsWith("**Read ONE file per command")).toBe(true);

      const digest = JSON.parse(run("session-digest.sh", `${bin}:/usr/bin:/bin`)).hookSpecificOutput;
      expect(digest.hookEventName).toBe("SessionStart");
      expect(digest.additionalContext).toContain(`PRIME-DIGEST for ${realpathSync(bin)} (--agent)`);
      expect(digest.additionalContext).not.toContain("# tea-rags core");

      expect(run("session-digest.sh", "/usr/bin:/bin")).toBe("");
    } finally {
      rmSync(pluginRoot, { recursive: true, force: true });
      rmSync(bin, { recursive: true, force: true });
    }
  });

  it("fits the combined static startup and per-turn context into 17260 characters", async () => {
    const rendered = await renderCodexHarness(ROOT);
    // 0.55.4 injected 17385 chars before the dynamic digest. The combined
    // budget catches duplication that the individual hook caps cannot catch.
    // Raised 17000 -> 17200 for the bxt63 routing hooks (alternation = regex
    // mode; definition questions never grep) — still under the 17385
    // duplication regression, per-hook token caps unchanged.
    // Raised 17200 -> 17260 for the kv08a "docs citing X -> get_callers
    // docReferences" core row (core cap raised to 9580 alongside) — still
    // under the 17385 duplication regression.
    const paths = ["core.txt", "codex-rules.txt", "turn-routing.txt"];
    const total = paths.reduce((sum, path) => sum + (rendered.get(`tea-rags/scripts/${path}`)?.length ?? 0), 0);
    expect(total).toBeGreaterThan(0);
    expect(total).toBeLessThanOrEqual(17260);
  });

  it("tells the session that $tea-rags-core is the core it already holds, so the skills rule never sends it to re-open that SKILL.md", async () => {
    // TD-93238 Codex sessions (2026-10-27): 14 of 44 pre-search shell reads re-opened
    // skills/tea-rags-core/SKILL.md — the text the SessionStart hook had already injected.
    const rendered = await renderCodexHarness(ROOT);
    const codexRules = rendered.get("tea-rags/scripts/codex-rules.txt") ?? "";
    const skillsRule = codexRules.slice(codexRules.indexOf("**Skills are not loaded for you"));
    expect(skillsRule.slice(0, 200)).toMatch(/`\$tea-rags-core` IS this text/);
    expect(skillsRule.slice(0, 200)).toMatch(/never open its `SKILL\.md`/);
  });

  // bd tea-rags-mcp-5xbfc: with a bare `<src dir>` slot Codex filled it with the cwd or left it unresolved
  // (`<source-root-under-…>`). The slot carries two relative examples — two, so neither becomes THE default.
  it("renders the core usages row as one copyable rg literal whose dir slot names two relative examples", async () => {
    const rendered = await renderCodexHarness(ROOT);
    const core = rendered.get("tea-rags/scripts/core.txt") ?? "";
    expect(core).toContain(`\`shell rg -l --hidden --glob '!.git' "<X>" <src dir, e.g. app/ or src/>\``);
    expect(core).toMatch(/`<src dir>` \(a dir under cwd,\s+never cwd itself\)/);
  });

  it("keeps each SessionStart hook within Codex's per-hook cap: the core hook carries the whole core, the digest hook sections by priority and the pointer last", async () => {
    const rendered = await renderCodexHarness(ROOT);
    const core = rendered.get("tea-rags/scripts/core.txt") ?? "";
    const coreSource = readFileSync(join(ROOT, PLUGINS_DIR, "tea-rags/rules/core.md"), "utf8");
    expect(coreSource.length).toBeLessThanOrEqual(CODEX_CORE_HOOK_BUDGET);
    const pluginRoot = mkdtempSync(join(tmpdir(), "codex-tea-rags-"));
    const bin = mkdtempSync(join(tmpdir(), "codex-bin-"));
    try {
      mkdirSync(join(pluginRoot, "scripts"));
      for (const [path, content] of rendered) {
        if (!path.startsWith("tea-rags/scripts/")) continue;
        writeFileSync(join(pluginRoot, path.replace(/^tea-rags\//, "")), content, { flag: "w" });
      }
      const table = Array.from({ length: 300 }, (_, i) => `| signal${i} | low/high | ${i} / ${i * 2} | — |`).join("\n");
      const digest = [
        "# tea-rags prime — /work/demo",
        "",
        "## Status",
        "indexed · collection `code_x` · last indexed: 6d ago",
        "",
        "## Project",
        "name: `demo`",
        `registry: ${"ENV_VAR=value ".repeat(60)}`,
        "",
        "## Signal thresholds — ruby",
        table,
        "",
        "## Drift",
        "Run: tea-rags index-codebase --project demo --force",
        "",
        "## Enrichment",
        "codegraph.symbols: file healthy, chunk healthy",
      ].join("\n");
      writeFileSync(join(bin, "digest.txt"), digest);
      writeFileSync(join(bin, "tea-rags"), `#!/bin/bash\ncat "${join(bin, "digest.txt")}"\n`, { mode: 0o755 });
      const contextOf = (script: string): string =>
        JSON.parse(
          execFileSync("bash", [join(pluginRoot, "scripts", script)], {
            env: { ...process.env, PWD: undefined, PLUGIN_ROOT: pluginRoot, PATH: `${bin}:/usr/bin:/bin` },
            cwd: bin,
            input: "{}",
          }).toString(),
        ).hookSpecificOutput.additionalContext;

      const coreContext = contextOf("session-start.sh");
      expect(coreContext).toBe(core.replace(/\n+$/, ""));
      expect(coreContext.length).toBeLessThanOrEqual(CODEX_CORE_HOOK_BUDGET);

      const context = contextOf("session-digest.sh");
      expect(context.length).toBeLessThanOrEqual(CODEX_HOOK_CONTEXT_BUDGET);
      expect(context).not.toContain(core.trimEnd());
      expect(context).toContain("name: `demo`");
      expect(context).toContain("Run: tea-rags index-codebase --project demo --force");
      expect(context).toContain("codegraph.symbols: file healthy");
      expect(context).not.toContain("| signal299 |");
      expect(context.trimEnd().split("\n").at(-1)).toContain("tea-rags://project/demo/digest");
    } finally {
      rmSync(pluginRoot, { recursive: true, force: true });
      rmSync(bin, { recursive: true, force: true });
    }
  });

  it("gives the digest hook the whole budget: a section larger than what core would leave is kept", async () => {
    const rendered = await renderCodexHarness(ROOT);
    const core = rendered.get("tea-rags/scripts/core.txt") ?? "";
    const pluginRoot = mkdtempSync(join(tmpdir(), "codex-tea-rags-"));
    const bin = mkdtempSync(join(tmpdir(), "codex-bin-"));
    try {
      mkdirSync(join(pluginRoot, "scripts"));
      for (const [path, content] of rendered) {
        if (!path.startsWith("tea-rags/scripts/")) continue;
        writeFileSync(join(pluginRoot, path.replace(/^tea-rags\//, "")), content, { flag: "w" });
      }
      const rows = Array.from({ length: 60 }, (_, i) => `scale row ${i}: chunks 41k · files 3.2k · languages 4`);
      const digest = ["# tea-rags prime — /work/demo", "", "## Project", "name: `demo`", "", "## Scale", ...rows].join(
        "\n",
      );
      expect(digest.length).toBeGreaterThan(CODEX_HOOK_CONTEXT_BUDGET - core.length);
      writeFileSync(join(bin, "digest.txt"), digest);
      writeFileSync(join(bin, "tea-rags"), `#!/bin/bash\ncat "${join(bin, "digest.txt")}"\n`, { mode: 0o755 });
      const context: string = JSON.parse(
        execFileSync("bash", [join(pluginRoot, "scripts", "session-digest.sh")], {
          env: { ...process.env, PWD: undefined, PLUGIN_ROOT: pluginRoot, PATH: `${bin}:/usr/bin:/bin` },
          cwd: bin,
          input: "{}",
        }).toString(),
      ).hookSpecificOutput.additionalContext;

      expect(context).toBe(digest);
    } finally {
      rmSync(pluginRoot, { recursive: true, force: true });
      rmSync(bin, { recursive: true, force: true });
    }
  });

  it("fits the digest into the ~1,600 chars a 5,000-char core leaves: routing sections kept, unranked sections dropped first", async () => {
    const rendered = await renderCodexHarness(ROOT);
    const dir = mkdtempSync(join(tmpdir(), "codex-fit-digest-"));
    try {
      const script = join(dir, "fit-digest.py");
      writeFileSync(script, rendered.get("tea-rags/scripts/fit-digest.py") ?? "");
      const digest = [
        "# tea-rags prime — /work/demo",
        "",
        "## Status",
        `indexed · collection \`code_x\` · ${"last indexed: 6d ago · ".repeat(6)}`,
        "",
        "## Project",
        "name: `demo`",
        `registry: ${"ENV_VAR=value ".repeat(14)}`,
        "",
        "## Drift",
        "Run: tea-rags index-codebase --project demo --force",
        "",
        "## Enrichment",
        `codegraph.symbols: file healthy, chunk healthy · ${"git: healthy · ".repeat(8)}`,
        "",
        "## Language capability — ceiling tier · realized resolve",
        `ruby: A · 92% ${"· typescript: A · 97% ".repeat(5)}`,
        "",
        "## Codegraph resolve",
        "resolve rate: 94%",
        "",
        "## Scale",
        ...Array.from({ length: 30 }, (_, i) => `scale row ${i}: chunks 41k · files 3.2k · languages 4`),
      ].join("\n");
      const budget = CODEX_HOOK_CONTEXT_BUDGET;
      const used = budget - 1_600;

      const fitted = execFileSync("python3", ["-I", script, String(budget), String(used)], {
        input: digest,
      }).toString();

      expect(fitted.length + 2).toBeLessThanOrEqual(1_600);
      for (const kept of [
        "name: `demo`",
        "## Status",
        "Run: tea-rags index-codebase --project demo --force",
        "## Enrichment",
        "## Language capability",
        "resolve rate: 94%",
      ]) {
        expect(fitted).toContain(kept);
      }
      expect(fitted).not.toContain("## Scale");
      expect(fitted.trimEnd().split("\n").at(-1)).toContain("tea-rags resource tea-rags://project/demo/digest");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("keeps every hook text payload within Codex's hook-output cap", async () => {
    const rendered = await renderCodexHarness(ROOT);
    const payloads = [...rendered].filter(([path]) => /^[^/]+\/scripts\/[^/]+\.txt$/.test(path));
    expect(payloads.length).toBeGreaterThanOrEqual(4);
    for (const [path, content] of payloads) {
      const prose = path.endsWith("/core.txt") || path.endsWith("/codex-rules.txt");
      expect(content.length, path).toBeLessThanOrEqual(prose ? CODEX_CORE_HOOK_BUDGET : CODEX_HOOK_CONTEXT_BUDGET);
    }
  });

  // bd tea-rags-mcp-9lynw.14 LIVE-TEST 2026-11-10: codex-cli 0.167.0 delivered the 9,765-char core
  // as 2,508 tokens and elided ~50 tokens mid-core (`…50 tokens truncated…`) — the per-hook cap is
  // ~2,500 TOKENS, and the char-measured 9,765 budget no longer holds. The read discipline rides
  // codex-rules.txt (per-hook cap, ~6.7k chars ≈ 1.7k tokens there), leaving the core whole at
  // ~9,240 chars ≈ 2,380 tokens. A regression here means the core hook silently loses its middle.
  it("keeps the core hook whole under Codex's token cap: the read discipline rides codex-rules.txt", async () => {
    const rendered = await renderCodexHarness(ROOT);
    const core = rendered.get("tea-rags/scripts/core.txt") ?? "";
    const codexRules = rendered.get("tea-rags/scripts/codex-rules.txt") ?? "";
    expect(core).not.toContain("**Read ONE file per command");
    expect(codexRules.startsWith("**Read ONE file per command")).toBe(true);
    // ~3.9 chars/token under 0.167.0: 9,500 chars ≈ 2,436 tokens < the ~2,500-token cap.
    expect(core.length).toBeLessThanOrEqual(CODEX_CORE_HOOK_BUDGET);
    expect(codexRules.length).toBeLessThanOrEqual(CODEX_CORE_HOOK_BUDGET);
    // The skill and AGENTS copies keep the discipline leading the core text.
    for (const path of ["tea-rags/skills/tea-rags-core/SKILL.md", "AGENTS.tea-rags.md"]) {
      const text = rendered.get(path) ?? "";
      expect(text.indexOf("**Read ONE file per command")).toBeGreaterThan(text.indexOf("# tea-rags core"));
    }
  });

  // bd tea-rags-mcp-kk5xe: a bare `list_mcp_resources` lists EVERY server (codex_apps alone 44k of 51k chars).
  it("core's guide-read line reads the known URI on the tea-rags server, never a bare resource listing", async () => {
    const rendered = await renderCodexHarness(ROOT);
    const core = rendered.get("tea-rags/scripts/core.txt") ?? "";
    expect(core).toContain('`read_mcp_resource(server: "tea-rags", uri: "tea-rags://guide/<topic>")`');
    expect(core).toContain('never a bare `list_mcp_resources` (list only with `server: "tea-rags"`)');
  });

  it("the skill and AGENTS copies still carry the whole Codex core: rules + Codex-only rules in one text", async () => {
    const rendered = await renderCodexHarness(ROOT);
    for (const path of ["tea-rags/skills/tea-rags-core/SKILL.md", "AGENTS.tea-rags.md"]) {
      const text = rendered.get(path) ?? "";
      expect(text, path).toContain("# tea-rags core");
      expect(text, path).toContain("**Skills are not loaded for you");
      expect(text, path).toContain("**Lag follow-ups.**");
    }
  });

  it("Codex lag follow-ups find missing callers the way core does: a bounded shell rg -l", async () => {
    const rendered = await renderCodexHarness(ROOT);
    const codexRules = (rendered.get("tea-rags/scripts/codex-rules.txt") ?? "").replace(/\s+/g, " ");
    expect(codexRules).toContain("find missing ones via shell rg -l --hidden --glob '!.git'");
    expect(codexRules).not.toContain("`hybrid_search` metaOnly");
  });

  it("Codex rules say how to call tea-rags tools with code mode on and off", async () => {
    const rendered = await renderCodexHarness(ROOT);
    const codexRules = (rendered.get("tea-rags/scripts/codex-rules.txt") ?? "").replace(/\s+/g, " ");
    // codex-cli 0.162.1 code mode: nested tools are normalized JS identifiers (`tea-rags` → `tea_rags`).
    expect(codexRules).toContain("`await tools.mcp__tea_rags__<tool>({...})`");
    expect(codexRules).toContain('`ALL_TOOLS.filter(t => t.name.includes("tea_rags")).map(t => t.name)`');
    expect(codexRules).toContain("Direct tools → call as listed");
    for (const path of ["AGENTS.tea-rags.md", "tea-rags/skills/tea-rags-core/SKILL.md"]) {
      expect(rendered.get(path), path).toContain("tools.mcp__tea_rags__<tool>");
    }
  });

  it("no rendered Codex file names a code search or read tool by role, nor an unbounded recursive grep", async () => {
    const rendered = await renderCodexHarness(ROOT);
    for (const [path, text] of rendered) {
      expect(text, path).not.toMatch(/(?:standard|default)\s+code\s+(?:search|read)\s+tool/i);
      expect(text, path).not.toContain("shell grep -rn");
      expect(text, path).not.toContain("shell grep -rl");
      expect(text, path).not.toContain("shell file reads");
    }
  });

  it("ships no dinopowers skill, every skill named after its folder", async () => {
    const rendered = await renderCodexHarness(ROOT);
    const skills = [...rendered].filter(([path]) => /^tea-rags\/skills\/[^/]+\/SKILL\.md$/.test(path));
    for (const [path, content] of skills) {
      const { fields } = parseFrontmatter(content);
      expect(Object.keys(fields), path).toEqual(["name", "description"]);
      expect(path).toBe(`tea-rags/skills/${fields.name}/SKILL.md`);
    }

    expect(skills.length).toBeGreaterThan(0);
    expect(skills.map(([path]) => path).join()).not.toMatch(/dinopowers|writing-plans|executing-plans/);
  });

  it.each(["tea-rags", "dinopowers", "tea-rags-recipes"])(
    "keeps every %s skill description within what Codex shows unclipped",
    async (pkg) => {
      const rendered = await renderCodexHarness(ROOT);
      const over = [...rendered]
        .filter(([path]) => new RegExp(`^${pkg}/skills/[^/]+/SKILL\\.md$`).test(path))
        .map(([path, content]) => [path, parseFrontmatter(content).fields.description.length] as const)
        .filter(([, length]) => length > CODEX_DESCRIPTION_MAX_CHARS);

      expect(over).toEqual([]);
    },
  );

  it("ships every plugin file a shipped skill links to by relative path", async () => {
    const rendered = await renderCodexHarness(ROOT);
    const missing: string[] = [];
    for (const [path, content] of rendered) {
      if (!path.startsWith("tea-rags/skills/") || !path.endsWith(".md")) continue;
      for (const [link] of content.matchAll(/(?:\.\.\/)+[\w./-]+/g)) {
        const target = join(dirname(path), link).replace(/\/$/, "");
        const shipped = [...rendered.keys()].some((key) => key === target || key.startsWith(`${target}/`));
        if (!shipped) missing.push(`${path} → ${link}`);
      }
    }

    expect(missing).toEqual([]);
  });

  it("ships a subagent block script that does not depend on Claude Code variables", async () => {
    const rendered = await renderCodexHarness(ROOT);
    const script = rendered.get("tea-rags/scripts/subagent-block.sh") ?? "";

    expect(script).toContain("additionalContext");
    expect(script).not.toContain("CLAUDE_");
    expect(rendered.get("tea-rags/scripts/subagent-block.txt")).not.toContain("mcp__tea-rags__");
  });

  it("ships a PreToolUse hook that rejects shell commands printing more than one .md file", async () => {
    const rendered = await renderCodexHarness(ROOT);
    const { hooks } = JSON.parse(rendered.get("tea-rags/hooks/hooks.json") ?? "");

    expect(hooks.PreToolUse).toMatchObject([
      {
        matcher: "^(Bash|shell|exec_command)$",
        hooks: [
          { type: "command", command: `\${PLUGIN_ROOT}/scripts/one-file-read.sh`, timeout: 10 },
          { type: "command", command: `\${PLUGIN_ROOT}/scripts/search-drift.sh --harness codex`, timeout: 10 },
          { type: "command", command: `node "\${PLUGIN_ROOT}/scripts/reread-ledger.mjs" --harness codex`, timeout: 10 },
        ],
      },
    ]);
    const script = rendered.get("tea-rags/scripts/one-file-read.sh") ?? "";
    expect(script).toMatch(/^#!\/bin\/bash\n/);
    expect(script).toContain("ONE file per command");
    expect(script).toContain("exit 2");
    expect(script).not.toContain("CLAUDE_");
  });

  it("does not count a direct Python write destination as another Markdown read", async () => {
    const rendered = await renderCodexHarness(ROOT);
    const dir = mkdtempSync(join(tmpdir(), "tea-rags-one-read-"));
    const script = join(dir, "one-file-read.sh");
    writeFileSync(script, rendered.get("tea-rags/scripts/one-file-read.sh") ?? "");
    const cases = [
      {
        code: 'from pathlib import Path; data=Path("source.md").read_text(); Path("result.md").write_text(data)',
        status: 0,
      },
      { code: 'data=open("source.md").read(); open("result.md", "w").write(data)', status: 0 },
      { code: 'data=open("source.md").read(); open("result.md", mode="a").write(data)', status: 0 },
      {
        code: 'from pathlib import Path; print(Path("one.md").read_text(), Path("two.md").read_text()); Path("result.md").write_text("done")',
        status: 2,
      },
      { code: 'print(open("source.md").read(), open("result.md", "w+").read())', status: 2 },
      {
        code: 'from pathlib import Path; p=Path("one.md"); print(p.read_text(), Path("two.md").read_text()); Path("one.md").write_text("done")',
        status: 2,
      },
    ];
    try {
      for (const { code, status } of cases) {
        const result = spawnSync("bash", [script], {
          input: JSON.stringify({ tool_input: { command: ["python3", "-c", code] } }),
          encoding: "utf8",
        });
        expect(result.status, code).toBe(status);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.each([
    {
      name: "a bound Path write_bytes destination and parent mkdir",
      code: 'from pathlib import Path; p=Path("source.md"); out=Path("result.md"); out.parent.mkdir(parents=True,exist_ok=True); out.write_bytes(p.read_bytes())',
      status: 0,
    },
    {
      name: "a bound Path write_text destination",
      code: 'from pathlib import Path; out=Path("result.md"); out.write_text(Path("source.md").read_text())',
      status: 0,
    },
    {
      name: "a bound Path passed to write-only open",
      code: 'from pathlib import Path; out=Path("result.md"); data=open("source.md").read(); open(out, "wb").write(data)',
      status: 0,
    },
    {
      name: "a bound destination that is also read",
      code: 'from pathlib import Path; out=Path("result.md"); out.write_text("done"); print(out.read_text(), Path("source.md").read_text())',
      status: 2,
    },
    {
      name: "a bound destination passed to an unknown consumer",
      code: 'from pathlib import Path; out=Path("result.md"); consume(out); out.write_text(Path("source.md").read_text())',
      status: 2,
    },
    {
      name: "a bound path passed to read/write open",
      code: 'from pathlib import Path; out=Path("result.md"); print(open(out, "w+").read(), Path("source.md").read_text())',
      status: 2,
    },
    {
      name: "two actual reads alongside a bound write destination",
      code: 'from pathlib import Path; out=Path("result.md"); out.write_text(Path("one.md").read_text()+Path("two.md").read_text())',
      status: 2,
    },
    {
      name: "a name rebound before a read",
      code: 'from pathlib import Path; out=Path("result.md"); out.write_text("done"); out=Path("other.md"); print(out.read_text(), Path("source.md").read_text())',
      status: 2,
    },
    {
      name: "a separate real read of the same spelling as the destination",
      code: 'from pathlib import Path; out=Path("result.md"); out.write_text("done"); print(Path("result.md").read_text(), Path("source.md").read_text())',
      status: 2,
    },
  ])("classifies $name without executing Python", async ({ code, status }) => {
    const rendered = await renderCodexHarness(ROOT);
    const dir = mkdtempSync(join(tmpdir(), "tea-rags-bound-write-"));
    const script = join(dir, "one-file-read.sh");
    writeFileSync(script, rendered.get("tea-rags/scripts/one-file-read.sh") ?? "");
    try {
      const result = spawnSync("bash", [script], {
        input: JSON.stringify({ tool_input: { command: ["python3", "-c", code] } }),
        encoding: "utf8",
      });
      expect(result.status, code).toBe(status);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("loads only a selected workflow's missing instructions and needed references", async () => {
    const rendered = await renderCodexHarness(ROOT);

    for (const path of ["tea-rags/skills/tea-rags-core/SKILL.md", "AGENTS.tea-rags.md"]) {
      const text = (rendered.get(path) ?? "").replace(/\s+/g, " ");
      expect(text).toMatch(/read its `SKILL\.md` before using it, unless its instructions/);
      expect(text).toMatch(/Load only the selected workflow's needed references and handoffs/);
    }
  });

  // Full39: a fresh-read mandate on every turn repeated unchanged instructions.
  it("reuses current instructions across follow-ups and reloads changed or compacted material", async () => {
    const rendered = await renderCodexHarness(ROOT);

    for (const path of ["tea-rags/skills/tea-rags-core/SKILL.md", "AGENTS.tea-rags.md"]) {
      const text = (rendered.get(path) ?? "").replace(/\s+/g, " ");
      expect(text).toMatch(/Reuse loaded skills, references and guides across follow-ups/);
      expect(text).toMatch(/Reopen only changed instructions or material missing after compaction/);
    }
  });

  // Codex T22 r3: one `cat` of three skills (50 KB) lost its middle to the ~10k-token exec-output cap; the model filled the gap.
  // bd tea-rags-mcp-nxg76: the indexed-read deny is lifted — core routes config, DSL, migrations and
  // specs to shell reads, so no Codex hook denies a `cat` / `sed -n` of an indexed file.
  it("ships no indexed-read deny hook", async () => {
    const rendered = await renderCodexHarness(ROOT);

    expect(rendered.has("tea-rags/scripts/deny-indexed-read.sh")).toBe(false);
    expect(rendered.get("tea-rags/hooks/hooks.json")).not.toContain("deny-indexed-read");
  });

  it("the one-file-read deny names find_symbol for an indexed file, so its sed -n advice routes source code to find_symbol", async () => {
    const rendered = await renderCodexHarness(ROOT);
    const script = rendered.get("tea-rags/scripts/one-file-read.sh") ?? "";

    expect(script).toMatch(/sed -n ranges[^\n]*indexed file[^\n]*find_symbol/);
  });

  it("tells the core to read one file per command and to re-read a truncated one in ranges", async () => {
    const rendered = await renderCodexHarness(ROOT);

    for (const path of ["tea-rags/skills/tea-rags-core/SKILL.md", "AGENTS.tea-rags.md"]) {
      expect(rendered.get(path)).toMatch(/ONE file per command/);
      expect(rendered.get(path)).toMatch(/tokens truncated/);
      // Codex T22 r16: five skills printed by one `python3 -c` loop (88 KB) dropped risk-assessment's contract.
      expect(rendered.get(path)).toMatch(/any\s+tool\s+alike\s+\(`cat`,\s+`sed`,\s+`python3`,\s+a\s+loop\)/);
      // Codex T22 r3: `repair/leakingAbstraction.md` looked up under the skill folder, never found.
      expect(rendered.get(path)).toMatch(/plugin root/);
    }
  });

  // Codex T22 r6 DDG: one `cat` of 11 files truncated SKILL.md away; another run read nothing and planned from memory.
  it("opens the core with the read discipline so truncation never drops it", async () => {
    const rendered = await renderCodexHarness(ROOT);

    for (const path of ["tea-rags/skills/tea-rags-core/SKILL.md", "AGENTS.tea-rags.md"]) {
      const body = (rendered.get(path) ?? "").replace(/^---\n[\s\S]*?\n---\n/, "");
      const firstLines = body.split("\n").slice(0, 8).join("\n");
      expect(firstLines).toMatch(/Read\s+ONE\s+file\s+per\s+command/);
      expect(body).toMatch(/Every\s+skill\s+you\s+name\s+in\s+a\s+plan/);
      expect(body).toMatch(/a\s+plan\s+from\s+memory\s+is\s+not\s+reading\s+it/);
      // Loaded instructions remain usable on follow-ups; requiring a fresh
      // read in each turn caused repeated skill reads in the full39 run.
      expect(body.match(/ONE file per command/g)).toHaveLength(1);
    }
  });

  // The plan-only output-contract rule is eval-stand behaviour; it lives in the stand prompt, not the core.
  it("keeps the eval-stand plan-only rule out of the core", async () => {
    const rendered = await renderCodexHarness(ROOT);

    for (const path of ["tea-rags/skills/tea-rags-core/SKILL.md", "AGENTS.tea-rags.md"]) {
      const body = rendered.get(path) ?? "";
      expect(body).not.toMatch(/Plan-only\s+\/\s+describe-the-plan/);
      expect(body).not.toMatch(/Describing\s+compliance\s+is\s+not\s+compliance/);
    }
  });

  // Codex T22 r5 E14/E15: incremental index then a bare graph retry; "explain retry logic" read as an agent retry.
  it("tells the core that an incremental index is a prelude and how to re-check a lagging graph answer", async () => {
    const rendered = await renderCodexHarness(ROOT);

    for (const path of ["tea-rags/skills/tea-rags-core/SKILL.md", "AGENTS.tea-rags.md"]) {
      expect(rendered.get(path)).toMatch(/prelude/);
      expect(rendered.get(path)).toMatch(/re-check\s+changed-file\s+callers\s+via\s+`find_symbol`/);
      expect(rendered.get(path)).toMatch(/never\s+retry\s+the\s+graph/);
    }
  });
});

describe("toCodexSkill — dinopowers wrappers", () => {
  const out = toCodexSkill(
    `---\nname: brainstorming\ndescription: Wraps superpowers:brainstorming. Then dinopowers:writing-plans.\n---\n\nRun \`Skill(superpowers:brainstorming)\`, chain to Skill(dinopowers:writing-plans), see tea-rags:explore. Keep \`superpowers:*\`; \`superpowers:Y\` → \`dinopowers:Y\`.\n`,
    { skillNames: new Set(["explore", "dino-writing-plans"]), wrappers: true },
  );

  it("mentions superpowers skills by their own name and wrappers by their dino- name", () => {
    expect(parseFrontmatter(out).fields.description).toBe("Wraps $brainstorming. Then $dino-writing-plans.");
    expect(out).toContain(
      "Run `$brainstorming`, chain to $dino-writing-plans, see $explore. Keep `superpowers:*`; `$Y` → `$dino-Y`.",
    );
  });

  it("keeps the plugin-qualified name in the availability clause, as Codex lists plugin skills", () => {
    const clause = toCodexSkill(
      "---\nname: brainstorming\n---\n\nAvailable = `$brainstorming` /\n`superpowers:brainstorming` is in your skills list.\n",
      { skillNames: new Set(), wrappers: true },
    );

    expect(clause).toContain("Available = `$brainstorming` /\n`superpowers:brainstorming` is in your skills list.");
  });
});

describe("renderCodexHarness — dinopowers package", () => {
  let rendered: Map<string, string>;
  const wrappers = () => [...rendered].filter(([path]) => /^dinopowers\/skills\/[^/]+\/SKILL\.md$/.test(path));

  beforeAll(async () => {
    rendered = await renderCodexHarness(ROOT);
  });

  it("writes a manifest with skills and hooks and no MCP server of its own", () => {
    const manifest = JSON.parse(rendered.get("dinopowers/.codex-plugin/plugin.json") ?? "");

    expect(manifest).toMatchObject({ name: "dinopowers", skills: "./skills/", hooks: "./hooks/hooks.json" });
    expect(manifest.version).toMatch(/^\d+\.\d+\.\d+/);
    expect(manifest.mcpServers).toBeUndefined();
  });

  it("ships every wrapper as dino-<name>, mentioning its superpowers skill and the install line", () => {
    expect(wrappers().length).toBe(10);
    for (const [path, content] of wrappers()) {
      const { fields, body } = parseFrontmatter(content);
      expect(Object.keys(fields), path).toEqual(["name", "description"]);
      expect(fields.name).toMatch(/^dino-/);
      expect(path).toBe(`dinopowers/skills/${fields.name}/SKILL.md`);
      expect(body, path).toContain(`$${fields.name.slice("dino-".length)}`);
      expect(body, path).toContain("https://github.com/obra/superpowers");
      const listed = /`superpowers:[a-z-]+`\s+is\s+in\s+your\s+skills\s+list/g;
      expect(content.replace(listed, ""), path).not.toMatch(/\b(?:dinopowers|superpowers):[A-Za-z]/);
      expect(content, path).not.toMatch(/Skill\(/);
    }
  });

  it("resolves every relative link inside the package", () => {
    const missing: string[] = [];
    for (const [path, content] of rendered) {
      if (!path.startsWith("dinopowers/") || !path.endsWith(".md")) continue;
      for (const [, link] of content.matchAll(/\]\(((?:\.\.\/)*[\w./-]+\.md)\)/g)) {
        if (!rendered.has(join(dirname(path), link))) missing.push(`${path} → ${link}`);
      }
    }

    expect(missing).toEqual([]);
  });

  it("injects the routing table at SessionStart and SubagentStart in Codex mention syntax", () => {
    const { hooks } = JSON.parse(rendered.get("dinopowers/hooks/hooks.json") ?? "");

    expect(Object.keys(hooks).sort()).toEqual(["SessionStart", "SubagentStart"]);
    for (const event of ["SessionStart", "SubagentStart"]) {
      const [
        {
          hooks: [{ command }],
        },
      ] = hooks[event];
      expect(command).toMatch(/^\$\{PLUGIN_ROOT\}\/scripts\/[\w-]+\.sh$/);
      const script = rendered.get(`dinopowers/${command.replace(/^\$\{PLUGIN_ROOT\}\//, "")}`) ?? "";
      expect(script, event).toContain(`hookEventName: "${event}"`);
      expect(script, event).toContain("additionalContext");
      expect(script, event).not.toContain("CLAUDE_");
      const [, txt] = /scripts\/([\w-]+\.txt)/.exec(script) ?? [];
      const table = rendered.get(`dinopowers/scripts/${txt}`) ?? "";
      expect(table, event).toContain("$dino-brainstorming");
      expect(table, event).toContain("$data-driven-generation");
      expect(table, event).not.toContain("Skill(");
    }
  });

  it("routing hook names the installed SKILL.md of every routed skill, in both plugins", () => {
    const cache = mkdtempSync(join(tmpdir(), "codex-cache-"));
    try {
      const dino = join(cache, "tea-rags", "dinopowers", "0.1.0");
      const teaRags = join(cache, "tea-rags", "tea-rags", "0.2.0");
      for (const [path, content] of rendered) {
        const [plugin, ...rest] = path.split("/");
        if (plugin !== "dinopowers" && plugin !== "tea-rags") continue;
        const target = join(plugin === "dinopowers" ? dino : teaRags, ...rest);
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, content);
      }

      for (const script of ["main-session-routing.sh", "wrapper-routing.sh"]) {
        const out = execFileSync("bash", [join(dino, "scripts", script)], {
          env: { ...process.env, PLUGIN_ROOT: dino },
          input: "{}",
        }).toString();
        const context: string = JSON.parse(out).hookSpecificOutput.additionalContext;

        expect(context, script).toContain(`$dino-brainstorming → ${dino}/skills/dino-brainstorming/SKILL.md`);
        expect(context, script).toContain(
          `$data-driven-generation → ${teaRags}/skills/data-driven-generation/SKILL.md`,
        );
      }
    } finally {
      rmSync(cache, { recursive: true, force: true });
    }
  });

  it("lists every plugin in the root marketplace", async () => {
    const marketplace = JSON.parse(await renderCodexMarketplace(ROOT));

    expect(marketplace.plugins.map((plugin: { source: { path: string } }) => plugin.source.path)).toEqual([
      "./harness/codex/tea-rags",
      "./harness/codex/dinopowers",
      "./harness/codex/tea-rags-setup",
      "./harness/codex/tea-rags-recipes",
    ]);
  });
});

describe("writeCodexHarness", () => {
  let fixtureRoot: string;

  beforeAll(() => {
    fixtureRoot = mkdtempSync(join(tmpdir(), "harness-codex-"));
    cpSync(join(ROOT, PLUGINS_DIR), join(fixtureRoot, PLUGINS_DIR), { recursive: true });
  });

  afterAll(() => {
    rmSync(fixtureRoot, { recursive: true, force: true });
  });

  const snapshot = () => {
    const dir = join(fixtureRoot, CODEX_HARNESS_DIR);
    return listFiles(dir)
      .map((file) => [relative(dir, file), readFileSync(file, "utf8")])
      .sort(([a], [b]) => a.localeCompare(b));
  };

  it("writes exactly the rendered package and marketplace manifest, dropping stale files", async () => {
    const stale = join(fixtureRoot, CODEX_HARNESS_DIR, "tea-rags", "stale.md");
    mkdirSync(dirname(stale), { recursive: true });
    writeFileSync(stale, "stale\n");

    await writeCodexHarness(fixtureRoot);

    const rendered = await renderCodexHarness(fixtureRoot);
    expect(snapshot()).toEqual([...rendered].sort(([a], [b]) => a.localeCompare(b)));
    expect(readFileSync(join(fixtureRoot, CODEX_MARKETPLACE_PATH), "utf8")).toBe(
      await renderCodexMarketplace(fixtureRoot),
    );
  });

  it("is idempotent", async () => {
    await writeCodexHarness(fixtureRoot);
    const first = snapshot();
    await writeCodexHarness(fixtureRoot);
    expect(snapshot()).toEqual(first);
  });

  it("ships <plugin>/icon.png from assets/icons when the root carries them", async () => {
    // Separate root: the shared fixture has no assets/, and snapshot tests above compare
    // disk against the text render, which never contains the binary icons.
    const root = mkdtempSync(join(tmpdir(), "harness-codex-icons-"));
    cpSync(join(ROOT, PLUGINS_DIR), join(root, PLUGINS_DIR), { recursive: true });
    cpSync(join(ROOT, "assets"), join(root, "assets"), { recursive: true });
    try {
      await writeCodexHarness(root);
      for (const name of HARNESS_PACKAGES) {
        expect(readFileSync(join(root, CODEX_HARNESS_DIR, name, "icon.png")), name).toEqual(
          readFileSync(join(ROOT, "assets/icons", `${name}.png`)),
        );
        expect(
          JSON.parse(readFileSync(join(root, CODEX_HARNESS_DIR, name, ".codex-plugin/plugin.json"), "utf8")).logo,
          name,
        ).toBe("./icon.png");
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
