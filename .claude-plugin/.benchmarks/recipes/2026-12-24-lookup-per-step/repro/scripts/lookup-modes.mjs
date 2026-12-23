// Usage: node lookup-modes.mjs <cli.js> <project> <path> <recipes root> <merged.json> <out.json> <intents.json...>
import { spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, resolve } from "node:path";
import { createInterface } from "node:readline";

const [cli, project, path, recipesRoot, mergedFile, outFile, ...sets] = process.argv.slice(2);
const merged = JSON.parse(readFileSync(mergedFile, "utf8"));
const tasks = sets.flatMap((f) => JSON.parse(readFileSync(f, "utf8"))).filter((t) => t.expected && t.path);
const server = spawn(process.execPath, [resolve(cli), "server"], { cwd: path, stdio: ["pipe", "pipe", "ignore"] });
const waiting = new Map();
createInterface({ input: server.stdout }).on("line", (l) => {
  if (!l.startsWith("{")) return;
  const m = JSON.parse(l);
  waiting.get(m.id)?.(m);
  waiting.delete(m.id);
});
let id = 0;
const send = (method, params) =>
  new Promise((r) => {
    waiting.set(++id, r);
    server.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
  });
await send("initialize", {
  protocolVersion: "2025-06-18",
  capabilities: {},
  clientInfo: { name: "bench", version: "0" },
});
server.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
const find = async (intent, relativePath) => {
  const a = await send("tools/call", {
    name: "find_recipe",
    arguments: { project, path, intent, relativePath, mode: "edit", limit: 10 },
  });
  if (a.error || a.result.isError) throw new Error(JSON.stringify(a).slice(0, 400));
  const raw = a.result.content[0].text,
    { recipes } = JSON.parse(raw);
  const files = Array.isArray(recipes)
    ? recipes.map((r) => r.relativePath)
    : (recipes?.rows ?? []).map((r) => r[recipes.columns.indexOf("relativePath")]);
  return { files, chars: raw.length };
};
const folder = (t) => (extname(t.path) ? dirname(t.path) : t.path);
let seed = 42;
const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
const pool = [...tasks];
for (let i = pool.length - 1; i > 0; i--) {
  const j = Math.floor(rnd() * (i + 1));
  [pool[i], pool[j]] = [pool[j], pool[i]];
}
const groups = [];
while (pool.length >= 3) {
  const g = [pool.shift()];
  for (let i = 0; i < pool.length && g.length < 3; ) {
    if (g.every((t) => folder(t) !== folder(pool[i]) && t.expected !== pool[i].expected)) g.push(pool.splice(i, 1)[0]);
    else i++;
  }
  if (g.length < 3) break;
  groups.push(g);
}
if (process.env.TASKS_OUT) writeFileSync(process.env.TASKS_OUT, `${JSON.stringify(groups.slice(0, 10), null, 1)}\n`);
const names = (files) => files.map((f) => basename(f, ".md"));
const rankOf = (files, t) => {
  const right = new Set([t.expected, ...(t.also ?? [])].flatMap((n) => [n, merged[n] ?? n]));
  return names(files).findIndex((n) => right.has(n)) + 1;
};
const size = (f) => {
  const p = resolve(recipesRoot, f);
  return existsSync(p) ? readFileSync(p, "utf8").length : NaN;
};
const rows = [];
let at = 0;
const worker = async () => {
  while (at < groups.length) {
    const i = at++,
      g = groups[i];
    const all = g.map((t) => t.text).join(" ");
    const one = await find(all, g[0].path);
    const whole = [],
      step = [];
    for (const t of g) {
      whole.push(await find(all, t.path));
      step.push(await find(t.text, t.path));
    }
    g.forEach((t, k) =>
      rows.push({
        group: i,
        k,
        expected: t.expected,
        path: t.path,
        one: rankOf(one.files, t),
        whole: rankOf(whole[k].files, t),
        step: rankOf(step[k].files, t),
        oneChars: one.chars,
        wholeChars: whole[k].chars,
        stepChars: step[k].chars,
        bodies: step[k].files.map(size),
      }),
    );
  }
};
await Promise.all(Array.from({ length: 4 }, worker));
server.kill();
writeFileSync(outFile, `${JSON.stringify(rows, null, 1)}\n`);
const pc = (x) => (100 * x).toFixed(1);
for (const m of ["one", "whole", "step"]) {
  const top = (n) => pc(rows.filter((r) => r[m] && r[m] <= n).length / rows.length);
  const full = groups.filter((_, i) => rows.filter((r) => r.group === i).every((r) => r[m])).length;
  console.log(
    m,
    "@1",
    top(1),
    "@3",
    top(3),
    "@5",
    top(5),
    "@10",
    top(10),
    "all three listed",
    `${full}/${groups.length}`,
  );
}
console.log(
  "first step only, one call @10:",
  pc(rows.filter((r) => r.k === 0 && r.one).length / groups.length),
  "later steps:",
  pc(rows.filter((r) => r.k > 0 && r.one).length / (2 * groups.length)),
);
const avg = (f) => Math.round(rows.reduce((s, r) => s + f(r), 0) / rows.length);
const nz = (r) => r.bodies.filter((x) => !Number.isNaN(x)),
  sum = (a) => a.reduce((x, y) => x + y, 0);
console.log(
  "chars per lookup: list",
  avg((r) => r.stepChars),
  "| list + chosen body",
  avg((r) => r.stepChars + (nz(r)[r.step - 1] ?? 0)),
  "| all 10 bodies",
  avg((r) => sum(nz(r))),
  "| top3 bodies",
  avg((r) => sum(nz(r).slice(0, 3))),
  "| top1 body",
  avg((r) => nz(r)[0] ?? 0),
);
console.log(
  "missing sizes",
  rows.reduce((s, r) => s + r.bodies.filter(Number.isNaN).length, 0),
);
