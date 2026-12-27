/**
 * Env variable reads (`FileExtraction.envVariableReads`, bd tea-rags-mcp-rgogz)
 * across every language with a walker, through the composed walker production
 * runs. Each case is asserted on the materialized tree AND on the native one: a
 * field the materializer drops would otherwise pass here and read nothing on a
 * real index.
 */
import { describe, expect, it } from "vitest";

import type { EnvVariableReadFact, FileExtraction } from "../../../../../src/core/contracts/types/codegraph.js";
import type { LanguageWalker } from "../../../../../src/core/contracts/types/language.js";
import { composeExtractionWalker } from "../../../../../src/core/domains/language/kernel/extraction-passes.js";
import { mergeExtraction } from "../../../../../src/core/domains/language/kernel/merge-extraction.js";
import { PythonLanguage } from "../../../../../src/core/domains/language/python/index.js";
import {
  bothTreesOf,
  runFixtureExtraction,
  type MaterializationParityFixture,
} from "../materialization/__helpers__/materialization-parity-probe.js";

const EXTENSIONS: Record<string, string> = {
  typescript: ".ts",
  javascript: ".js",
  python: ".py",
  ruby: ".rb",
  go: ".go",
  java: ".java",
  kotlin: ".kt",
  rust: ".rs",
  swift: ".swift",
  bash: ".sh",
  php: ".php",
  objc: ".m",
};

function fixtureOf(language: string, source: string): MaterializationParityFixture {
  const extension = EXTENSIONS[language];
  return { grammarKey: language, language, extension, relPath: `src/sample${extension}`, source };
}

function readsOf(language: string, source: string): readonly EnvVariableReadFact[] {
  const fixture = fixtureOf(language, source);
  const { native, materialized } = bothTreesOf(fixture);
  const reads = runFixtureExtraction(fixture, materialized).extraction.envVariableReads;
  expect(runFixtureExtraction(fixture, native).extraction.envVariableReads).toEqual(reads);
  return reads ?? [];
}

/** `NAME`, or `~NAME` for an alias, in emitted order. */
function namesOf(language: string, source: string): string[] {
  return readsOf(language, source).map((read) => (read.isAlias ? `~${read.name}` : read.name));
}

function expressionsOf(language: string, source: string): string[] {
  return readsOf(language, source).map((read) => read.expression);
}

