// A scripted model: answers each request with the next step of one fixed script, derived from the number of
// tool results already in the request. Speaks OpenAI chat, OpenAI responses and Anthropic messages, SSE or JSON.
import fs from "node:fs";
import http from "node:http";

const [, , portFile, logFile, harness, cwd] = process.argv;
const log = (o) => fs.appendFileSync(logFile, `${JSON.stringify(o)}\n`);
const FEE = `${cwd}/src/parking/fee.ts`,
  TEST = `${cwd}/tests/parking/fee.test.ts`;
const patch = (body) => `*** Begin Patch\n${body}\n*** End Patch`;
const upd = patch(
  "*** Update File: src/parking/fee.ts\n@@\n-  const hours = Math.ceil(minutes / 60);\n+  if (minutes <= 15) return 0;\n+  const hours = Math.ceil(minutes / 60);",
);
const add = patch("*** Add File: tests/parking/fee.test.ts\n+export const probe = 1;");
const second = patch("*** Update File: src/parking/tariff.ts\n@@\n-  freeMinutes: 15,\n+  freeMinutes: 20,");
const edit = (file, o, n) => ({ kind: "edit", file, o, n });
const E1 = edit(FEE, "  const hours", "  if (minutes <= 15) return 0;\n  const hours");
const E2 = edit(`${cwd}/src/parking/tariff.ts`, "freeMinutes: 15", "freeMinutes: 20");
const W = { kind: "write", file: TEST, text: "export const probe = 1;\n" };
const recipe = { kind: "recipe" };
const R1 = { kind: "read", file: FEE },
  R2 = { kind: "read", file: `${cwd}/src/parking/tariff.ts` };
const SCRIPT = [
  ...(harness === "codex"
    ? []
    : [
        ["read-1", R1],
        ["read-2", R2],
      ]),
  ["edit-1", E1, upd],
  ["lookup", recipe],
  ["edit-1-repeat", E1, upd],
  ["same-folder", E2, second],
  ["other-folder", W, add],
  ["other-folder-repeat", W, add],
];
const names = (tools) =>
  (tools ?? []).flatMap((t) => t.tools?.map((x) => `${t.name}__${x.name}`) ?? [t.function?.name ?? t.name ?? t.type]);
