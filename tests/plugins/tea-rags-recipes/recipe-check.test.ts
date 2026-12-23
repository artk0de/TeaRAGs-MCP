/**
 * recipe-check.mjs through its real stdin / stdout contract: when an agent ends its turn, the rules its own edits
 * look like breaking are shown to it once. The verdict is `review_changes`' section `recipeTriggers`, here a stub.
 */
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { writeFixture } from "./fixtures.js";

const SCRIPTS = resolve(__dirname, "../../../plugins/tea-rags-recipes/scripts");
type Harness = "claude" | "codex" | "cursor" | "zcode" | "qwen";
const HARNESSES: Harness[] = ["claude", "codex", "cursor", "zcode", "qwen"];
type Payload = Record<string, unknown>;

interface TriggerRow {
  relativePath: string;
  line: number;
  trigger: string;
  kind: "unchecked" | "unverifiable";
  recipe: string;
  what: string;
  strength: string;
}

let base: string;
let root: string;
let env: Record<string, string>;

const row = (relativePath: string, overrides: Partial<TriggerRow> = {}): TriggerRow => ({
  relativePath,
  line: 7,
  trigger: "fetch(",
  kind: "unchecked",
  recipe: "recipes/http/retry.md",
  what: "Wrap outbound calls in withRetry",
  strength: "must",
  ...overrides,
});

/** The stub answers every `call review_changes` with these rows, and logs its arguments. */
function answerWith(rows: TriggerRow[], shape: "rows" | "table" = "rows"): void {
  const columns = ["relativePath", "line", "trigger", "kind", "recipe", "what", "strength"] as const;
  const table = { columns, rows: rows.map((entry) => columns.map((column) => entry[column])) };
  const section = { built: true, rows: shape === "rows" ? rows : table };
  writeFixture(base, "answer.json", JSON.stringify({ review: { sections: { recipeTriggers: section } } }));
}

const calls = (): string[] =>
  existsSync(join(base, "calls.log")) ? readFileSync(join(base, "calls.log"), "utf8").trim().split("\n") : [];

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "recipe-check-")));
  root = join(base, "project");
  writeFixture(root, ".tea-rags/collections.yml", "collections:\n  recipes:\n    type: recipes\n");
  writeFixture(root, "src/a.ts", "a");
  writeFixture(root, "src/b.ts", "b");
  writeFixture(base, "tea-rags", `#!/bin/sh\necho "$@" >> "${base}/calls.log"\ncat "${base}/answer.json"\n`);
  chmodSync(join(base, "tea-rags"), 0o755);
  env = { TEA_RAGS_HOOK_STATE_DIR: join(base, "state"), TEA_RAGS_BIN: join(base, "tea-rags") };
  answerWith([row("src/a.ts")]);
});

afterEach(() => {
  rmSync(base, { recursive: true, force: true });
});

async function run(
  script: string,
  harness: Harness,
  payload: Payload,
): Promise<{ stdout: string; status: number | null }> {
  return new Promise((done, fail) => {
    const child = spawn(process.execPath, [join(SCRIPTS, script), "--harness", harness], {
      cwd: base,
      env: { ...process.env, ...env },
    });
    let stdout = "";
    child.stdout.on("data", (chunk) => (stdout += String(chunk)));
    child.stdin.on("error", () => undefined);
    child.on("error", fail);
    child.on("close", (status) => {
      done({ stdout: stdout.trim(), status });
    });
    child.stdin.end(JSON.stringify({ session_id: "s1", cwd: root, ...payload }));
  });
}

/** The agent edits a file: denied first by the gate, repeated, so recorded. */
async function edit(harness: Harness, file: string, extra: Payload = {}): Promise<void> {
  const path = join(root, file);
  const patch = ["*** Begin Patch", `*** Update File: ${file}`, "@@", "-a", "+b", "*** End Patch"].join("\n");
  const payload = {
    hook_event_name: harness === "cursor" ? "preToolUse" : "PreToolUse",
    tool_name: { codex: "apply_patch", qwen: "write_file", cursor: "Write", claude: "Edit", zcode: "Edit" }[harness],
    tool_input: harness === "codex" ? { command: patch } : { file_path: path },
    ...extra,
  };
  await run("recipe-gate.mjs", harness, payload);
  await run("recipe-gate.mjs", harness, payload);
}

