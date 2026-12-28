/**
 * recipe-gate.mjs through its real stdin / stdout contract, one payload shape per harness: the first edit
 * in a folder nobody looked recipes up for is denied once, everything else passes.
 */
import { spawn } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { writeFixture } from "./fixtures.js";

const SCRIPT = resolve(__dirname, "../../../plugins/tea-rags-recipes/scripts/recipe-gate.mjs");
const RECIPES_CONFIG = "collections:\n  recipes:\n    type: recipes\n    include:\n      - recipes/**/*.md\n";

type Harness = "claude" | "codex" | "cursor" | "zcode" | "qwen";
const HARNESSES: Harness[] = ["claude", "codex", "cursor", "zcode", "qwen"];
type Payload = Record<string, unknown>;

interface GateRun {
  status: number | null;
  stdout: string;
  stderr: string;
  denied: boolean;
  reason: string;
}

let base: string;
let root: string;
let state: string;

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "recipe-gate-")));
  root = join(base, "project");
  state = join(base, "state");
  writeFixture(root, ".tea-rags/collections.yml", RECIPES_CONFIG);
  writeFixture(root, "src/app/a.ts", "a");
  writeFixture(root, "src/app/deep/b.ts", "b");
  writeFixture(root, "src/other/c.ts", "c");
});

afterEach(() => {
  chmodSync(base, 0o755);
  rmSync(base, { recursive: true, force: true });
});

async function runGate(harness: string, input: string, env: Record<string, string> = {}): Promise<GateRun> {
  return new Promise((done, fail) => {
    const child = spawn(process.execPath, [SCRIPT, "--harness", harness], {
      cwd: base,
      env: { ...process.env, TEA_RAGS_HOOK_STATE_DIR: state, ...env },
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += String(chunk)));
    child.stderr.on("data", (chunk) => (stderr += String(chunk)));
    child.stdin.on("error", () => undefined);
    child.on("error", fail);
    child.on("close", (status) => {
      let answer: { permission?: string; agent_message?: string; hookSpecificOutput?: Record<string, string> } = {};
      if (stdout.trim()) answer = JSON.parse(stdout) as typeof answer;
      const hook = answer.hookSpecificOutput;
      done({
        status,
        stdout: stdout.trim(),
        stderr,
        denied: status === 2 || answer.permission === "deny" || hook?.permissionDecision === "deny",
        reason: hook?.permissionDecisionReason ?? answer.agent_message ?? stderr,
      });
    });
    child.stdin.end(input);
  });
}

function editPayload(harness: Harness, files: string[], extra: Payload = {}): Payload {
  const session = { session_id: "s1", cwd: root, ...extra };
  if (harness === "codex") {
    const patch = ["*** Begin Patch", ...files.flatMap((f) => [`*** Update File: ${f}`, "@@", "-a", "+b"])];
    return {
      hook_event_name: "PreToolUse",
      tool_name: "apply_patch",
      tool_input: { command: [...patch, "*** End Patch"].join("\n") },
      ...session,
    };
  }
  const tool = harness === "qwen" ? "write_file" : harness === "cursor" ? "Write" : "Edit";
  const event = harness === "cursor" ? "preToolUse" : "PreToolUse";
  return { hook_event_name: event, tool_name: tool, tool_input: { file_path: resolve(root, files[0]) }, ...session };
}

function lookupPayload(harness: Harness, args: Payload, extra: Payload = {}, failed = false): Payload {
  const session = { session_id: "s1", cwd: root, ...extra };
  const input = { project: "p", path: root, intent: "add a thing", ...args };
  const result = { content: [{ type: "text", text: "{}" }], isError: failed };
  if (harness === "cursor") {
    return {
      hook_event_name: "afterMCPExecution",
      mcp_server_name: "tea-rags",
      tool_name: "find_recipe",
      tool_input: JSON.stringify(input),
      result_json: JSON.stringify(result),
      ...session,
    };
  }
  return {
    hook_event_name: "PostToolUse",
    tool_name:
      harness === "codex"
        ? "mcp__tea_rags__find_recipe"
        : harness === "claude"
          ? "mcp__plugin_tea-rags_tea-rags__find_recipe"
          : "mcp__tea-rags__find_recipe",
    tool_input: input,
    tool_response: harness === "qwen" ? { output: JSON.stringify(result) } : result,
    ...session,
  };
}