describe("env variable reads — what each language reads", () => {
  const cases: readonly [language: string, label: string, source: string, names: string[]][] = [
    ["typescript", "member of process.env", "f(process.env.API_KEY);", ["API_KEY"]],
    ["typescript", "optional member", "f(process.env?.API_KEY);", ["API_KEY"]],
    ["typescript", "index", `f(process.env["API_KEY"]);`, ["API_KEY"]],
    ["typescript", "import.meta.env", "f(import.meta.env.VITE_URL);", ["VITE_URL"]],
    ["typescript", "a cast receiver", `f((env as any).API_KEY);`, ["API_KEY"]],
    ["typescript", "a local env object", "const env = process.env; f(env.API_KEY);", ["API_KEY"]],
    [
      "typescript",
      "destructuring",
      "const { API_KEY, DB_URL: db, TTL_MS = 5 } = process.env;",
      ["API_KEY", "DB_URL", "TTL_MS"],
    ],
    ["typescript", "a wrapper with aliases", `env("NEW_KEY", "OLD_KEY");`, ["NEW_KEY", "~OLD_KEY"]],
    ["typescript", "a wrapper whose first argument is no key", `readEnv(source, "API_KEY");`, ["API_KEY"]],
    ["typescript", "a camelCase wrapper", `positiveIntFromEnv("MAX_ITEMS");`, ["MAX_ITEMS"]],
    ["typescript", "a compound read", `process.env.API_KEY ||= "x";`, ["API_KEY"]],
    ["javascript", "member and index", `f(process.env.API_KEY, process.env['DB_URL']);`, ["API_KEY", "DB_URL"]],
    ["javascript", "destructuring", "const { API_KEY } = process.env;", ["API_KEY"]],
    ["python", "index", `import os\nx = os.environ["API_KEY"]\n`, ["API_KEY"]],
    [
      "python",
      "get and getenv",
      `import os\nx = os.environ.get("API_KEY")\ny = os.getenv('DB_URL')\n`,
      ["API_KEY", "DB_URL"],
    ],
    ["python", "imported environ", `from os import environ\nx = environ["API_KEY"]\n`, ["API_KEY"]],
    [
      "ruby",
      "index, fetch and key?",
      `ENV['API_KEY']\nENV.fetch("DB_URL") { 1 }\nENV.key?("TTL_MS")\n`,
      ["API_KEY", "DB_URL", "TTL_MS"],
    ],
    ["ruby", "a compound read", `ENV['API_KEY'] ||= 'x'\n`, ["API_KEY"]],
    [
      "go",
      "Getenv and LookupEnv",
      'package p\nfunc f() { a := os.Getenv("API_KEY"); b, ok := os.LookupEnv(`DB_URL`) }\n',
      ["API_KEY", "DB_URL"],
    ],
    [
      "java",
      "getenv, and the map it returns",
      `class C { String a = System.getenv("API_KEY"); String b = System.getenv().get("DB_URL"); }`,
      ["API_KEY", "DB_URL"],
    ],
    [
      "kotlin",
      "getenv, and the map it returns",
      `val a = System.getenv("API_KEY")\nval b = System.getenv()["DB_URL"]\n`,
      ["API_KEY", "DB_URL"],
    ],
    [
      "rust",
      "var, var_os and the compile-time macros",
      `fn f() { std::env::var("API_KEY"); env::var_os("DB_URL"); env!("CRATE_NAME"); option_env!("BUILD_ID"); }`,
      ["API_KEY", "DB_URL", "CRATE_NAME", "BUILD_ID"],
    ],
    ["rust", "inside another macro", `fn f() { println!("{}", std::env::var("API_KEY")); }`, ["API_KEY"]],
    ["rust", "a one-argument builder", `fn f() { Arg::new("key").env("API_KEY"); }`, ["API_KEY"]],
    [
      "swift",
      "ProcessInfo and getenv",
      `let a = ProcessInfo.processInfo.environment["API_KEY"]\nlet b = getenv("DB_URL")\n`,
      ["API_KEY", "DB_URL"],
    ],
    [
      "objc",
      "message index, property index, getenv and objectForKey",
      `void f(void) { id a = [[NSProcessInfo processInfo] environment][@"API_KEY"]; id b = [NSProcessInfo processInfo].environment[@"DB_URL"]; char *c = getenv("TTL_MS"); [environment objectForKey:@"LOG_DIR"]; }`,
      ["API_KEY", "DB_URL", "TTL_MS", "LOG_DIR"],
    ],
    [
      "php",
      "$_ENV, getenv and env()",
      `<?php f($_ENV['API_KEY'], getenv("DB_URL"), env('NEW_KEY', 'OLD_KEY'));`,
      ["API_KEY", "DB_URL", "NEW_KEY", "~OLD_KEY"],
    ],
    ["php", "the Env facade", `<?php Env::get('API_KEY');`, ["API_KEY"]],
    [
      "bash",
      "every expansion form",
      `echo "$API_KEY" \${DB_URL:-local}\n: \${TTL_MS:=5}\ncat <<EOT\n$LOG_DIR\nEOT\n`,
      ["API_KEY", "DB_URL", "TTL_MS", "LOG_DIR"],
    ],
    ["bash", "an assignment that defaults its own name", `API_KEY="\${API_KEY:-none}"\n`, ["API_KEY"]],
    ["bash", "an exported inherited variable", `export API_KEY\necho $API_KEY\n`, ["API_KEY"]],
  ];

  it.each(cases)("%s: %s", (language, _label, source, names) => {
    expect(namesOf(language, source)).toEqual(names);
  });
});

