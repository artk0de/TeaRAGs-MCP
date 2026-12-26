// Compares ways to list every mandatory component-wide rule (bd tea-rags-mcp-hyp8y.11).
// The score is the build's own; no server, no index, no agent. From the repository root, after a build:
//   node <this file> [when|whenOld]
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = process.cwd();
const DATA = fileURLToPath(new URL("../data/", import.meta.url));
const CACHE = resolve(process.env.CLAUDE_JOB_DIR ?? homedir(), "tmp/recipe-vectors.json");
const wording = process.argv[2] ?? "when";
const LIMIT = 10;
const MODEL = "onnx-community/granite-embedding-english-r2-ONNX";

const { cosine, recipeScore } = await import(`${ROOT}/build/core/primitives/math/index.js`);
const { env, pipeline } = await import(`${ROOT}/node_modules/@huggingface/transformers/dist/transformers.node.mjs`);
env.allowRemoteModels = false;
env.localModelPath = `${homedir()}/.tea-rags/models/`;
const cache = existsSync(CACHE) ? JSON.parse(readFileSync(CACHE, "utf8")) : {};
const extractor = await pipeline("feature-extraction", MODEL, { dtype: "fp16", device: "cpu" });
const vectorOf = async (text) =>
  (cache[text] ??= Array.from((await extractor(text, { pooling: "cls", normalize: true })).data, (x) => +x.toFixed(6)));

const read = (name) => JSON.parse(readFileSync(`${DATA}${name}.json`, "utf8"));
const rules = [];
for (const rule of read("rules")) {
  const when = (rule.wide && rule[wording]) || rule.when;
  const lines = [];
  for (const line of when) lines.push(await vectorOf(line));
  rules.push({ ...rule, lines, document: await vectorOf([...when, rule.what].join("\n")) });
}
const tasks = read("tasks");

const top = async (layer, query, limit = LIMIT) => {
  const vector = await vectorOf(query);
  return rules
    .filter((rule) => rule.layer === layer)
    .map((rule) => ({ rule, score: recipeScore(cosine(vector, rule.document), vector, rule.lines) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map(({ rule }) => rule);
};
const topOfEach = async (layer, queries) => {
  const lists = [];
  for (const query of queries) lists.push(await top(layer, query));
  return [...new Set(lists.flat())];
};

/** What a server can say about the change without the agent: the folder's noun, a new file or an existing one. */
function serverCircumstance({ path, kind }) {
  const parts = dirname(path).split("/");
  const noun = (parts[1] === "javascript" ? parts[2] : parts[1]).replace(/s$/, "");
  return kind === "create" ? `a new ${noun} is created` : `an existing ${noun} is changed or extended`;
}

const lookups = Object.fromEntries(
  ["today", "named", "listed"]
    .filter((name) => existsSync(`${DATA}lookups-${name}.json`))
    .map((name) => [name, new Map(read(`lookups-${name}`).map(({ id, intent }) => [id, [intent].flat()]))]),
);
const wideOf = (layer) => rules.filter((rule) => rule.layer === layer && rule.wide);
const approaches = {
  "today: one intent, 10": ({ layer, id }) => topOfEach(layer, lookups.today.get(id)),
  "one intent, 15": ({ layer, id }) => top(layer, lookups.today.get(id)[0], 15),
  "one intent naming component and kind, 10": ({ layer, id }) => topOfEach(layer, lookups.named.get(id)),
  "intent list, 10 each": ({ layer, id }) => topOfEach(layer, lookups.listed.get(id)),
  "one intent + server circumstance": (task) =>
    topOfEach(task.layer, [...lookups.today.get(task.id), serverCircumstance(task)]),
  "intent list + server circumstance": (task) =>
    topOfEach(task.layer, [...lookups.listed.get(task.id), serverCircumstance(task)]),
  "field: always listed, + 10": async ({ layer, id }) => [
    ...new Set([...wideOf(layer), ...(await topOfEach(layer, lookups.today.get(id)))]),
  ],
};

const percent = (part, whole) => `${((100 * part) / whole).toFixed(0)}%`.padStart(4);
console.log(`wording ${wording}: ${rules.length} rules, ${tasks.length} tasks`);
for (const [name, list] of Object.entries(approaches)) {
  const kinds = {};
  const missed = {};
  const rows = [];
  let complete = 0;
  let recall = 0;
  for (const task of tasks) {
    const listed = await list(task);
    const mandatory = wideOf(task.layer).filter((rule) => rule.kinds.includes(task.kind));
    const lost = mandatory.filter((rule) => !listed.includes(rule));
    for (const { id } of lost) missed[id] = (missed[id] ?? 0) + 1;
    recall += mandatory.length ? 1 - lost.length / mandatory.length : 1;
    rows.push(listed.length);
    const kind = (kinds[task.kind] ??= [0, 0]);
    kind[1]++;
    if (lost.length === 0) {
      complete++;
      kind[0]++;
    }
  }
  rows.sort((a, b) => a - b);
  const byKind = Object.entries(kinds).map(([kind, [hit, all]]) => `${kind} ${hit}/${all}`);
  const mean = (rows.reduce((sum, count) => sum + count, 0) / rows.length).toFixed(1);
  console.log(
    `${name.padEnd(42)} complete ${percent(complete, tasks.length)} recall ${percent(recall, tasks.length)}`,
    `rows ${mean} p95 ${rows[Math.floor(rows.length * 0.95)]} | ${byKind.join(" ")}`,
  );
  if (process.argv.includes("--missed")) console.log("   ", JSON.stringify(missed));
}
writeFileSync(CACHE, JSON.stringify(cache));