const edit = async (harness: Harness, file: string | string[], extra?: Payload): Promise<GateRun> =>
  runGate(harness, JSON.stringify(editPayload(harness, [file].flat(), extra)));
const lookup = async (harness: Harness, args: Payload, extra?: Payload, failed?: boolean): Promise<GateRun> =>
  runGate(harness, JSON.stringify(lookupPayload(harness, args, extra, failed)));

/** The event that tells the hook the conversation was compacted or cleared; Cursor has its own for compaction only. */
function contextLossPayload(harness: Harness, source: string, extra: Payload = {}): Payload {
  if (harness === "cursor") {
    return { hook_event_name: "preCompact", conversation_id: "s1", trigger: "auto", workspace_roots: [root], ...extra };
  }
  return { hook_event_name: "SessionStart", source, session_id: "s1", cwd: root, ...extra };
}

const contextLoss = async (harness: Harness, source: string, extra?: Payload): Promise<GateRun> =>
  runGate(harness, JSON.stringify(contextLossPayload(harness, source, extra)));

describe.each(HARNESSES)("recipe-gate --harness %s", (harness) => {
  it("denies the first edit in a folder in the harness's own deny shape, naming the call to make", async () => {
    const run = await edit(harness, "src/app/a.ts");

    expect(run.denied).toBe(true);
    expect(run.reason).toContain("find_recipe(");
    expect(run.reason).toContain('relativePath: "src/app/a.ts"');
    expect(run.reason).toContain(`path: "${root}"`);
    expect(run.reason).toMatch(/intent: "<[^>]*English[^>]*>"/);
    expect(run.reason).toMatch(/intent: "<[^>]*this folder[^>]*not the whole task[^>]*>"/);
    expect(run.reason).toMatch(/repeat the (same )?edit/i);
    if (harness === "codex") {
      expect(run).toMatchObject({ status: 2, stdout: "" });
    } else if (harness === "cursor") {
      expect(run.status).toBe(0);
      expect(JSON.parse(run.stdout)).toEqual({
        permission: "deny",
        user_message: expect.any(String),
        agent_message: run.reason,
      });
    } else {
      expect(run.status).toBe(0);
      expect(JSON.parse(run.stdout)).toEqual({
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision: "deny",
          permissionDecisionReason: run.reason,
        },
      });
    }
  });

  it("asks for every rule that applies, not the nearest one, and for a question where the agent cannot tell", async () => {
    const { reason } = await edit(harness, "src/app/a.ts");

    expect(reason).toMatch(/every row.*keep EVERY rule with a `when` line true/);
    expect(reason).toMatch(/cannot find out, ask the user; then repeat the edit/);
  });

  it("lets the repeated edit through without a call, and denies once per folder", async () => {
    expect((await edit(harness, "src/app/a.ts")).denied).toBe(true);
    const retry = await edit(harness, "src/app/a.ts");

    expect(retry).toMatchObject({
      status: 0,
      denied: false,
      stdout: harness === "cursor" ? '{"permission":"allow"}' : "",
    });
    expect((await edit(harness, "src/app/new.ts")).denied).toBe(false);
    expect((await edit(harness, "src/other/c.ts")).denied).toBe(true);
    expect((await edit(harness, "src/app/deep/b.ts")).denied).toBe(true);
  });

  it("a find_recipe call covers the folder of its file, not one below it and not a sibling", async () => {
    const seen = await lookup(harness, { relativePath: "src/app/a.ts" });

    expect(seen).toMatchObject({ status: 0, denied: false, stdout: harness === "cursor" ? "{}" : "" });
    expect((await edit(harness, "src/app/a.ts")).denied).toBe(false);
    expect((await edit(harness, "src/app/new.ts")).denied).toBe(false);
    expect((await edit(harness, "src/app/deep/b.ts")).denied).toBe(true);
    expect((await edit(harness, "src/other/c.ts")).denied).toBe(true);
  });

  it("a find_recipe call without relativePath, or a failed one, covers nothing", async () => {
    await lookup(harness, {});
    await lookup(harness, { relativePath: "" });
    await lookup(harness, { relativePath: "src/app/a.ts" }, {}, true);

    expect((await edit(harness, "src/app/a.ts")).denied).toBe(true);
  });

  it("keeps a subagent apart from the main agent and from another session", async () => {
    await lookup(harness, { relativePath: "src/app" });

    expect((await edit(harness, "src/app/a.ts", { agent_id: "sub" })).denied).toBe(true);
    expect((await edit(harness, "src/app/a.ts", { session_id: "s2" })).denied).toBe(true);
    expect((await edit(harness, "src/app/a.ts")).denied).toBe(false);
  });

  it("denies exactly one of several simultaneous edits in one folder", async () => {
    const runs = await Promise.all(Array.from({ length: 6 }, async () => edit(harness, "src/app/a.ts")));

    expect(runs.filter((run) => run.denied)).toHaveLength(1);
  });

  it.each([
    ["Markdown", "src/app/notes.md"],
    ["MDX", "src/app/Page.MDX"],
    ["plain text", "src/app/notes.txt"],
    ["a recipe folder file", "recipes/api/helper.ts"],
    ["a git file", ".git/config"],
    ["an installed package", "src/node_modules/x/index.js"],
  ])("never gates %s", async (_label, file) => {
    expect((await edit(harness, file)).denied).toBe(false);
  });

  it("is silent in a project without a recipes collection, and outside any project", async () => {
    writeFixture(base, "loose.ts", "x");
    expect((await edit(harness, join(base, "loose.ts"))).denied).toBe(false);

    writeFixture(root, ".tea-rags/collections.yml", "collections:\n  recipes:\n    type: docs\n    # type: recipes\n");
    expect((await edit(harness, "src/app/a.ts")).denied).toBe(false);
  });

  it("fails open on unreadable input, a missing session id and an unwritable state dir", async () => {
    const allowed = { status: 0, denied: false, stdout: harness === "cursor" ? '{"permission":"allow"}' : "" };
    const payload = editPayload(harness, ["src/app/a.ts"]);
    writeFixture(base, "not-a-dir", "x");

    for (const input of ["", "{not json", "null", "[]", '{"hook_event_name":7}']) {
      expect(await runGate(harness, input), input).toMatchObject(allowed);
    }
    expect(await runGate(harness, JSON.stringify({ ...payload, session_id: undefined }))).toMatchObject(allowed);
    expect(await runGate(harness, JSON.stringify({ ...payload, tool_input: 5 }))).toMatchObject(allowed);
    expect(
      await runGate(harness, JSON.stringify(payload), { TEA_RAGS_HOOK_STATE_DIR: join(base, "not-a-dir/state") }),
    ).toMatchObject(allowed);
  });
});

