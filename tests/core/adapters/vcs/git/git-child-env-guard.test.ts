/**
 * Every git child tea-rags spawns runs under the git child env contract (bd
 * tea-rags-mcp-s5kpv): `buildGitChildProcessEnv` from `adapters/vcs/git/git-executable.ts`
 * turns git's OPTIONAL locks off, so no read in the user's tree takes
 * `index.lock`. A spawn site that forgets it reintroduces the stale-lock bug
 * silently — nothing else fails — so this guard reads the source.
 *
 * It parses `src/` with the TypeScript compiler, so formatting cannot fool it.
 * A git spawn is a call whose COMMAND argument is `resolveGitExecutable()` (or
 * a local bound to it): the one way tea-rags names the git binary. Such a call
 * passes, when either
 *  - its options literal carries `env: buildGitChildProcessEnv(...)`, or
 *  - its callee is one of the git spawn helpers below, which apply the
 *    contract themselves — and the guard checks that they do.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

import ts from "typescript";
import { describe, expect, it } from "vitest";

const ROOT = join(import.meta.dirname, "..", "..", "..", "..", "..");
const SRC = join(ROOT, "src");

const GIT_EXECUTABLE_RESOLVER = "resolveGitExecutable";
const GIT_CHILD_ENV_BUILDER = "buildGitChildProcessEnv";

/** Helper → file declaring it. Each spawns ONLY git and applies the env contract inside. */
const GIT_SPAWN_HELPERS: Readonly<Record<string, string>> = {
  execWithStallGuard: "src/core/adapters/vcs/git/git-cli/stall-guard-exec.ts",
  execFileAsync: "src/core/adapters/vcs/git/git-cli/exec.ts",
};

/** The node:child_process primitives a helper may wrap. */
const CHILD_PROCESS_PRIMITIVES = new Set(["spawn", "execFile", "execFileSync", "spawnSync"]);

function listSourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return listSourceFiles(path);
    return entry.name.endsWith(".ts") && !entry.name.endsWith(".d.ts") ? [path] : [];
  });
}

function parse(path: string): ts.SourceFile {
  return ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.Latest, true);
}

function walk(node: ts.Node, visit: (node: ts.Node) => void): void {
  visit(node);
  node.forEachChild((child) => {
    walk(child, visit);
  });
}

function calleeName(call: ts.CallExpression): string {
  const callee = call.expression;
  if (ts.isIdentifier(callee)) return callee.text;
  if (ts.isPropertyAccessExpression(callee)) return callee.name.text;
  return callee.getText();
}

function isCallTo(node: ts.Node | undefined, name: string): boolean {
  return node !== undefined && ts.isCallExpression(node) && calleeName(node) === name;
}

/** True iff some object-literal argument carries `env: buildGitChildProcessEnv(...)`. */
function passesGitChildEnv(call: ts.CallExpression): boolean {
  return call.arguments.some(
    (arg) =>
      ts.isObjectLiteralExpression(arg) &&
      arg.properties.some(
        (prop) =>
          ts.isPropertyAssignment(prop) &&
          prop.name.getText() === "env" &&
          isCallTo(prop.initializer, GIT_CHILD_ENV_BUILDER),
      ),
  );
}

interface GitSpawnSite {
  location: string;
  callee: string;
  ok: boolean;
}

function findGitSpawnSites(sourceFile: ts.SourceFile): GitSpawnSite[] {
  const gitLocals = new Set<string>();
  walk(sourceFile, (node) => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      isCallTo(node.initializer, GIT_EXECUTABLE_RESOLVER)
    ) {
      gitLocals.add(node.name.text);
    }
  });
  const sites: GitSpawnSite[] = [];
  walk(sourceFile, (node) => {
    if (!ts.isCallExpression(node)) return;
    const command = node.arguments[0];
    const namesGit =
      isCallTo(command, GIT_EXECUTABLE_RESOLVER) ||
      (command !== undefined && ts.isIdentifier(command) && gitLocals.has(command.text));
    if (!namesGit) return;
    const callee = calleeName(node);
    const { line } = sourceFile.getLineAndCharacterOfPosition(node.getStart());
    sites.push({
      location: `${relative(ROOT, sourceFile.fileName)}:${String(line + 1)}`,
      callee,
      ok: callee in GIT_SPAWN_HELPERS || passesGitChildEnv(node),
    });
  });
  return sites;
}