describe("env variable reads — what is not a read", () => {
  const cases: readonly [language: string, label: string, source: string][] = [
    ["typescript", "an assignment", `process.env.API_KEY = "x"; process.env["DB_URL"] = "y";`],
    ["typescript", "a delete", `delete process.env.API_KEY; delete process.env["DB_URL"];`],
    ["typescript", "a setter", `vi.stubEnv("API_KEY", "x"); setEnv("DB_URL", "y");`],
    ["typescript", "an HTTP environment", `f(request.env.API_KEY, req.env["DB_URL"], this.request.env.get("TTL_MS"));`],
    ["typescript", "a lowercase key", `f(process.env.apiKey, process.env["api_key"], env("Api"));`],
    ["typescript", "a two-letter key", `f(process.env.CI);`],
    ["typescript", "an object-literal key", `const env = { API_KEY: "x", "DB_URL": "y" };`],
    ["typescript", "a type member", `interface A { env: { API_KEY: string } }\ntype B = Env["API_KEY"];`],
    [
      "typescript",
      "a constant of an Environment enum",
      `enum Environment { PRODUCTION = "p" } f(Environment.PRODUCTION);`,
    ],
    ["typescript", "a value derived from a read", `process.env.CI.split("ABC"); getEnv(name).startsWith("ABC");`],
    ["typescript", "a binding of an env object", `env.DB.prepare("SELECT");`],
    ["typescript", "comments and strings", `// process.env.API_KEY\nconst a = 'process.env["API_KEY"]';`],
    ["typescript", "a word that only contains env", `event.API_KEY; prevent("API_KEY"); dotenvy.API_KEY;`],
    ["typescript", "destructuring of another object", `const { API_KEY } = settings;`],
    ["javascript", "an assignment", `process.env.API_KEY = "x";`],
    [
      "python",
      "writes",
      `import os\nos.environ["API_KEY"] = "x"\ndel os.environ["DB_URL"]\nos.putenv("TTL_MS", "1")\n`,
    ],
    [
      "python",
      "a WSGI environment",
      `def app(environ):\n    return environ["REQUEST_METHOD"], environ.get("HTTP_HOST")\n`,
    ],
    ["python", "a comment and a docstring", `"""os.environ["API_KEY"]"""\n# os.environ["API_KEY"]\n`],
    ["ruby", "writes", `ENV['API_KEY'] = 'x'\nENV.delete('DB_URL')\nENV.store('TTL_MS', '1')\n`],
    [
      "ruby",
      "a Rack environment",
      `def call(env)\n  [env['REQUEST_METHOD'], env.fetch('HTTP_HOST'), @env['PATH_INFO']]\nend\nrequest.env['API_KEY']\n`,
    ],
    ["go", "a write", `package p\nfunc f() { os.Setenv("API_KEY", "x"); env["DB_URL"] = "y" }\n`],
    [
      "java",
      "an Environment enum",
      `class C { Object a = Environment.PRODUCTION; Object b = Environment.valueOf("PRODUCTION"); void f() { pb.environment().put("API_KEY", "x"); } }`,
    ],
    ["kotlin", "an Environment enum and a write", `val a = Environment.PRODUCTION\nfun f() { env["API_KEY"] = "x" }\n`],
    [
      "rust",
      "writes",
      `fn f() { env::set_var("API_KEY", "x"); env::remove_var("DB_URL"); Command::new("git").env("TTL_MS", ttl); cmd.env_remove("LOG_DIR"); }`,
    ],
    ["rust", "an Environment enum", `fn f() -> Environment { Environment::PRODUCTION }`],
    [
      "swift",
      "an Environment enum and writes",
      `let a = Environment.PRODUCTION\nlet b = Environment(rawValue: "PRODUCTION")\nsetenv("API_KEY", "x", 1)\nenvironment["DB_URL"] = "y"\n`,
    ],
    [
      "objc",
      "a write",
      `void f(void) { setenv("API_KEY", "x", 1); environment[@"DB_URL"] = @"y"; [environment setObject:@"X_Y" forKey:@"TTL_MS"]; }`,
    ],
    [
      "php",
      "$_SERVER, a write and an Environment constant",
      `<?php f($_SERVER['HTTP_HOST'], Environment::PRODUCTION); $_ENV['API_KEY'] = 'x'; unset($_ENV['DB_URL']);`,
    ],
    [
      "bash",
      "names the file assigns",
      `API_KEY=1\nexport DB_URL=2\nread -r TTL_MS\nfor LOG_DIR in a; do :; done\nf() { local ITEM; }\necho $API_KEY $DB_URL $TTL_MS $LOG_DIR $ITEM\n`,
    ],
    ["bash", "a name `read` stores under its own IFS", `IFS= read -r API_KEY < key.txt\necho $API_KEY\n`],
    ["bash", "variables the shell sets, arrays and lowercase names", `echo $RANDOM $BASH_SOURCE \${ITEMS[@]} $name\n`],
    ["bash", "comments and single quotes", `# $API_KEY\necho '$API_KEY'\n`],
  ];

  it.each(cases)("%s: %s", (language, _label, source) => {
    expect(namesOf(language, source)).toEqual([]);
  });
});

