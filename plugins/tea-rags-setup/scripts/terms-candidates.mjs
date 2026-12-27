#!/usr/bin/env node
// Candidate words for .tea-rags/terms.yml, collected without a model:
//   roles    — last word of type names, shared by >= 3 types (mapper, resolver)
//   subjects — other words of type names the project's Markdown also uses
//   phrases  — two-word phrases of type names the project's Markdown also uses
//   renames  — word replacements read from "rename A to B" commit subjects
//   vanished — terms terms.yml declares that neither type names nor Markdown mention
// Type names come from the index and from code file names: a class the index holds only as its
// methods has no chunk of its own. An example is `<path>#<Type>` or `<path>`.
// Usage: node terms-candidates.mjs <projectDir> <alias>   (index run finished; codegraph not needed)
//        node terms-candidates.mjs <projectDir> --show <example>…   → { <example>: declaration text | null }
import { execFileSync, spawn } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, extname, join, resolve, sep } from "node:path";
import { platform } from "node:process";
import { pathToFileURL } from "node:url";

import { EXTENSION_LANGUAGES } from "./profile.mjs";

const MIN_ROLE_TYPES = 3;
const MIN_SUBJECT_TYPES = 2;
const MAX_ROLES = 60;
const MAX_SUBJECTS = 60;
const MAX_PHRASES = 60;
const MAX_RENAMES = 20;
const MAX_EXAMPLES = 3;
const MAX_SHOWN_COMMENT_LINES = 14;
const MAX_SHOWN_CODE_LINES = 8;
const MAX_SHOWN_CHARS = 900;
const PAGE = 250;
const PARALLEL_CALLS = 4;
const CALL_TIMEOUT_MS = 120_000;
const MAX_DOC_BYTES = 512 * 1024;
const CONNECTIVES = new Set(
  "a an and are as at by for from in into is of on or per the to via with without".split(" "),
);
// Tests, vendored code, schema history, and tool directories (`.claude/`, `.github/`).
const NOT_PRODUCT_CODE =
  /(^|\/)\.[^/]+\/|(^|\/)(tests?|specs?|__tests__|fixtures?|vendor|migrations?|migrate)\/|[._-](test|spec)\.\w+$/i;
const DECLARATION =
  /^\s*(?:(?:export|default|declare|public|private|protected|internal|abstract|final|sealed|open|static|data|pub(?:\([^)]*\))?|async)\s+)*(?:class|interface|struct|enum|trait|protocol|module|type|record|object|actor|extension|func|function|def|fn)\b/;