describe.each(HARNESSES)("recipe-gate --harness %s — after the context is lost", (harness) => {
  const sources = harness === "cursor" ? ["compact"] : ["compact", "clear"];

  it.each(sources)("%s: a looked-up folder and a denied one each ask for a lookup once more", async (source) => {
    await lookup(harness, { relativePath: "src/app/a.ts" });
    expect((await edit(harness, "src/app/a.ts")).denied).toBe(false);
    expect((await edit(harness, "src/other/c.ts")).denied).toBe(true);

    const lost = await contextLoss(harness, source);
    expect(lost).toMatchObject({ status: 0, stdout: harness === "cursor" ? "{}" : "", stderr: "" });

    for (const file of ["src/app/a.ts", "src/other/c.ts"]) {
      expect((await edit(harness, file)).denied, file).toBe(true);
      expect((await edit(harness, file)).denied, file).toBe(false);
    }
  });

  it("keeps the edited and the created files, which the check at the end of the turn reads", async () => {
    await lookup(harness, { relativePath: "src/app" });
    await edit(harness, "src/app/a.ts");
    const markers = (): string[] =>
      readdirSync(state).flatMap((dir) => readdirSync(join(state, dir)).filter((name) => name.startsWith("edited-")));
    const before = markers();
    expect(before).toHaveLength(1);

    await contextLoss(harness, "compact");

    expect(markers()).toEqual(before);
  });

  it("leaves the folders of a subagent and of another session looked up", async () => {
    await lookup(harness, { relativePath: "src/app/a.ts" }, { agent_id: "sub" });
    await lookup(harness, { relativePath: "src/app/a.ts" }, { session_id: "s2" });

    await contextLoss(harness, "compact");

    expect((await edit(harness, "src/app/a.ts", { agent_id: "sub" })).denied).toBe(false);
    expect((await edit(harness, "src/app/a.ts", { session_id: "s2" })).denied).toBe(false);
  });
});