describe("env variable reads — the fact", () => {
  it("carries the key's line and the innermost symbol, none at file scope", () => {
    const source = `const a = process.env.API_KEY;\nclass C {\n  run() {\n    return env(\n      "DB_URL",\n    );\n  }\n}\n`;
    expect(readsOf("typescript", source)).toEqual([
      { name: "API_KEY", isAlias: false, line: 1, expression: "process.env.API_KEY" },
      { name: "DB_URL", isAlias: false, line: 5, symbolId: "C#run", expression: 'env( "DB_URL", )' },
    ]);
  });

  it("widens the expression to the fallback it is the left side of", () => {
    expect(expressionsOf("typescript", `f(process.env.API_KEY ?? alt ?? "x");`)).toEqual([
      'process.env.API_KEY ?? alt ?? "x"',
    ]);
    expect(expressionsOf("typescript", `f((process.env.API_KEY as string) || "x");`)).toEqual([
      '(process.env.API_KEY as string) || "x"',
    ]);
    expect(expressionsOf("python", `import os\nx = os.getenv("API_KEY") or 4\n`)).toEqual([
      'os.getenv("API_KEY") or 4',
    ]);
    expect(expressionsOf("ruby", `x = ENV['API_KEY'] || 4\n`)).toEqual(["ENV['API_KEY'] || 4"]);
    expect(expressionsOf("kotlin", `val a = System.getenv("API_KEY") ?: "x"\n`)).toEqual([
      'System.getenv("API_KEY") ?: "x"',
    ]);
    expect(expressionsOf("swift", `let a = env["API_KEY"] ?? "x"\n`)).toEqual(['env["API_KEY"] ?? "x"']);
    expect(expressionsOf("php", `<?php $a = $_ENV['API_KEY'] ?? 'x';`)).toEqual([`$_ENV['API_KEY'] ?? 'x'`]);
  });

  it("does not take the left side of a fallback it only follows", () => {
    expect(expressionsOf("typescript", `f(given ?? process.env.API_KEY);`)).toEqual(["process.env.API_KEY"]);
  });

  it("states one destructured key with its own default, not its siblings", () => {
    expect(expressionsOf("typescript", "const { API_KEY, TTL_MS = 5 } = process.env;")).toEqual([
      "{ API_KEY } = process.env",
      "{ TTL_MS = 5 } = process.env",
    ]);
  });

  it("caps the expression at 200 characters", () => {
    const [read] = readsOf("typescript", `f(process.env.API_KEY ?? "${"x".repeat(400)}");`);
    expect(read.expression).toHaveLength(200);
  });

  it("keeps the shell default in the expression", () => {
    expect(expressionsOf("bash", `echo \${API_KEY:-none}\n`)).toEqual([`\${API_KEY:-none}`]);
  });
});

describe("env variable reads — composition", () => {
  const native: FileExtraction = { relPath: "a.ts", language: "typescript", imports: [], chunks: [], fileScope: [] };
  const walker: LanguageWalker = composeExtractionWalker({ walk: () => native, nameOf: () => null, passes: [] });

  it("returns the native extraction by identity, without touching the tree, when the text cannot read one", () => {
    const tree = {
      get rootNode(): never {
        throw new Error("the tree was visited");
      },
    };
    const input = { tree, code: "prevent(Denver, 'API_KEY');", relPath: "a.ts", language: "typescript", chunks: [] };
    expect(walker.walk(input)).toBe(native);
  });

  it("returns the native extraction by identity when the text mentions env but reads none", () => {
    const { materialized } = bothTreesOf(fixtureOf("typescript", "// env API_KEY\n"));
    const input = { tree: materialized, code: "// env API_KEY\n", relPath: "a.ts", language: "typescript", chunks: [] };
    expect(walker.walk(input)).toBe(native);
  });

  it("appends a pass's reads after the base's", () => {
    const read = (name: string): EnvVariableReadFact => ({ name, isAlias: false, line: 1, expression: name });
    const base = { ...native, envVariableReads: [read("API_KEY")] };
    expect(mergeExtraction(base, { envVariableReads: [read("DB_URL")] }).envVariableReads).toEqual([
      read("API_KEY"),
      read("DB_URL"),
    ]);
  });

  it("keeps the reads of a Python file the inert fast path never materializes", () => {
    const fixture = fixtureOf("python", `TIMEOUT = os.environ["API_KEY"]\n`);
    const { native: nativeTree, materialized } = bothTreesOf(fixture);
    const walked = runFixtureExtraction(fixture, materialized).extraction.envVariableReads;
    const inert = new PythonLanguage().walker.inertFileExtraction?.(nativeTree.rootNode);
    expect(walked).toHaveLength(1);
    expect(inert?.envVariableReads).toEqual(walked);
  });
});