/** The agent ends its turn; the text it is sent back with, or null when the turn may end. */
async function stop(harness: Harness, extra: Payload = {}): Promise<string | null> {
  const event = harness === "cursor" ? { hook_event_name: "stop", status: "completed" } : { hook_event_name: "Stop" };
  const { stdout, status } = await run("recipe-check.mjs", harness, { ...event, ...extra });
  expect(status).toBe(0);
  if (harness === "cursor") return (JSON.parse(stdout) as { followup_message?: string }).followup_message ?? null;
  if (stdout === "") return null;
  const answer = JSON.parse(stdout) as { decision: string; reason: string };
  expect(answer.decision).toBe("block");
  return answer.reason;
}

describe.each(HARNESSES)("recipe-check --harness %s", (harness) => {
  it("sends the agent back once with the file, the literal and the rule", async () => {
    await edit(harness, "src/a.ts");
    const reason = await stop(harness);
    for (const part of ["src/a.ts:7", "fetch(", "recipes/http/retry.md", "Wrap outbound calls in withRetry"]) {
      expect(reason).toContain(part);
    }
    expect(calls()).toHaveLength(1);
    expect(calls()[0]).toContain('"sections":["recipeTriggers"]');
    expect(calls()[0]).toContain(`"path":"${root}"`);

    await edit(harness, "src/a.ts");
    expect(await stop(harness)).toBeNull();
  });

  it("makes no call for a turn without edits", async () => {
    expect(await stop(harness)).toBeNull();
    await edit(harness, "src/a.ts");
    await stop(harness);
    expect(await stop(harness)).toBeNull();
    expect(calls()).toHaveLength(1);
  });
});

describe("recipe-check — what counts", () => {
  it("shows only rows of files this agent edited, and only those with a missing check", async () => {
    answerWith([row("src/b.ts"), row("src/a.ts", { kind: "unverifiable" })]);
    await edit("claude", "src/a.ts");
    expect(await stop("claude")).toBeNull();
  });

  it("reads the rows as a table too, and shows at most three", async () => {
    answerWith(
      ["one", "two", "three", "four"].map((name) => row("src/a.ts", { recipe: `recipes/${name}.md` })),
      "table",
    );
    await edit("claude", "src/a.ts");
    const reason = (await stop("claude")) ?? "";
    expect(reason.match(/recipes\/\w+\.md/g)).toHaveLength(3);
    expect(reason).toContain("1 more");
  });

  it("a review the agent ran itself settles the edits before it", async () => {
    await edit("claude", "src/a.ts");
    const review = (text: string): Payload => ({
      hook_event_name: "PostToolUse",
      tool_name: "mcp__tea-rags__review_changes",
      tool_input: { path: root },
      tool_response: { content: [{ type: "text", text }] },
    });
    await run("recipe-gate.mjs", "claude", review('{"sections":{"naming":{}}}'));
    await run("recipe-gate.mjs", "claude", review('{"sections":{"recipeTriggers":{"rows":[]}}}'));
    expect(await stop("claude")).toBeNull();
    expect(calls()).toHaveLength(0);

    await edit("claude", "src/a.ts");
    await run("recipe-gate.mjs", "claude", review('{"sections":{"naming":{}}}'));
    expect(await stop("claude")).not.toBeNull();
  });

  it("checks a subagent on its own edits, at its own end", async () => {
    await edit("claude", "src/a.ts", { agent_id: "sub" });
    expect(await stop("claude")).toBeNull();
    expect(await stop("claude", { hook_event_name: "SubagentStop", agent_id: "sub" })).toContain("src/a.ts:7");
  });

  it("stays silent on a Cursor turn that was aborted", async () => {
    await edit("cursor", "src/a.ts");
    expect(await stop("cursor", { status: "aborted" })).toBeNull();
  });
});

describe("recipe-check — fails open", () => {
  it.each([
    ["a missing binary", (): void => void (env.TEA_RAGS_BIN = join(base, "absent"))],
    [
      "an answer that is not JSON",
      (): void => {
        writeFixture(base, "answer.json", "boom");
      },
    ],
    [
      "a review without the section",
      (): void => {
        writeFixture(base, "answer.json", '{"review":{"sections":{}}}');
      },
    ],
    ["no session id", (): void => undefined],
  ])("%s ends the turn", async (name, arrange) => {
    await edit("claude", "src/a.ts");
    arrange();
    expect(await stop("claude", name === "no session id" ? { session_id: undefined } : {})).toBeNull();
  });
});
