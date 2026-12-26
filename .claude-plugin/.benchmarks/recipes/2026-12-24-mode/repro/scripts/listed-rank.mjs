// Rank of the right recipe in find_recipe's list, over a set of task texts.
// Usage: node listed-rank.mjs <cli.js> <project alias> <project path> <intents.json> <out.json> [merged.json]
// intents.json: [{ text, expected: "<recipe file name>" | null when no recipe fits, also: ["<name>"], path }]
// merged.json:  { "<deleted recipe>": "<recipe that took it over>" }
import { spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { basename, resolve as resolvePath } from "node:path";
import { createInterface } from "node:readline";

const [cli, project, path, intentsFile, outFile, mergedFile] = process.argv.slice(2);
const intents = JSON.parse(readFileSync(intentsFile, "utf8"));
const merged = mergedFile ? JSON.parse(readFileSync(mergedFile, "utf8")) : {};
const server = spawn(process.execPath, [resolvePath(cli), "server"], { cwd: path, stdio: ["pipe", "pipe", "ignore"] });
const waiting = new Map();
createInterface({ input: server.stdout }).on("line", (line) => {
  if (!line.startsWith("{")) return;
  const message = JSON.parse(line);
  waiting.get(message.id)?.(message);
  waiting.delete(message.id);
});
let nextId = 0;
const send = (method, params) =>
  new Promise((resolve) => {
    const id = ++nextId;
    waiting.set(id, resolve);
    server.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
  });

await send("initialize", {
  protocolVersion: "2025-06-18",
  capabilities: {},
  clientInfo: { name: "bench", version: "0" },
});
server.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);

const listedOf = (answer) => {
  const { recipes } = JSON.parse(answer.result.content[0].text);
  if (Array.isArray(recipes)) return recipes.map((row) => row.relativePath);
  const column = recipes?.columns?.indexOf("relativePath") ?? -1;
  return column < 0 ? [] : recipes.rows.map((row) => row[column]);
};

const rows = new Array(intents.length);
let cursor = 0;
const worker = async () => {
  while (cursor < intents.length) {
    const at = cursor++;
    const { text, expected, also = [], path: relativePath } = intents[at];
    const answer = await send("tools/call", {
      name: "find_recipe",
      arguments: { project, path, intent: text, mode: "edit", limit: 10, ...(relativePath ? { relativePath } : {}) },
    });
    if (answer.error || answer.result.isError) throw new Error(JSON.stringify(answer).slice(0, 400));
    const { match } = JSON.parse(answer.result.content[0].text);
    const right = new Set([expected, ...also].filter(Boolean).flatMap((name) => [name, merged[name] ?? name]));
    const listed = listedOf(answer).map((file) => basename(file, ".md"));
    rows[at] = { expected, text, match, listed, rank: listed.findIndex((name) => right.has(name)) + 1 };
  }
};
await Promise.all(Array.from({ length: 4 }, worker));
server.kill();
writeFileSync(outFile, `${JSON.stringify(rows, null, 1)}\n`);

const withRule = rows.filter((row) => row.expected);
const withoutRule = rows.filter((row) => !row.expected);
const count = (from, test) => `${from.filter(test).length}/${from.length}`;
const upTo = (k) => count(withRule, (row) => row.rank > 0 && row.rank <= k);
console.log(
  JSON.stringify({
    project,
    ...Object.fromEntries([1, 3, 5, 7, 10].map((k) => [`top${k}`, upTo(k)])),
    confidentRight: count(withRule, (row) => row.match === "confident" && row.rank === 1),
    confidentWrong: count(withRule, (row) => row.match === "confident" && row.rank !== 1),
    noRuleConfident: count(withoutRule, (row) => row.match === "confident"),
    noRuleListed: count(withoutRule, (row) => row.listed.length > 0),
  }),
);