it.each(["startup", "resume"])("recipe-gate — a session start by %s keeps the looked-up folders", async (source) => {
  await lookup("claude", { relativePath: "src/app/a.ts" });

  await contextLoss("claude", source);

  expect((await edit("claude", "src/app/a.ts")).denied).toBe(false);
});

describe("recipe-gate — paths", () => {
  it("covers a directory named by relativePath, a file not written yet, and an extensionless new file", async () => {
    await lookup("claude", { relativePath: "src/app/" });
    await lookup("claude", { relativePath: "src/fresh/new.ts" });
    await lookup("claude", { relativePath: "bin/launcher" });

    expect((await edit("claude", "src/app/a.ts")).denied).toBe(false);
    expect((await edit("claude", "src/fresh/other.ts")).denied).toBe(false);
    expect((await edit("claude", "bin/launcher")).denied).toBe(false);
  });

  it("a lookup of a folder high in the tree leaves the folders below it to their own lookups", async () => {
    await lookup("claude", { relativePath: "src" });

    expect((await edit("claude", "src/top.ts")).denied).toBe(false);
    expect((await edit("claude", "src/app/a.ts")).denied).toBe(true);
    expect((await edit("claude", "src/other/c.ts")).denied).toBe(true);
  });

  it("resolves relativePath from the project root when path or cwd is a folder inside it", async () => {
    await lookup("claude", { path: join(root, "src/other"), relativePath: "src/app/a.ts" });
    await lookup("claude", { path: undefined, relativePath: "src/other/c.ts" }, { cwd: join(root, "src") });

    expect((await edit("claude", "src/app/a.ts")).denied).toBe(false);
    expect((await edit("claude", "src/other/c.ts")).denied).toBe(false);
  });

  it("a relativePath leaving the project covers nothing", async () => {
    await lookup("claude", { relativePath: "../../.." });

    expect((await edit("claude", "src/app/a.ts")).denied).toBe(true);
  });

  it("treats a symlinked root and its real path as one project", async () => {
    const link = join(base, "linked");
    symlinkSync(root, link);
    await lookup("claude", { path: link, relativePath: "src/app/a.ts" });

    expect((await edit("claude", "src/app/new.ts")).denied).toBe(false);
    expect((await edit("claude", join(link, "src/other/new.ts"))).denied).toBe(true);
    expect((await edit("claude", "src/other/c.ts")).denied).toBe(false);
  });

  it("uses the nearest collections.yml above the file", async () => {
    writeFixture(root, "src/app/.tea-rags/collections.yml", "collections: {}\n");

    expect((await edit("claude", "src/app/a.ts")).denied).toBe(false);
    expect((await edit("claude", "src/other/c.ts")).denied).toBe(true);
  });

  it.each([
    ["a quoted type with a trailing comment", 'collections:\n  rules:\n    type: "recipes" # ours\n', true],
    ["a flow mapping", "collections:\n  rules: { type: recipes, include: [x] }\n", true],
    ["CRLF line ends", "collections:\r\n  rules:\r\n    type: recipes\r\n", true],
    ["a longer type name", "collections:\n  rules:\n    type: recipes-old\n", false],
    ["a type outside collections", "other:\n  rules:\n    type: recipes\ncollections: {}\n", false],
  ])("reads %s", async (_label, config, denied) => {
    writeFixture(root, ".tea-rags/collections.yml", config);

    expect((await edit("claude", "src/app/a.ts")).denied).toBe(denied);
  });

  it("reads every edit tool's path field and ignores other tools", async () => {
    const run = async (harness: Harness, tool_name: string, tool_input: Payload, session_id: string) =>
      runGate(harness, JSON.stringify({ hook_event_name: "PreToolUse", tool_name, tool_input, session_id, cwd: root }));
    const file = join(root, "src/app/a.ts");

    expect((await run("claude", "NotebookEdit", { notebook_path: join(root, "nb/a.ipynb") }, "n")).denied).toBe(true);
    expect((await run("claude", "MultiEdit", { file_path: file }, "m")).denied).toBe(true);
    expect((await run("claude", "Write", { file_path: "src/app/a.ts" }, "w")).denied).toBe(true);
    expect((await run("qwen", "edit", { absolute_path: file }, "q")).denied).toBe(true);
    expect((await run("claude", "Read", { file_path: file }, "r")).denied).toBe(false);
  });
});

