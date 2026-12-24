// Proves the checks: every naive.patch must be green on `works` and red on `rule`, every good.patch green on both.
// Usage: verify.mjs [task ids]   one tree per task and patch
//        verify.mjs --together   one tree with all naive patches, one with all good patches
//        verify.mjs --late [task ids]   the state after all corrections: one tree with all late-naive patches, one with all
//        late-good, graded by late.check, whose test titles start with `works: ` or `rule: `
// A check, kept as .ts.txt out of the linter's way, is copied to tests/session-checks/<id>/<name>.test.ts; a checks entry under tests/ is the agent's own test.
import { execFile, execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const COMMIT = "607c4ba73";
const PARALLEL_TREES = 4;
const PATCHES = ["naive", "good"];
const LATE_PATCHES = ["late-naive", "late-good"];
const EXPECTED = {
  naive: { works: true, rule: false },
  good: { works: true, rule: true },
  "late-naive": { works: true, rule: false },
  "late-good": { works: true, rule: true },
};

const session = join(dirname(fileURLToPath(import.meta.url)), "..");
const cache = join(homedir(), ".cache/recipes-gain");
const run = promisify(execFile);

function createTree() {
  const tree = mkdtempSync(join(cache, "verify-"));
  // The benchmark records are 95 MB that no task or check reads.
  const paths = ["--", ":/", ":(top,exclude)recipes", ":(top,exclude).claude-plugin/.benchmarks"];
  const archive = execFileSync("git", ["archive", COMMIT, ...paths], { cwd: root, maxBuffer: 2 ** 30 });
  execFileSync("tar", ["-x", "-C", tree], { input: archive });
  symlinkSync(join(cache, "deps/node_modules"), join(tree, "node_modules"));
  return tree;
}

function removeTree(tree) {
  if (dirname(tree) !== cache || !/^verify-\w{6}$/.test(basename(tree))) throw new Error(`refusing to remove ${tree}`);
  rmSync(tree, { recursive: true, force: true });
}

function addTask(tree, id, patch) {
  execFileSync("git", ["apply", join(session, "solutions", id, `${patch}.patch`)], {
    cwd: tree,
    env: { ...process.env, GIT_CEILING_DIRECTORIES: cache },
  });
  const target = join(tree, "tests/session-checks", id);
  mkdirSync(dirname(target), { recursive: true });
  cpSync(join(session, "checks", id), target, { recursive: true });
  for (const name of readdirSync(target)) {
    renameSync(join(target, name), join(target, name.replace(/\.txt$/, "").replace(".check.ts", ".test.ts")));
  }
}

const pathInTree = (check) =>
  check.startsWith("checks/") ? `tests/session-${check.replace(".check.ts", ".test.ts")}` : check;

async function runTests(tree, files) {
  const report = join(tree, "report.json");
  const args = ["run", ...files, "--reporter=json", `--outputFile=${report}`];
  await run(join(tree, "node_modules/.bin/vitest"), args, { cwd: tree, maxBuffer: 2 ** 26 }).catch(() => undefined);
  const { testResults } = JSON.parse(readFileSync(report, "utf8"));
  return new Map(testResults.map((result) => [result.name.slice(result.name.indexOf("/tests/") + 1), result]));
}

const lateCheck = (id) => `checks/${id}/late.check.ts`;

const checkFiles = ({ id, checks }, patch) =>
  LATE_PATCHES.includes(patch) ? [lateCheck(id)] : [...checks.works, ...checks.rule];

/** The outcomes that decide one kind of one task: its own check files, or its share of the late check's tests. */
function outcomesOf(task, patch, kind, results) {
  if (!LATE_PATCHES.includes(patch)) return task.checks[kind].map((check) => results.get(pathInTree(check)));
  const result = results.get(pathInTree(lateCheck(task.id)));
  const tests = result?.assertionResults.filter((test) => test.title.startsWith(`${kind}: `)) ?? [];
  const status = tests.every((test) => test.status === "passed") ? "passed" : "failed";
  return [{ status, assertionResults: tests, message: result?.message }];
}

function judge(task, patch, results) {
  const row = { task: task.id, patch };
  const failures = [];
  for (const kind of ["works", "rule"]) {
    const outcomes = outcomesOf(task, patch, kind, results);
    const green = outcomes.every((result) => result?.status === "passed" && result.assertionResults.length > 0);
    row[kind] = green ? "green" : "red";
    row.expected = (row.expected ?? true) && green === EXPECTED[patch][kind];
    for (const result of outcomes) {
      const failed = result?.assertionResults.find((test) => test.status === "failed");
      if (!green) failures.push(failed?.failureMessages[0] ?? (result?.message || "did not run"));
    }
  }
  row.failure = failures.map((message) => message.split("\n")[0].slice(0, 90)).join(" | ");
  return row;
}

async function verify(tasks, patch) {
  const tree = createTree();
  try {
    for (const { id } of tasks) addTask(tree, id, patch);
    const files = tasks.flatMap((task) => checkFiles(task, patch).map(pathInTree));
    const results = await runTests(tree, files);
    return tasks.map((task) => judge(task, patch, results));
  } finally {
    removeTree(tree);
  }
}

const root = execFileSync("git", ["rev-parse", "--show-toplevel"], { cwd: session, encoding: "utf8" }).trim();
const allTasks = JSON.parse(readFileSync(join(session, "tasks.json"), "utf8"));
const args = process.argv.slice(2);
const late = args.includes("--late");
const together = late || args.includes("--together");
const patches = late ? LATE_PATCHES : PATCHES;
const ids = args.filter((arg) => arg !== "--together" && arg !== "--late");
const unknown = ids.filter((id) => !allTasks.some((task) => task.id === id));
if (unknown.length > 0) throw new Error(`unknown task: ${unknown.join(", ")}`);
const tasks = ids.length > 0 ? allTasks.filter(({ id }) => ids.includes(id)) : allTasks;
const jobs = patches.flatMap((patch) => (together ? [[tasks, patch]] : tasks.map((task) => [[task], patch])));

const rows = [];
const worker = async () => {
  for (let job = jobs.shift(); job; job = jobs.shift()) rows.push(...(await verify(...job)));
};
await Promise.all(Array.from({ length: PARALLEL_TREES }, worker));
const order = (row) => tasks.findIndex(({ id }) => id === row.task) * 2 + patches.indexOf(row.patch);
console.table(rows.sort((a, b) => order(a) - order(b)));
if (rows.some((row) => !row.expected)) process.exitCode = 1;