describe("git child env guard (bd tea-rags-mcp-s5kpv)", () => {
  const sites = listSourceFiles(SRC).flatMap((path) => findGitSpawnSites(parse(path)));

  it("finds the git spawn sites (the scan is not vacuous)", () => {
    expect(sites.length).toBeGreaterThanOrEqual(10);
  });

  it("every git spawn runs under buildGitChildProcessEnv", () => {
    const offenders = sites.filter((site) => !site.ok).map((site) => `${site.location} (${site.callee})`);
    expect(offenders).toEqual([]);
  });

  it.each(Object.entries(GIT_SPAWN_HELPERS))("helper %s applies the env contract to its child", (helper, file) => {
    const sourceFile = parse(join(ROOT, file));
    let declaration: ts.FunctionDeclaration | undefined;
    walk(sourceFile, (node) => {
      if (ts.isFunctionDeclaration(node) && node.name?.text === helper) declaration = node;
    });
    expect(declaration, `${helper} is declared in ${file}`).toBeDefined();

    const spawns: ts.CallExpression[] = [];
    walk(declaration as ts.Node, (node) => {
      if (ts.isCallExpression(node) && CHILD_PROCESS_PRIMITIVES.has(calleeName(node))) spawns.push(node);
    });
    expect(spawns.length).toBeGreaterThan(0);
    expect(spawns.every(passesGitChildEnv)).toBe(true);
  });
});

/**
 * The guard above recognises a spawn by `resolveGitExecutable()`, so one that
 * names git by a literal is invisible to it (bd tea-rags-mcp-2y9wk) — and runs
 * neither the chosen binary nor the env contract. Such a literal is therefore
 * an offence in itself, given straight to a spawn or through a constant.
 */
const COMMAND_RUNNERS: ReadonlySet<string> = new Set([
  ...CHILD_PROCESS_PRIMITIVES,
  ...Object.keys(GIT_SPAWN_HELPERS),
  "exec",
  "execSync",
  "fork",
]);

/** `git`, a path ending in it, or a shell line starting with either. */
const GIT_COMMAND_LITERAL = /^(?:\S*\/)?git(?:\s|$)/;

function isGitCommandLiteral(node: ts.Node | undefined): boolean {
  if (node === undefined) return false;
  if (ts.isStringLiteralLike(node)) return GIT_COMMAND_LITERAL.test(node.text);
  return ts.isTemplateExpression(node) && GIT_COMMAND_LITERAL.test(node.head.text);
}

function findLiteralGitSpawnSites(sourceFile: ts.SourceFile): string[] {
  const literalLocals = new Set<string>();
  walk(sourceFile, (node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && isGitCommandLiteral(node.initializer)) {
      literalLocals.add(node.name.text);
    }
  });
  const locations: string[] = [];
  walk(sourceFile, (node) => {
    if (!ts.isCallExpression(node) || !COMMAND_RUNNERS.has(calleeName(node))) return;
    const command = node.arguments[0];
    const named = command !== undefined && ts.isIdentifier(command) && literalLocals.has(command.text);
    if (!named && !isGitCommandLiteral(command)) return;
    const { line } = sourceFile.getLineAndCharacterOfPosition(node.getStart());
    locations.push(`${relative(ROOT, sourceFile.fileName)}:${String(line + 1)}`);
  });
  return locations;
}