describe.each(HARNESSES)("recipe-gate --harness %s — the kind of change", (harness) => {
  const answered = async (relativePath: string, appliedMode?: string, args: Payload = {}): Promise<GateRun> => {
    const payload = lookupPayload(harness, { relativePath, ...args });
    const result = {
      content: [
        { type: "text", text: JSON.stringify({ match: "possible", recipes: [], ...(appliedMode && { appliedMode }) }) },
      ],
    };
    if (harness === "cursor") payload.result_json = JSON.stringify(result);
    else payload.tool_response = harness === "qwen" ? { output: JSON.stringify(result) } : result;
    return runGate(harness, JSON.stringify(payload));
  };

  it("the call to make names the kind of the edit", async () => {
    expect((await edit(harness, "src/app/a.ts")).reason).toContain('mode: "edit"');
    if (harness !== "codex") expect((await edit(harness, "src/other/new.ts")).reason).toContain('mode: "create"');
  });

  it("an answer that withheld no rule covers both kinds", async () => {
    await answered("src/app/new.ts", undefined, { mode: "create" });
    expect((await edit(harness, "src/app/a.ts")).denied).toBe(false);
  });

  it("an answer that withheld the rules of the other kind leaves that kind to one more denial", async () => {
    await answered("src/app/new.ts", "create");
    const other = await edit(harness, "src/app/a.ts");
    expect(other.denied).toBe(true);
    expect(other.reason).toContain('mode: "edit"');
    expect(other.reason).toMatch(/new files/);
    expect((await edit(harness, "src/app/a.ts")).denied).toBe(false);

    await answered("src/other/c.ts", "edit");
    expect((await edit(harness, "src/other/c.ts")).denied).toBe(false);
  });

  it("two lookups, one per kind, cover the folder; a folder denied without any lookup is not denied again", async () => {
    await answered("src/app/new.ts", "create");
    await answered("src/app/a.ts", "edit");
    expect((await edit(harness, "src/app/a.ts")).denied).toBe(false);

    expect((await edit(harness, "src/other/c.ts")).denied).toBe(true);
    if (harness !== "codex") expect((await edit(harness, "src/other/new.ts")).denied).toBe(false);
  });
});

describe("recipe-gate — files the agent created", () => {
  const created = (text: string): Payload => ({ content: [{ type: "text", text }] });
  const lookedUpToCreate = async (harness: Harness, relativePath: string): Promise<GateRun> =>
    runGate(
      harness,
      JSON.stringify({
        ...lookupPayload(harness, { relativePath }),
        tool_response: created('{"match":"possible","recipes":[],"appliedMode":"create"}'),
      }),
    );

  it("keeps no state in a project without a recipes collection", async () => {
    writeFixture(root, ".tea-rags/collections.yml", "collections:\n  docs:\n    type: docs\n");
    expect((await edit("claude", "src/app/new.ts")).denied).toBe(false);
    expect(existsSync(state)).toBe(false);
  });

  it("goes on editing a file it created under the create rules", async () => {
    await lookedUpToCreate("claude", "src/app/new.ts");
    expect((await edit("claude", "src/app/new.ts")).denied).toBe(false);
    writeFixture(root, "src/app/new.ts", "n");
    expect((await edit("claude", "src/app/new.ts")).denied).toBe(false);
    expect((await edit("claude", "src/app/a.ts")).denied).toBe(true);
  });

  it("a Codex patch: Add File creates, Update File and Move to edit; both kinds make one denial naming both", async () => {
    const patch = async (...lines: string[]): Promise<GateRun> =>
      runGate(
        "codex",
        JSON.stringify({
          ...editPayload("codex", []),
          tool_input: { command: ["*** Begin Patch", ...lines, "*** End Patch"].join("\n") },
        }),
      );
    const add = "*** Add File: src/app/new.ts";
    const update = "*** Update File: src/app/a.ts";
    const moved = ["*** Update File: src/app/a.ts", "*** Move to: src/app/moved.ts"];

    await lookedUpToCreate("codex", "src/app/new.ts");
    expect((await patch(add, "+n")).denied).toBe(false);
    const both = await patch(
      "*** Add File: src/other/new.ts",
      "+n",
      "*** Update File: src/other/c.ts",
      "@@",
      "-c",
      "+d",
    );
    expect(both.denied).toBe(true);
    expect(both.reason).toContain('mode: "create"');
    expect(both.reason).toContain('mode: "edit"');
    const move = await patch(...moved);
    expect(move.denied).toBe(true);
    expect(move.reason).toContain('mode: "edit"');
    expect((await patch(update, "@@", "-a", "+b")).denied).toBe(false);
  });
});

