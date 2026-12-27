// Answers the cells' tea-rags calls from outside their sandbox: every call runs the CLI of the build under test on a
// linked worktree that holds the same staged change as the cell.
// Usage: bridge.mjs <built checkout> <bench dir> <base commit> <port file> <log>
import { execFile } from "node:child_process";
import { appendFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";

const [ROOT, bench, base, portFile, log] = process.argv.slice(2);
const env = { ...process.env, TEA_RAGS_AUTO_UPDATE: "0" };
const run = (args) =>
  new Promise((ok) =>
    execFile(
      "node",
      [join(ROOT, "build/cli/index.js"), ...args],
      { cwd: ROOT, env, encoding: "utf8", maxBuffer: 1 << 27, timeout: 170000 },
      (e, out, err) => ok(out || (e ? err.slice(-600) : "")),
    ),
  );
// The index holds the reports and keys of earlier rounds under .claude-plugin/.benchmarks: their rows never reach a cell.
const EARLIER_ROUNDS = /\.benchmarks\//;
const names = (v) => typeof v === "string" && EARLIER_ROUNDS.test(v);
const DROP = Symbol("row of an earlier round");
function prune(v) {
  if (Array.isArray(v)) {
    // A list of paths loses the path; a table row (mixed cells) that names such a file is dropped whole, content included.
    if (v.every((x) => typeof x === "string")) return v.filter((x) => !names(x));
    return v.some(names) ? DROP : v.map(prune).filter((x) => x !== DROP);
  }
  if (v === null || typeof v !== "object") return v;
  if (Object.values(v).some(names)) return DROP;
  return Object.fromEntries(
    Object.entries(v)
      .filter(([k]) => !names(k))
      .map(([k, x]) => [k, prune(x)])
      .filter(([, x]) => x !== DROP),
  );
}
function withoutEarlierRounds(text) {
  if (!EARLIER_ROUNDS.test(text)) return text;
  const at = text.startsWith("{") ? 0 : text.indexOf("\n{") + 1;
  try {
    const kept = prune(JSON.parse(text.slice(at)));
    return text.slice(0, at) + JSON.stringify(kept === DROP ? {} : kept);
  } catch {
    return "answer withheld: it names files outside this checkout";
  }
}
const READ = /^(find_|get_|semantic_search|hybrid_search|rank_chunks|trace_path|list_projects|review_changes)/;
async function answer({ op, cwd, kase, name, uri, args }) {
  const mirror = join(bench, "mirror", kase);
  const back = (s) => s.replaceAll(mirror, cwd).replaceAll(ROOT, cwd);
  if (op === "resource") return back(await run(["resource", uri]));
  if (!READ.test(name)) return `${name} is disabled here`;
  if (name === "list_projects") return '{"projects":[{"name":"tea-rags"}]}';
  const a = JSON.parse(JSON.stringify(args ?? {}).replaceAll(cwd, mirror));
  if (!Array.isArray(a.project)) a.project = "tea-rags";
  a.path = mirror;
  if (a.changes) a.changes = { base };
  return back(withoutEarlierRounds(await run(["call", name, JSON.stringify(a)])));
}
const server = createServer(async (req, res) => {
  let body = "";
  for await (const c of req) body += c;
  const q = JSON.parse(body);
  const t = Date.now();
  let text;
  try {
    text = await answer(q);
  } catch (e) {
    text = `STAND-ERROR ${String(e?.stack ?? e).slice(0, 600)}`;
  }
  const row = { ...q, size: text.length, ms: Date.now() - t, leak: /recipes\/2026-12-2|\.benchmarks\//.test(text) };
  if (/^\s*(Error|STAND-ERROR)|"isError":\s*true/.test(text)) row.error = text.slice(0, 300);
  appendFileSync(log, `${JSON.stringify(row)}\n`);
  res.end(JSON.stringify({ text }));
});
server.listen(0, "127.0.0.1", () => writeFileSync(portFile, String(server.address().port)));