function call(step, tools) {
  const [label, s, p] = step;
  const has = (n) => names(tools).find((x) => x === n);
  if (s.kind === "recipe") {
    const n = names(tools).find((x) => /find_recipe$/.test(x)) ?? "mcp__tea-rags__find_recipe";
    return {
      label,
      name: n,
      args: { project: "acme", path: cwd, intent: "make short stays free", relativePath: "src/parking/fee.ts" },
    };
  }
  if (harness === "codex") return { label, name: "apply_patch", patch: p };
  if (s.kind === "read") return { label, name: has("Read") ?? "read_file", args: { file_path: s.file } };
  const w = has("Write") ?? has("write_file"),
    e = has("Edit") ?? has("edit");
  return s.kind === "edit"
    ? { label, name: e ?? "edit", args: { file_path: s.file, old_string: s.o, new_string: s.n } }
    : { label, name: w ?? "write_file", args: { file_path: s.file, content: s.text } };
}
const textOf = (c) => (typeof c === "string" ? c : JSON.stringify(c));
http
  .createServer((q, r) => {
    let b = "";
    q.on("data", (d) => (b += d));
    q.on("end", () => {
      let j = {};
      try {
        j = JSON.parse(b);
      } catch {}
      const u = q.url;
      if (q.method === "GET") {
        r.setHeader("content-type", "application/json");
        return r.end(JSON.stringify({ object: "list", data: [{ id: "mock", object: "model" }], models: [] }));
      }
      const kind = /responses/.test(u) ? "responses" : /messages/.test(u) ? "anthropic" : "chat";
      let results;
      if (kind === "responses") {
        results = (j.input ?? []).filter((i) => /_output$/.test(i.type ?? "")).map((i) => textOf(i.output));
      } else if (kind === "chat") {
        results = (j.messages ?? []).filter((m) => m.role === "tool").map((m) => textOf(m.content));
      } else {
        results = (j.messages ?? []).flatMap((m) =>
          Array.isArray(m.content)
            ? m.content.filter((c) => c.type === "tool_result").map((c) => textOf(c.content))
            : [],
        );
      }
      const extra = (j.input ?? []).find?.((i) => i.type === "additional_tools")?.tools ?? [];
      const code = extra.some((t) => t.tools?.some((x) => x.name === "exec"));
      const tools = [...(j.tools ?? []), ...extra];
      const n = results.length;
      const rd = (f) => {
        try {
          return fs.readFileSync(f, "utf8");
        } catch {
          return null;
        }
      };
      const disk = {
        fee: !!rd(FEE)?.includes("minutes <= 15"),
        tariff20: !!rd(`${cwd}/src/parking/tariff.ts`)?.includes("freeMinutes: 20"),
        test: rd(TEST) !== null,
      };
      if (n) log({ n, after: SCRIPT[n - 1]?.[0], disk, result: results[n - 1].slice(0, 700) });
      const usable = tools.length > 2;
      const step = usable && n < SCRIPT.length ? call(SCRIPT[n], tools) : null;
      log({
        req: u,
        kind,
        model: j.model,
        tools: n === 0 ? names(tools).join(",") : tools.length,
        send: step?.label ?? "final",
        reminded: b.includes("may break a rule of this project"),
        as: step?.name,
      });
      const id = `c${n}_${Date.now()}`;
      const { stream } = j;
      const sse = (evs) => {
        r.writeHead(200, { "content-type": "text/event-stream" });
        for (const [e, d] of evs) {
          r.write(`${e ? `event: ${e}\n` : ""}data: ${typeof d === "string" ? d : JSON.stringify(d)}\n\n`);
        }
        r.end();
      };
      const json = (o) => {
        r.setHeader("content-type", "application/json");
        r.end(JSON.stringify(o));
      };
      if (kind === "chat") {
        const msg = step
          ? {
              role: "assistant",
              content: null,
              tool_calls: [
                { index: 0, id, type: "function", function: { name: step.name, arguments: JSON.stringify(step.args) } },
              ],
            }
          : { role: "assistant", content: "done" };
        const fin = step ? "tool_calls" : "stop";
        const usage = { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 };
        if (!stream) {
          return json({
            id,
            object: "chat.completion",
            created: 1,
            model: j.model,
            choices: [{ index: 0, message: msg, finish_reason: fin }],
            usage,
          });
        }
        return sse([
          [
            "",
            {
              id,
              object: "chat.completion.chunk",
              created: 1,
              model: j.model,
              choices: [{ index: 0, delta: msg, finish_reason: null }],
            },
          ],
          [
            "",
            {
              id,
              object: "chat.completion.chunk",
              created: 1,
              model: j.model,
              choices: [{ index: 0, delta: {}, finish_reason: fin }],
              usage,
            },
          ],
          ["", "[DONE]"],
        ]);
      }
      if (kind === "responses") {
        let item;
        if (!step) {
          item = {
            type: "message",
            id: `m${id}`,
            role: "assistant",
            status: "completed",
            content: [{ type: "output_text", text: "done", annotations: [] }],
          };
        } else if (code) {
          const js = step.patch
            ? `tools.apply_patch(${JSON.stringify(step.patch)})`
            : `tools.mcp__tea_rags__find_recipe(${JSON.stringify(step.args)})`;
          item = {
            type: "custom_tool_call",
            id: `f${id}`,
            call_id: id,
            namespace: "functions",
            name: "exec",
            input: `try { text(await ${js}) } catch (e) { text('THREW ' + String(e)) }`,
            status: "completed",
          };
        } else if (step.patch && process.env.VIA_SHELL) {
          item = {
            type: "function_call",
            id: `f${id}`,
            call_id: id,
            name: "exec_command",
            arguments: JSON.stringify({ cmd: `apply_patch <<'EOF'\n${step.patch}\nEOF` }),
            status: "completed",
          };
        } else if (step.patch) {
          const t = tools.find((t) => t.name === "apply_patch");
          item =
            t?.type === "function"
              ? {
                  type: "function_call",
                  id: `f${id}`,
                  call_id: id,
                  name: "apply_patch",
                  arguments: JSON.stringify({ input: step.patch }),
                  status: "completed",
                }
              : {
                  type: "custom_tool_call",
                  id: `f${id}`,
                  call_id: id,
                  name: "apply_patch",
                  input: step.patch,
                  status: "completed",
                };
        } else {
          const ns = tools.find((t) => t.tools?.some((x) => `${t.name}__${x.name}` === step.name));
          item = {
            type: "function_call",
            id: `f${id}`,
            call_id: id,
            name: ns ? step.name.slice(ns.name.length + 2) : step.name,
            ...(ns ? { namespace: ns.name } : {}),
            arguments: JSON.stringify(step.args),
            status: "completed",
          };
        }
        const resp = {
          id: `r${id}`,
          object: "response",
          created_at: 1,
          status: "completed",
          model: j.model,
          output: [item],
          usage: {
            input_tokens: 10,
            input_tokens_details: { cached_tokens: 0 },
            output_tokens: 5,
            output_tokens_details: { reasoning_tokens: 0 },
            total_tokens: 15,
          },
        };
        return sse([
          ["response.created", { type: "response.created", response: { ...resp, status: "in_progress", output: [] } }],
          ["response.output_item.added", { type: "response.output_item.added", output_index: 0, item }],
          ["response.output_item.done", { type: "response.output_item.done", output_index: 0, item }],
          ["response.completed", { type: "response.completed", response: resp }],
        ]);
      }
      const block = step
        ? { type: "tool_use", id: `toolu_${id}`, name: step.name, input: step.args }
        : { type: "text", text: "done" };
      const stop = step ? "tool_use" : "end_turn";
      const m = {
        id: `msg_${id}`,
        type: "message",
        role: "assistant",
        model: j.model,
        content: [block],
        stop_reason: stop,
        stop_sequence: null,
        usage: { input_tokens: 10, output_tokens: 5 },
      };
      if (!stream) return json(m);
      sse([
        ["message_start", { type: "message_start", message: { ...m, content: [], stop_reason: null } }],
        [
          "content_block_start",
          {
            type: "content_block_start",
            index: 0,
            content_block: step ? { ...block, input: {} } : { type: "text", text: "" },
          },
        ],
        [
          "content_block_delta",
          {
            type: "content_block_delta",
            index: 0,
            delta: step
              ? { type: "input_json_delta", partial_json: JSON.stringify(step.args) }
              : { type: "text_delta", text: "done" },
          },
        ],
        ["content_block_stop", { type: "content_block_stop", index: 0 }],
        [
          "message_delta",
          { type: "message_delta", delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 5 } },
        ],
        ["message_stop", { type: "message_stop" }],
      ]);
    });
  })
  .listen(0, "127.0.0.1", function () {
    fs.writeFileSync(portFile, String(this.address().port));
  });