const COMMENT_OR_ANNOTATION = /^\s*(?:\/\/|\/\*|\*|#|@|--|"""|'{3})/;
const CHANGELOG = /(^|\/)(changelog|history|releases?)\.mdx?$/i;
const RENAME_SUBJECT =
  /\brename[sd]?\s+(?:\w+\s+)?[`'"]?([A-Za-z_][\w-]*)[`'"]?\s*(?:→|->|=>|\bto\b)\s*[`'"]?([A-Za-z_][\w-]*)/i;

function splitWords(name) {
  return (name.match(/[A-Z]+(?![a-z])|[A-Z]?[a-z]+/g) ?? []).map((w) => w.toLowerCase());
}

function singular(word) {
  if (word.length < 4 || /(ss|us|is)$/.test(word)) return word;
  if (word.endsWith("ies")) return `${word.slice(0, -3)}y`;
  if (/(sh|ch|x|ss)es$/.test(word)) return word.slice(0, -2);
  return word.endsWith("s") ? word.slice(0, -1) : word;
}

/** `billing.RefundMapper`, `Shop::Cart`, `Outer#partN` → the type's own name. */
function typeNameOf(symbolId) {
  return (
    symbolId
      .replace(/#part\d+$/, "")
      .split(/[.#:/\\]+/)
      .filter(Boolean)
      .pop() ?? ""
  );
}

function git(projectDir, args) {
  return execFileSync("git", args, {
    cwd: projectDir,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
    stdio: ["ignore", "pipe", "ignore"],
  });
}

/** A refused tool call prints its message on stdout as one JSON string; a client crash prints stderr. */
function failureLine(out, err) {
  let message = err;
  try {
    const answer = JSON.parse(out);
    if (typeof answer === "string") message = answer;
  } catch {
    /* no JSON answer: the client itself failed */
  }
  return message.trim().split("\n")[0].slice(0, 300);
}

function callRankChunks(params) {
  const args = ["call", "rank_chunks", "-", "--format", "json"];
  const [file, fileArgs] =
    platform === "win32" ? ["cmd.exe", ["/d", "/s", "/c", "tea-rags", ...args]] : ["tea-rags", args];
  return new Promise((done, failed) => {
    const child = spawn(file, fileArgs, { stdio: ["pipe", "pipe", "pipe"], timeout: CALL_TIMEOUT_MS });
    let out = "";
    let err = "";
    child.stdout.setEncoding("utf8").on("data", (d) => (out += d));
    child.stderr.setEncoding("utf8").on("data", (d) => (err += d));
    child.stdin.on("error", () => {}); // a client that exits early closes the pipe; `close` reports it
    child.on("error", failed);
    child.on("close", (code) => {
      try {
        if (code !== 0) throw new Error(failureLine(out, err) || `tea-rags call exited with ${code}`);
        done(JSON.parse(out));
      } catch (error) {
        failed(error);
      }
    });
    child.stdin.end(JSON.stringify(params));
  });
}

/** Every type name the index holds. One answer is capped by a response budget, so pages are followed. */
async function readTypeNames(projectDir, alias) {
  const names = new Map();
  const readRange = async (offset, limit) => {
    const answer = await callRankChunks({
      project: alias,
      path: projectDir,
      rerank: "decomposition", // any preset: no query, so no embedding server is needed
      filter: { must: [{ key: "chunkType", match: { any: ["class", "interface"] } }] },
      testFile: "exclude",
      metaOnly: true,
      fields: ["symbolId"],
      limit,
      offset,
    });
    const rows = answer.results ?? [];
    for (const row of rows) {
      const { symbolId = "", relativePath = "" } = row.payload ?? {};
      const name = typeNameOf(symbolId);
      if (name && !NOT_PRODUCT_CODE.test(relativePath)) names.set(name, `${relativePath}#${name}`);
    }
    return { next: offset + rows.length, omitted: rows.length > 0 ? (answer.truncated?.omitted ?? 0) : 0 };
  };

  const first = await readRange(0, 20_000);
  const end = first.next + first.omitted;
  const starts = [];
  for (let at = first.next; at < end; at += PAGE) starts.push(at);
  const drain = async () => {
    for (let at = starts.shift(); at !== undefined; at = starts.shift()) {
      const stop = Math.min(at + PAGE, end);
      for (let page = await readRange(at, stop - at); page.omitted > 0; ) {
        page = await readRange(page.next, stop - page.next);
      }
    }
  };
  await Promise.all(Array.from({ length: PARALLEL_CALLS }, drain));
  return [...names].sort(([a], [b]) => a.localeCompare(b)).map(([name, example]) => ({ name, example }));
}

function readCodeFiles(projectDir) {
  const files = git(projectDir, ["ls-files", "-z"]).split("\0");
  return files.filter((file) => EXTENSION_LANGUAGES[extname(file)] && !NOT_PRODUCT_CODE.test(file));
}

/** One entry per distinct word sequence: `OrderMapper` and `order-mapper.ts` are one type. */
function distinctTypes(indexTypes, codeFiles) {
  const types = new Map();
  const add = (example, name) => {
    const words = splitWords(name).map(singular);
    const key = words.join(" ");
    if (key && !types.has(key)) types.set(key, { words, example });
  };
  for (const { name, example } of indexTypes) add(example, name);
  for (const file of codeFiles) add(file, basename(file, extname(file)));
  return [...types.values()];
}

/** word or two-word phrase → number of Markdown files using it. */
function countDocUses(projectDir) {
  const uses = new Map();
  const files = git(projectDir, ["ls-files", "-z", "*.md", "*.mdx"]).split("\0").filter(Boolean);
  for (const file of files) {
    const path = join(projectDir, file);
    if (CHANGELOG.test(file) || !existsSync(path) || statSync(path).size > MAX_DOC_BYTES) continue;
    const seen = new Set();
    let previous = "";
    for (const token of readFileSync(path, "utf8").match(/[A-Za-z]+/g) ?? []) {
      // An identifier in the prose (`OrderMapper`) is code quoted, not the word in use.
      const word = /[a-z][A-Z]/.test(token) ? "" : singular(token.toLowerCase());
      if (word) seen.add(word);
      if (word && previous) seen.add(`${previous} ${word}`);
      previous = word;
    }
    for (const term of seen) uses.set(term, (uses.get(term) ?? 0) + 1);
  }
  return uses;
}

function groupTypes(types, termsOf) {
  const groups = new Map();
  for (const { words, example } of types) {
    for (const term of new Set(termsOf(words))) {
      if (!groups.has(term)) groups.set(term, []);
      groups.get(term).push(example);
    }
  }
  return groups;
}

function subjectWordsOf(words) {
  return words.slice(0, -1).filter((w) => w.length > 2 && !CONNECTIVES.has(w));
}

function phrasesOf(words) {
  const phrases = [];
  for (let i = 1; i < words.length; i += 1) {
    if (!CONNECTIVES.has(words[i - 1]) && !CONNECTIVES.has(words[i])) phrases.push(`${words[i - 1]} ${words[i]}`);
  }
  return phrases;
}

/** Spread over the list: its head alone is one alphabetical corner of the project. */
function pickExamples(examples) {
  if (examples.length <= MAX_EXAMPLES) return examples;
  const step = (examples.length - 1) / (MAX_EXAMPLES - 1);
  return Array.from({ length: MAX_EXAMPLES }, (_, i) => examples[Math.round(i * step)]);
}

function toCandidates(groups, docUses, declared, keep, limit) {
  return [...groups]
    .map(([term, types]) => ({
      term,
      types: types.length,
      docs: docUses.get(term) ?? 0,
      examples: pickExamples(types),
      ...(declared.has(term) ? { declared: true } : {}),
    }))
    .filter(keep)
    .sort((a, b) => b.types - a.types || b.docs - a.docs || a.term.localeCompare(b.term))
    .slice(0, limit);
}

/** Subjects are commit messages; only the words that differ between the two names count. */
function readRenames(projectDir, types) {
  const subjects = git(projectDir, ["log", "-i", "--grep=rename", "--format=%s"]).split("\n");
  const pairs = new Map();
  for (const subject of subjects) {
    const match = RENAME_SUBJECT.exec(subject);
    if (!match) continue;
    const [before, after] = [match[1], match[2]].map((n) => splitWords(n).map(singular));
    const from = before.filter((w) => !after.includes(w));
    const to = after.filter((w) => !before.includes(w));
    if (from.length !== 1 || to.length === 0 || to.length > 2) continue;
    const key = `${from[0]}\0${to.join(" ")}`;
    if (!pairs.has(key)) pairs.set(key, []);
    pairs.get(key).push(`${match[1]} → ${match[2]}`);
  }
  const live = groupTypes(types, (words) => words);
  return [...pairs]
    .map(([key, examples]) => {
      const [from, to] = key.split("\0");
      const liveTypes = live.get(from)?.length ?? 0;
      return { from, to, commits: examples.length, liveTypes, examples: examples.slice(0, MAX_EXAMPLES) };
    })
    .filter((pair) => pair.commits > 1)
    .sort((a, b) => b.commits - a.commits)
    .slice(0, MAX_RENAMES);
}

function readDeclaredTerms(projectDir) {
  const path = join(projectDir, ".tea-rags", "terms.yml");
  if (!existsSync(path)) return [];
  return [...readFileSync(path, "utf8").matchAll(/^\s*(?:-\s*)?term:\s*["']?([^"'#\n]+)/gm)].map((m) => m[1].trim());
}

async function collect(projectDir, alias) {
  let indexTypes = [];
  let indexError;
  try {
    indexTypes = await readTypeNames(projectDir, alias);
  } catch (error) {
    indexError = String(error?.message ?? error);
  }
  const types = distinctTypes(indexTypes, readCodeFiles(projectDir));
  const docUses = countDocUses(projectDir);
  const declaredTerms = readDeclaredTerms(projectDir);
  const normalize = (term) => (term.match(/[A-Za-z]+/g) ?? []).map((w) => singular(w.toLowerCase())).join(" ");
  const declared = new Set(declaredTerms.map(normalize));
  const roles = groupTypes(types, (words) => (words.length > 0 ? [words[words.length - 1]] : []));
  const mentioned = groupTypes(types, (words) => [...words, ...phrasesOf(words)]);
  const inDocs = (c) => c.types >= MIN_SUBJECT_TYPES && c.docs > 0;
  return {
    types: types.length,
    roles: toCandidates(roles, docUses, declared, (c) => c.types >= MIN_ROLE_TYPES, MAX_ROLES),
    subjects: toCandidates(groupTypes(types, subjectWordsOf), docUses, declared, inDocs, MAX_SUBJECTS),
    phrases: toCandidates(groupTypes(types, phrasesOf), docUses, declared, inDocs, MAX_PHRASES),
    renames: readRenames(projectDir, types),
    // Without type names every declared role would look vanished.
    vanished: indexError
      ? []
      : declaredTerms.filter((term) => !mentioned.has(normalize(term)) && !docUses.has(normalize(term))),
    ...(indexError ? { indexError } : {}),
  };
}

/** The declaration of an example with the comment above it; a bare path shows the file's first declaration. */
function showExample(projectDir, example) {
  const [file, type] = example.split("#");
  const path = resolve(projectDir, file);
  if (!path.startsWith(projectDir + sep) || !existsSync(path) || !statSync(path).isFile()) return null;
  const lines = readFileSync(path, "utf8").split("\n");
  const declares = (line) => DECLARATION.test(line) && (!type || (line.match(/[\p{L}\p{N}_]+/gu) ?? []).includes(type));
  const at = Math.max(0, lines.findIndex(declares));
  let from = at;
  while (from > 0 && at - from < MAX_SHOWN_COMMENT_LINES && COMMENT_OR_ANNOTATION.test(lines[from - 1])) from -= 1;
  return lines
    .slice(from, at + MAX_SHOWN_CODE_LINES)
    .join("\n")
    .slice(0, MAX_SHOWN_CHARS);
}

async function main() {
  const [dir, alias, ...examples] = process.argv.slice(2);
  if (!dir || !alias) {
    throw new Error("usage: terms-candidates.mjs <projectDir> <alias> | <projectDir> --show <example>…");
  }
  const projectDir = resolve(dir);
  if (!existsSync(projectDir) || !statSync(projectDir).isDirectory()) throw new Error(`projectDir not found: ${dir}`);
  const answer =
    alias === "--show"
      ? Object.fromEntries(examples.map((example) => [example, showExample(projectDir, example)]))
      : await collect(projectDir, alias);
  process.stdout.write(`${JSON.stringify(answer)}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error) => {
    process.stdout.write(`${JSON.stringify({ error: String(error?.message ?? error) })}\n`);
    process.exitCode = 1;
  });
}