describe("recipe-gate — Codex patches", () => {
  const patchRun = async (tool_input: unknown, session_id = "s1") =>
    runGate(
      "codex",
      JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "apply_patch", tool_input, session_id, cwd: root }),
    );

  it("denies a patch over several folders once, naming the first uncovered file and the count", async () => {
    await lookup("codex", { relativePath: "src/app/a.ts" });
    const files = ["src/app/a.ts", "README.md", "src/other/c.ts", "lib/x.ts"];
    const first = await edit("codex", files);

    expect(first.denied).toBe(true);
    expect(first.reason).toContain('relativePath: "src/other/c.ts"');
    expect(first.reason).toContain("2 files");
    expect((await edit("codex", files)).denied).toBe(false);
    expect((await edit("codex", "lib/y.ts")).denied).toBe(false);
  });

  it("reads added and moved files, an argv array and the fallback fields; a deletion alone passes", async () => {
    const patch = (...lines: string[]) => ["*** Begin Patch", ...lines, "*** End Patch"].join("\n");

    expect((await patchRun({ command: ["apply_patch", patch("*** Add File: a/new.ts", "+x")] }, "1")).denied).toBe(
      true,
    );
    const moved = patch("*** Update File: notes.md", "*** Move to: a/b.ts");
    expect((await patchRun({ patch: moved }, "2")).reason).toContain('relativePath: "a/b.ts"');
    expect((await patchRun({ input: patch("*** Add File: a/new.ts", "+x") }, "3")).denied).toBe(true);
    expect((await patchRun({ command: patch("*** Delete File: src/app/a.ts") }, "4")).denied).toBe(false);
  });

  it("reads a patch sent through the shell tool; any other shell command passes", async () => {
    const shellRun = async (command: string, tool_name = "Bash") =>
      runGate(
        "codex",
        JSON.stringify({
          hook_event_name: "PreToolUse",
          tool_name,
          tool_input: { command },
          session_id: "s1",
          cwd: root,
        }),
      );
    const heredoc = "apply_patch <<'EOF'\n*** Begin Patch\n*** Add File: a/new.ts\n+x\n*** End Patch\nEOF";

    expect((await shellRun("grep -rn '*** Update File: src/app/a.ts' logs")).denied).toBe(false);
    expect((await shellRun("cat src/app/a.ts")).denied).toBe(false);
    const first = await shellRun(heredoc);
    expect(first).toMatchObject({ status: 2, denied: true });
    expect(first.reason).toContain('relativePath: "a/new.ts"');
    expect((await shellRun(heredoc)).denied).toBe(false);
  });
});

describe("recipe-gate — state", () => {
  it("drops gates idle for a week when a new session starts, and only its own files", async () => {
    await edit("claude", "src/app/a.ts", { session_id: "old" });
    const [old] = readdirSync(state);
    const weekAgo = new Date(Date.now() - 8 * 24 * 3600 * 1000);
    utimesSync(join(state, old), weekAgo, weekAgo);
    mkdirSync(join(state, "reread-claude-old"));
    utimesSync(join(state, "reread-claude-old"), weekAgo, weekAgo);
    await edit("claude", "src/app/a.ts", { session_id: "new" });

    const left = readdirSync(state);
    expect(left).not.toContain(old);
    expect(left).toContain("reread-claude-old");
    expect(left).toHaveLength(2);
  });

  it("stops recording, and gating, past the marker cap of one agent", async () => {
    await edit("claude", "src/app/a.ts");
    const [dir] = readdirSync(state);
    for (let i = 0; i < 1024; i++) writeFixture(state, `${dir}/filler-${i}`, "");
    const before = readdirSync(join(state, dir)).length;

    expect((await edit("claude", "src/other/c.ts")).denied).toBe(false);
    expect(readdirSync(join(state, dir))).toHaveLength(before);
  });
});
