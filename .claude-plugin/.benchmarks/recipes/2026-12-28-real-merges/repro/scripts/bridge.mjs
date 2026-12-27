// Real tools for the cells: every call runs the CLI of the arm's build on a linked worktree that holds the same change.
// Usage: bridge.mjs <new checkout> <old checkout> <bench dir> <port file> <log>
import { execFile, execFileSync } from "node:child_process";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";

const [NEW, OLD, bench, portFile, log] = process.argv.slice(2);
const map = JSON.parse(readFileSync(join(bench, "map.json"), "utf8"));
const base = Object.fromEntries(
  Object.entries(map).map(([c, h]) => [
    c,
    execFileSync("git", ["rev-parse", `${h}^1`], { cwd: OLD, encoding: "utf8" }).trim(),
  ]),
);
const run = (root, args) =>
  new Promise((ok) =>
    execFile(
      "node",
      [join(root, "build/cli/index.js"), ...args],
      { cwd: OLD, encoding: "utf8", maxBuffer: 1 << 27, timeout: 170000 },
      (e, out, err) => ok({ status: e ? 1 : 0, stdout: out || (e ? err.slice(-600) : "") }),
    ),
  );
const READ = /^(find_|get_|semantic_search|hybrid_search|rank_chunks|trace_path|list_projects|review_changes)/;
async function answer({ op, cwd, arm, kase, name, args }) {
  const root = arm === "with" ? NEW : OLD,
    mirror = join(bench, "mirror", kase);
  const here = (s) => s.replaceAll(cwd, mirror),
    back = (s) => s.replaceAll(mirror, cwd);
  if (op === "cli") {
    if (!/^(prime|resource|project)$/.test(args[0] ?? "")) return { status: 0, stdout: "" };
    const r = await run(
      root,
      args.map((a) => (a.startsWith(cwd) ? OLD : a)),
    );
    return { ...r, stdout: r.stdout.replaceAll(OLD, cwd) };
  }
  if (!READ.test(name)) return { text: `${name} is disabled here` };
  if (name === "list_projects") return { text: '{"projects":[{"name":"tea-rags"}]}' };
  const a = JSON.parse(here(JSON.stringify({ ...args })));
  delete a.collection_name;
  if (!Array.isArray(a.project)) a.project = "tea-rags";
  a.path = mirror;
  if (a.changes) a.changes = { base: base[kase] };
  return { text: back((await run(root, ["call", name, JSON.stringify(a)])).stdout) };
}
createServer(async (req, res) => {
  let body = "";
  for await (const c of req) body += c;
  const q = JSON.parse(body),
    t = Date.now();
  let a;
  try {
    a = await answer(q);
  } catch (e) {
    a = { text: String(e?.stack ?? e).slice(0, 600), status: 1, stdout: "" };
  }
  const s = JSON.stringify(a);
  appendFileSync(
    log,
    `${JSON.stringify({ ...q, cwd: undefined, size: s.length, ms: Date.now() - t, leak: /2026-12-2[78]-(on-review|review-)/.test(s) })}\n`,
  );
  res.end(s);
}).listen(0, "127.0.0.1", function () {
  writeFileSync(portFile, String(this.address().port));
});