describe("literal git command guard (bd tea-rags-mcp-2y9wk)", () => {
  it.each([
    ["a literal", 'execFileSync("git", ["status"])', 1],
    ["a path to git", 'spawn("/usr/bin/git", ["status"])', 1],
    ["a constant", 'const GIT = "git"; spawnSync(GIT, ["status"])', 1],
    ["a shell line", `execSync(\`git show \${ref}\`)`, 1],
    ["the resolver", 'execFileSync(resolveGitExecutable(), ["status"])', 0],
    ["another program", 'spawn("gitk", [])', 0],
  ])("recognises %s", (_label, code, count) => {
    const sourceFile = ts.createSourceFile(join(SRC, "sample.ts"), code, ts.ScriptTarget.Latest, true);
    expect(findLiteralGitSpawnSites(sourceFile)).toHaveLength(count);
  });

  it("no spawn in src names git by a literal", () => {
    expect(listSourceFiles(SRC).flatMap((path) => findLiteralGitSpawnSites(parse(path)))).toEqual([]);
  });
});

/**
 * Porcelain `git diff` against the working tree ignores `GIT_OPTIONAL_LOCKS=0`
 * and writes refreshed stat info into the index, so every worktree diff runs on
 * a scratch copy of the index through ONE helper (bd tea-rags-mcp-s5kpv).
 *
 * Criterion: a `diff` invocation is an array literal holding the string
 * element `"diff"` — the git subcommand in an argv. Every such array must be an
 * argument of the scratch-index helper itself, so neither a new call site nor a
 * diffArgs constant hoisted out of the call can bypass it. A diff between two
 * COMMITS never reads the index; one would be listed in
 * COMMIT_ONLY_DIFF_ARGV_SITES with its location and why it is commit-only.
 * There is none today.
 */
const WORKTREE_DIFF_HELPER = "execWorktreeDiffOnScratchIndex";
const WORKTREE_DIFF_HELPER_FILE = "src/core/adapters/vcs/git/git-cli/working-tree.ts";
const COMMIT_ONLY_DIFF_ARGV_SITES: ReadonlySet<string> = new Set<string>();

function findDiffArgvSites(sourceFile: ts.SourceFile): { location: string; ok: boolean }[] {
  const sites: { location: string; ok: boolean }[] = [];
  walk(sourceFile, (node) => {
    if (!ts.isArrayLiteralExpression(node)) return;
    if (!node.elements.some((element) => ts.isStringLiteral(element) && element.text === "diff")) return;
    const { line } = sourceFile.getLineAndCharacterOfPosition(node.getStart());
    const location = `${relative(ROOT, sourceFile.fileName)}:${String(line + 1)}`;
    const { parent } = node;
    const passedToHelper =
      ts.isCallExpression(parent) &&
      calleeName(parent) === WORKTREE_DIFF_HELPER &&
      parent.arguments.some((arg) => arg === node);
    sites.push({ location, ok: passedToHelper || COMMIT_ONLY_DIFF_ARGV_SITES.has(location) });
  });
  return sites;
}

describe("worktree diff scratch-index guard (bd tea-rags-mcp-s5kpv)", () => {
  const sites = listSourceFiles(SRC).flatMap((path) => findDiffArgvSites(parse(path)));

  it("finds the diff invocations (the scan is not vacuous)", () => {
    expect(sites.length).toBeGreaterThanOrEqual(6);
  });

  it(`every git diff argv goes straight into ${WORKTREE_DIFF_HELPER}`, () => {
    expect(sites.filter((site) => !site.ok).map((site) => site.location)).toEqual([]);
  });

  it(`${WORKTREE_DIFF_HELPER} points git at a scratch index (GIT_INDEX_FILE)`, () => {
    let declaration: ts.FunctionDeclaration | undefined;
    walk(parse(join(ROOT, WORKTREE_DIFF_HELPER_FILE)), (node) => {
      if (ts.isFunctionDeclaration(node) && node.name?.text === WORKTREE_DIFF_HELPER) declaration = node;
    });
    expect(declaration, `${WORKTREE_DIFF_HELPER} is declared in ${WORKTREE_DIFF_HELPER_FILE}`).toBeDefined();

    let setsScratchIndex = false;
    walk(declaration as ts.Node, (node) => {
      if (ts.isPropertyAssignment(node) && node.name.getText() === "GIT_INDEX_FILE") setsScratchIndex = true;
    });
    expect(setsScratchIndex).toBe(true);
  });
});
