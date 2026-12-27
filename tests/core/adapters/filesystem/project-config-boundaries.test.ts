/**
 * Declared layer boundaries of `.tea-rags/boundaries.yml`: what parses into a
 * `BoundaryPolicy`, and every malformed declaration that must be loud instead
 * of switching a rule off.
 */
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";

import { draftLayers } from "../../../../src/core/adapters/boundary-linters/eslint/layer-draft.js";
import { parseProjectRuleSet } from "../../../../src/core/adapters/filesystem/project-boundaries-config.js";
import {
  PROJECT_CONFIG_DIR_NAME,
  ProjectConfigDir,
  type ProjectConfigDirFs,
} from "../../../../src/core/adapters/filesystem/project-config-dir.js";
import { ProjectConfigError } from "../../../../src/core/adapters/filesystem/project-config-errors.js";
import { boundaryGlobPattern, compileBoundaryPolicy } from "../../../../src/core/primitives/boundaries/index.js";

const ROOT = "/virtual/project";
const DIR = join(ROOT, PROJECT_CONFIG_DIR_NAME);

function configDir(files: Record<string, string>): ProjectConfigDir {
  const byPath = new Map(Object.entries(files).map(([name, text]) => [join(DIR, name), text]));
  const fs: ProjectConfigDirFs = { readFile: (path) => byPath.get(path) ?? null };
  return new ProjectConfigDir(ROOT, fs);
}

const read = (yaml: string) => configDir({ "boundaries.yml": yaml }).readBoundaries();

function captureError(fn: () => unknown): ProjectConfigError {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(ProjectConfigError);
    return error as ProjectConfigError;
  }
  throw new Error("expected ProjectConfigError, nothing was thrown");
}

const SPEC_SAMPLE = `
version: 1
layers:
  mcp:
    paths: ["src/mcp/**"]
    mayDependOn: [api-public]
  api-public:
    paths: ["src/core/api/public/**"]
    mayDependOn: [contracts, primitives]
  api:
    paths: ["src/core/api/**"]
    mayDependOn: [api-public, domains, contracts, primitives, adapters]
  domains:
    paths: ["src/core/domains/*/**"]
    isolated: true
    mayDependOn: [contracts, primitives, adapters]
  adapters:
    paths: ["src/core/adapters/**"]
    mayDependOn: []
  primitives:
    paths: ["src/core/primitives/**"]
    mayDependOn: [{ layer: contracts, typeOnly: true }]
  contracts:
    paths: ["src/core/contracts/**"]
    mayDependOn: []
exceptions:
  - from: "src/core/a/**"
    to: "src/core/b/**"
    reason: "why this deviation is accepted"
`;

/** A valid two-layer file whose `a` layer body and tail the case supplies. */
const withLayer = (body: string, tail = ""): string => `
version: 1
layers:
  a:
${body
  .split("\n")
  .map((line) => `    ${line}`)
  .join("\n")}
  b:
    paths: ["b/**"]
    mayDependOn: []
${tail}`;

const VALID_A = 'paths: ["a/**"]\nmayDependOn: [b]';

describe("ProjectConfigDir#readBoundaries", () => {
  it("answers undefined when the file is absent", () => {
    expect(configDir({}).readBoundaries()).toBeUndefined();
  });

  it("parses the sample into one project rule set", () => {
    const policy = read(SPEC_SAMPLE);

    expect(policy?.ruleSets).toHaveLength(1);
    const [ruleSet] = policy?.ruleSets ?? [];
    expect(ruleSet.source).toBe(".tea-rags/boundaries.yml");
    expect(ruleSet).not.toHaveProperty("root");
    expect(ruleSet.layers.map((layer) => layer.name)).toEqual([
      "mcp",
      "api-public",
      "api",
      "domains",
      "adapters",
      "primitives",
      "contracts",
    ]);
    expect(ruleSet.layers[3]).toEqual({
      name: "domains",
      paths: ["src/core/domains/*/**"],
      isolated: true,
      mayDependOn: [{ layer: "contracts" }, { layer: "primitives" }, { layer: "adapters" }],
    });
    expect(ruleSet.layers[5].mayDependOn).toEqual([{ layer: "contracts", typeOnly: true }]);
    expect(ruleSet.exceptions).toEqual([
      { from: "src/core/a/**", to: "src/core/b/**", reason: "why this deviation is accepted" },
    ]);
  });

  it("reads `isolated: false` and `typeOnly: false` as absent", () => {
    const policy = read(withLayer('paths: ["a/**"]\nisolated: false\nmayDependOn: [{ layer: b, typeOnly: false }]'));

    expect(policy?.ruleSets[0].layers[0]).toStrictEqual({
      name: "a",
      paths: ["a/**"],
      mayDependOn: [{ layer: "b" }],
    });
  });

  it("answers no exceptions when the key is absent", () => {
    expect(read(withLayer(VALID_A))?.ruleSets[0].exceptions).toEqual([]);
  });

  it.each([
    ["an empty file", "", "version"],
    ["a missing version", "layers: { a: { paths: [a], mayDependOn: [] } }", "version"],
    ["an unknown version", "version: 2\nlayers: {}", "version"],
    ["a quoted version", 'version: "1"\nlayers: {}', "version"],
    ["an unknown top-level key", withLayer(VALID_A, "layer: {}"), "layer: unknown"],
    ["missing layers", "version: 1", "layers"],
    ["empty layers", "version: 1\nlayers: {}", "layers"],
    ["layers as a list", "version: 1\nlayers: [a]", "layers"],
    ["a digits-only layer name", 'version: 1\nlayers: { "1": { paths: [a], mayDependOn: [] } }', "only digits"],
    ["a layer that is not a map", "version: 1\nlayers: { a: src }", "layers.a"],
    ["an unknown layer key", withLayer(`${VALID_A}\nisolate: true`), "layers.a.isolate"],
    ["missing paths", withLayer("mayDependOn: []"), "layers.a.paths"],
    ["empty paths", withLayer("paths: []\nmayDependOn: []"), "layers.a.paths"],
    ["paths as a string", withLayer('paths: "a/**"\nmayDependOn: []'), "layers.a.paths"],
    ["a blank glob", withLayer('paths: [""]\nmayDependOn: []'), "layers.a.paths"],
    ["a glob rooted at /", withLayer('paths: ["/a/**"]\nmayDependOn: []'), "layers.a.paths"],
    ["a non-boolean isolated", withLayer(`${VALID_A}\nisolated: "yes"`), "layers.a.isolated"],
    ["isolated without a `*` segment", withLayer(`${VALID_A}\nisolated: true`), "layers.a.isolated"],
    [
      "isolated with one glob lacking a `*` segment",
      withLayer('paths: ["a/*/**", "c/**"]\nisolated: true\nmayDependOn: []'),
      "c/**",
    ],
    [
      "isolated with `*` inside a brace group",
      withLayer('paths: ["a/{x,*/y}/**"]\nisolated: true\nmayDependOn: []'),
      "layers.a.isolated",
    ],
    ["missing mayDependOn", withLayer('paths: ["a/**"]'), "layers.a.mayDependOn"],
    ["mayDependOn as a string", withLayer('paths: ["a/**"]\nmayDependOn: b'), "layers.a.mayDependOn"],
    ["an unknown layer", withLayer('paths: ["a/**"]\nmayDependOn: [zzz]'), "zzz"],
    ["a self-dependency", withLayer('paths: ["a/**"]\nmayDependOn: [a]'), "layers.a.mayDependOn"],
    ["a repeated layer", withLayer('paths: ["a/**"]\nmayDependOn: [b, { layer: b, typeOnly: true }]'), "twice"],
    ["a numeric permission", withLayer('paths: ["a/**"]\nmayDependOn: [1]'), "layers.a.mayDependOn[0]"],
    ["a permission without layer", withLayer('paths: ["a/**"]\nmayDependOn: [{ typeOnly: true }]'), "[0].layer"],
    [
      "an unknown permission key",
      withLayer('paths: ["a/**"]\nmayDependOn: [{ layer: b, typeonly: true }]'),
      "[0].typeonly",
    ],
    [
      "a non-boolean typeOnly",
      withLayer('paths: ["a/**"]\nmayDependOn: [{ layer: b, typeOnly: "true" }]'),
      "[0].typeOnly",
    ],
    ["exceptions as a map", withLayer(VALID_A, "exceptions: {}"), "exceptions"],
    ["an exception that is not a map", withLayer(VALID_A, "exceptions: [a]"), "exceptions[0]"],
    ["an exception without from", withLayer(VALID_A, "exceptions: [{ to: b, reason: r }]"), "exceptions[0].from"],
    ["an exception without to", withLayer(VALID_A, "exceptions: [{ from: a, reason: r }]"), "exceptions[0].to"],
    ["an exception without reason", withLayer(VALID_A, "exceptions: [{ from: a, to: b }]"), "exceptions[0].reason"],
    [
      "an exception with a blank reason",
      withLayer(VALID_A, 'exceptions: [{ from: a, to: b, reason: " " }]'),
      "exceptions[0].reason",
    ],
    [
      "an exception glob rooted at /",
      withLayer(VALID_A, "exceptions: [{ from: /a, to: b, reason: r }]"),
      "exceptions[0].from",
    ],
    [
      "an unknown exception key",
      withLayer(VALID_A, "exceptions: [{ from: a, to: b, reason: r, until: x }]"),
      "exceptions[0].until",
    ],
    ["invalid YAML", "version: [", "invalid YAML"],
    ["a repeated layer name", withLayer(VALID_A, '  a:\n    paths: ["c/**"]\n    mayDependOn: []'), "must be unique"],
  ])("rejects %s", (_case, yaml, named) => {
    const error = captureError(() => read(yaml));

    expect(error.file).toBe(join(DIR, "boundaries.yml"));
    expect(error.message).toContain(named);
  });

  it.each([
    ["beside boundaries.yml", { "boundaries.yml": withLayer(VALID_A), "boundaries.local.yml": "version: 1\n" }],
    ["alone", { "boundaries.local.yml": "" }],
  ])("rejects a boundaries.local.yml %s", (_case, files) => {
    const error = captureError(() => configDir(files).readBoundaries());

    expect(error.file).toBe(join(DIR, "boundaries.local.yml"));
    expect(error.message).toContain("no local override");
  });
});

describe("ProjectConfigDir#readBoundaries — globs that would switch a rule off", () => {
  const inPaths = (glob: string): string => withLayer(`paths: ["a/**", "${glob}"]\nmayDependOn: []`);
  const inException = (side: "from" | "to", glob: string): string => {
    const globs = { from: "a/**", to: "b/**", [side]: glob };
    return withLayer(VALID_A, `exceptions: [{ from: "${globs.from}", to: "${globs.to}", reason: r }]`);
  };

  it.each(["!a/gen/**", "./!a/gen/**"])("rejects the negated layer glob %s and names the way to carve out", (glob) => {
    const { message } = captureError(() => read(inPaths(glob)));

    expect(message).toContain(`layers.a.paths: "${glob}"`);
    expect(message).toContain("declare a layer with the narrower glob above");
  });

  it.each(["from", "to"] as const)("rejects a negated exception `%s` and asks to name the files", (side) => {
    const { message } = captureError(() => read(inException(side, "!a/gen/**")));

    expect(message).toContain(`exceptions[0].${side}: "!a/gen/**"`);
    expect(message).toContain("name the files the exception covers");
  });

  it.each([
    ["layers.a.paths", inPaths("a/gen/")],
    ["exceptions[0].from", inException("from", "a/gen/")],
    ["exceptions[0].to", inException("to", "a/gen/")],
  ])("rejects a trailing `/` in %s and suggests the directory's contents", (field, yaml) => {
    const { message } = captureError(() => read(yaml));

    expect(message).toContain(`${field}: "a/gen/"`);
    expect(message).toContain(`"a/gen/**"`);
  });

  it.each(["{!a/gen/**}", "{{!a/gen/**}}", "./{!a/gen/**}", "{./!a/gen/**}", "{!a/gen/**,b/**}", "{}!a/gen/**"])(
    "rejects %s, a negation behind braces",
    (glob) => {
      const error = captureError(() => read(inPaths(glob)));

      expect(error.message).toContain(`layers.a.paths: "${glob}" is negated`);
    },
  );

  it.each(["{}", "{ }", "{,}", "{}a/**", "a/{}/**"])("rejects %s, whose braces hold no alternative", (glob) => {
    const error = captureError(() => read(inPaths(glob)));

    expect(error.message).toContain(`layers.a.paths: "${glob}" has braces with nothing in them`);
  });

  it("reports a glob that does not compile under its file and key", () => {
    const glob = "a/".repeat(40_000);
    const error = captureError(() => read(inPaths(`${glob}**`)));

    expect(error.message).toContain("boundaries.yml: layers.a.paths");
    expect(error.message).toContain("is not a valid glob");
  });

  it("keeps the `!(…)` extglob, which is not a negation of the whole glob", () => {
    expect(read(inPaths("!(x)/gen/**"))?.ruleSets[0].layers[0].paths).toEqual(["a/**", "!(x)/gen/**"]);
  });
});

describe("ProjectConfigDir#readBoundaries — unescaped parentheses and brackets", () => {
  /** Single-quoted YAML, so backslashes arrive as written. */
  const inPaths = (glob: string): string => withLayer(`paths: ['a/**', '${glob}']\nmayDependOn: []`);
  const inException = (side: "from" | "to", glob: string): string => {
    const globs = { from: "a/**", to: "b/**", [side]: glob };
    return withLayer(VALID_A, `exceptions: [{ from: '${globs.from}', to: '${globs.to}', reason: r }]`);
  };

  it.each([
    ["app/(auth)/**", String.raw`app/\(auth\)/**`, "app/(auth)/p", "app/auth/p", "none"],
    ["(a|b)/**", String.raw`\(a\|b\)/**`, "(a|b)/p", "b)/p", "alternatives"],
    ["a/(b|c)/**", String.raw`a/\(b\|c\)/**`, "a/(b|c)/p", "c)/p", "alternatives"],
    ["app/(a|@(b|c))/**", String.raw`app/\(a\|@(b|c)\)/**`, "app/(a|b)/p", "app/a/p", "alternatives"],
    ["app/@(a|(b))/**", String.raw`app/@(a|\(b\))/**`, "app/(b)/p", "app/b/p", "none"],
    ["app/{(a),b}/**", String.raw`app/{\(a\),b}/**`, "app/(a)/p", "app/a/p", "none"],
    [String.raw`app/\@(a)/**`, String.raw`app/\@\(a\)/**`, "app/@(a)/p", "app/@a/p", "none"],
    ["app/((a))/**", String.raw`app/\(\(a\)\)/**`, "app/((a))/p", "app/a/p", "none"],
    ["app/(it's)/**", String.raw`app/\(it's\)/**`, "app/(it's)/p", "app/it's/p", "none"],
    ["app/[id]/**", String.raw`app/\[id\]/**`, "app/[id]/p", "app/i/p", "braces"],
    ["app/[a|b]/**", String.raw`app/\[a\|b\]/**`, "app/[a|b]/p", "app/a/p", "alternatives"],
    ["app/[[...slug]]/**", String.raw`app/\[\[...slug\]\]/**`, "app/[[...slug]]/p", "app/s]/p", "braces"],
    ["app/v[0-9]/**", String.raw`app/v\[0-9\]/**`, "app/v[0-9]/p", "app/v1/p", "braces"],
    ["app/{[ab],c}/**", String.raw`app/{\[ab\],c}/**`, "app/[ab]/p", "app/a/p", "braces"],
    ["app/@([ab]|c)/**", String.raw`app/@(\[ab\]|c)/**`, "app/[ab]/p", "app/a/p", "braces"],
    ["app/(auth)/[id]/**", String.raw`app/\(auth\)/\[id\]/**`, "app/(auth)/[id]/p", "app/auth/i/p", "braces"],
    ["app/(open/**", String.raw`app/\(open/**`, "app/(open/p", "app/open/p", "none"],
    ["app/open)/**", String.raw`app/open\)/**`, "app/open)/p", "app/open/p", "none"],
    ["a/(b|c/**", String.raw`a/\(b\|c/**`, "a/(b|c/p", "c/p", "alternatives"],
    ["!(open/**", String.raw`\!\(open/**`, "!(open/p", "open/p", "none"],
  ])("rejects %s and suggests a glob that selects the name", (glob, suggestion, literal, lookalike, hint) => {
    const { message } = captureError(() => read(inPaths(glob.replaceAll("'", "''"))));
    const quoted = /write ('(?:[^']|'')*')/.exec(message)?.[1] ?? "";
    const suggested = parseYaml(quoted) as string;

    expect(message).toContain(`layers.a.paths: "${glob}"`);
    expect(suggested).toBe(suggestion);
    expect(message.includes("{a,b}")).toBe(hint !== "none");
    expect(message.includes("@(a|b)")).toBe(hint === "alternatives");
    expect(read(inPaths(suggested.replaceAll("'", "''")))?.ruleSets[0].layers[0].paths).toContain(suggestion);
    const pattern = new RegExp(boundaryGlobPattern(suggested));
    expect(pattern.test(literal)).toBe(true);
    expect(pattern.test(lookalike)).toBe(false);
  });

  it.each([
    "app/@(a|b)/**",
    "app/!(a)/**",
    "app/?(a)/**",
    "app/+(a)/**",
    "app/*(a)/**",
    "app/@(a|!(b))/{c,d}/**",
    String.raw`app/\(auth\)/**`,
    String.raw`app/\[id\]/**`,
    String.raw`app/{\[id\],\(a\)}/**`,
    "app/open]/[",
  ])("accepts %s", (glob) => {
    expect(read(inPaths(glob))?.ruleSets[0].layers[0].paths).toEqual(["a/**", glob]);
  });

  it.each(["from", "to"] as const)("rejects an unescaped exception `%s` naming the field", (side) => {
    const { message } = captureError(() => read(inException(side, "app/[id]/page.tsx")));

    expect(message).toContain(`exceptions[0].${side}: "app/[id]/page.tsx"`);
    expect(message).toContain(String.raw`'app/\[id\]/page.tsx'`);
  });

  it.each(["from", "to"] as const)("accepts an escaped exception `%s`", (side) => {
    const glob = String.raw`app/\(auth\)/page.tsx`;

    expect(read(inException(side, glob))?.ruleSets[0].exceptions[0][side]).toBe(glob);
  });

  it.each([
    ["layers.x.paths", { paths: "['src/x/a/(g)/**']" }, "src/x/a/(g)/**"],
    ["exceptions[0].from", { from: "src/x/[id].ts" }, "src/x/[id].ts"],
  ])("rejects it in %s of a domain file", (field, parts, glob) => {
    const paths = "paths" in parts ? parts.paths : "['src/x/a/**']";
    const exceptions = "from" in parts ? `\nexceptions: [{ from: '${parts.from}', to: 'src/x/**', reason: r }]` : "";
    const yaml = domainFile({ root: "root: src/x", paths }) + exceptions;

    const error = captureError(() => withDomainFiles({ "a.yml": yaml }).readBoundaries());

    expect(error.file).toBe(join(DIR, "boundaries", "a.yml"));
    expect(error.message).toContain(`${field}: "${glob}"`);
  });

  it("accepts every glob an ESLint import drafts for directories named with ( ) and [ ]", () => {
    const relPaths = ["app/(auth)/a.ts", "app/[id]/b.ts", "app/[[...slug]]/c.ts", "app/plain/@(d).ts"];
    const layers = draftLayers(
      relPaths.map((relPath, restrictionsId) => ({ relPath, restrictionsId })),
      ["app"],
      () => 2,
    );
    const document = {
      version: 1,
      layers: Object.fromEntries(layers.map((layer) => [layer.name, { paths: layer.paths, mayDependOn: [] }])),
    };

    expect(layers.length).toBeGreaterThan(0);
    expect(() => parseProjectRuleSet("boundaries.yml", "boundaries.yml", document)).not.toThrow();
  });
});

describe("ProjectConfigError hint", () => {
  const envHint = (file: string): string =>
    `Fix ${file}: its \`env\` map takes registry env keys only (no secrets, no unknown keys), as block YAML.`;

  it("keeps the env text for config.yml", () => {
    const error = captureError(() => configDir({ "config.yml": "env: nope\n" }).readEnv());

    expect(error.hint).toBe(envHint(join(DIR, "config.yml")));
  });

  it.each(["boundaries.yml", "boundaries.local.yml"])("points %s at the declaration format", (file) => {
    const { hint } = captureError(() => configDir({ [file]: "version: 2\n" }).readBoundaries());

    expect(hint).toContain(`Fix ${join(DIR, file)}`);
    expect(hint).toContain("layers");
    expect(hint).not.toContain("registry env keys");
  });

  it("points collections.yml at its collections map", () => {
    const { hint } = captureError(() => configDir({ "collections.yml": "nope: 1\n" }).readCollections());

    expect(hint).toContain(`Fix ${join(DIR, "collections.yml")}`);
    expect(hint).toContain("`collections` map");
  });
});

const DOMAIN_DIR = join(DIR, "boundaries");

/** `boundaries.yml` (unless `project` is null) plus the given entries of `.tea-rags/boundaries/`. */
function withDomainFiles(
  files: Record<string, string>,
  { project = SPEC_SAMPLE, directories = [] }: { project?: string | null; directories?: string[] } = {},
): ProjectConfigDir {
  const byPath = new Map(Object.entries(files).map(([name, text]) => [join(DOMAIN_DIR, name), text]));
  if (project !== null) byPath.set(join(DIR, "boundaries.yml"), project);
  const listed = [
    ...Object.keys(files).map((name) => ({ name, isDirectory: false })),
    ...directories.map((name) => ({ name, isDirectory: true })),
  ];
  return new ProjectConfigDir(ROOT, {
    readFile: (path) => byPath.get(path) ?? null,
    listDir: (path) => (path === DOMAIN_DIR && listed.length > 0 ? listed : null),
  });
}

const domainFile = ({ root = "root: src/a", paths = '["src/a/x/**"]', tail = "" } = {}): string => `
version: 1
${root}
layers:
  x:
    paths: ${paths}
    mayDependOn: []
${tail}`;

describe("ProjectConfigDir#readBoundaries — per-domain files", () => {
  it("appends one rule set per domain file, in code-unit name order", () => {
    const policy = withDomainFiles({
      "b.yml": domainFile({ root: "root: src/a/" }),
      "a.yml": domainFile(),
      "Z.yml": domainFile(),
    }).readBoundaries();

    expect(policy?.ruleSets.map((ruleSet) => ruleSet.source)).toEqual([
      ".tea-rags/boundaries.yml",
      ".tea-rags/boundaries/Z.yml",
      ".tea-rags/boundaries/a.yml",
      ".tea-rags/boundaries/b.yml",
    ]);
    expect(policy?.ruleSets[3]).toEqual({
      source: ".tea-rags/boundaries/b.yml",
      root: "src/a",
      layers: [{ name: "x", paths: ["src/a/x/**"], mayDependOn: [] }],
      exceptions: [],
    });
  });

  it("changes nothing for an empty directory or files that are no rule files", () => {
    for (const files of [{}, { "README.md": "notes" }] as Record<string, string>[]) {
      expect(withDomainFiles(files).readBoundaries()?.ruleSets).toHaveLength(1);
      expect(withDomainFiles(files, { project: null }).readBoundaries()).toBeUndefined();
    }
  });

  it("accepts an exception inside the root", () => {
    const tail = 'exceptions: [{ from: "src/a/x/one.ts", to: "src/a/y/**", reason: r }]';
    const policy = withDomainFiles({ "a.yml": domainFile({ tail }) }).readBoundaries();

    expect(policy?.ruleSets[1].exceptions).toEqual([{ from: "src/a/x/one.ts", to: "src/a/y/**", reason: "r" }]);
  });

  it.each([
    ["a missing root", domainFile({ root: "" }), "root: required"],
    ["an empty root", domainFile({ root: 'root: ""' }), "root:"],
    ["a root of `.`", domainFile({ root: "root: ." }), "root:"],
    ["an absolute root", domainFile({ root: "root: /src/a" }), "root:"],
    ["a root with `..`", domainFile({ root: "root: src/../a" }), "root:"],
    ["a root with two trailing slashes", domainFile({ root: "root: src/a//" }), "root:"],
    ["a root with a glob character", domainFile({ root: "root: src/*" }), "root:"],
    ["a sibling sharing the prefix", domainFile({ paths: '["src/ab/**"]' }), "under root"],
    ["a leading globstar", domainFile({ paths: '["**/x"]' }), "under root"],
    ["a brace in the prefix", domainFile({ paths: '["src/{a,b}/**"]' }), "under root"],
    ["a glob naming the root itself", domainFile({ paths: '["src/a"]' }), "under root"],
    ["an alternation beside the prefix", domainFile({ paths: '["src/a/x|**/*"]' }), "under root"],
    ["an alternation behind a bracket", domainFile({ paths: '["src/a/[(]|**/*"]' }), "unescaped"],
    [
      "an exception source outside root",
      domainFile({ tail: 'exceptions: [{ from: "src/b/**", to: "src/a/**", reason: r }]' }),
      "exceptions[0].from",
    ],
    [
      "an exception target outside root",
      domainFile({ tail: 'exceptions: [{ from: "src/a/**", to: "**/x", reason: r }]' }),
      "exceptions[0].to",
    ],
    ["a missing version", "root: src/a\nlayers: {}", "version"],
    ["an unknown key", domainFile({ tail: "extra: 1" }), "extra: unknown"],
    ["a negated glob", domainFile({ paths: '["!src/a/**"]' }), "is negated"],
    ["a trailing slash in a glob", domainFile({ paths: '["src/a/x/"]' }), "matches no file"],
  ])("throws on %s, naming the domain file", (_case, yaml, detail) => {
    const error = captureError(() => withDomainFiles({ "explore.yml": yaml }).readBoundaries());

    expect(error.file).toBe(join(DOMAIN_DIR, "explore.yml"));
    expect(error.message).toContain(detail);
    expect(error.hint).toContain("root");
  });

  it("accepts an extglob alternation under the root", () => {
    const paths = '["src/a/@(x|y)/**"]';

    expect(withDomainFiles({ "a.yml": domainFile({ paths }) }).readBoundaries()?.ruleSets).toHaveLength(2);
  });

  it("keeps `root` unknown in boundaries.yml", () => {
    expect(captureError(() => read(withLayer(VALID_A, "root: src"))).message).toContain("root: unknown");
  });

  it("throws on a domain file without boundaries.yml", () => {
    const error = captureError(() => withDomainFiles({ "a.yml": domainFile() }, { project: null }).readBoundaries());

    expect(error.file).toBe(join(DOMAIN_DIR, "a.yml"));
    expect(error.message).toContain("boundaries.yml");
  });

  it.each(["a.yaml", "a.local.yml", "a.YML"])("throws on %s instead of ignoring it", (name) => {
    const error = captureError(() => withDomainFiles({ [name]: domainFile() }).readBoundaries());

    expect(error.file).toBe(join(DOMAIN_DIR, name));
  });

  it("throws on a subdirectory", () => {
    const error = captureError(() => withDomainFiles({}, { directories: ["nested"] }).readBoundaries());

    expect(error.file).toBe(join(DOMAIN_DIR, "nested"));
  });

  it("throws on a listed file that cannot be read", () => {
    const dir = new ProjectConfigDir(ROOT, {
      readFile: (path) => (path === join(DIR, "boundaries.yml") ? SPEC_SAMPLE : null),
      listDir: () => [{ name: "gone.yml", isDirectory: false }],
    });

    expect(captureError(() => dir.readBoundaries()).file).toBe(join(DOMAIN_DIR, "gone.yml"));
  });
});

describe("ProjectConfigDir#readBoundaries — a root with parentheses or brackets", () => {
  /** Single-quoted YAML, so the backslashes of an escaped glob arrive as written. */
  const twoLayers = (root: string, base: string): string => `
version: 1
root: ${root}
layers:
  a:
    paths: ['${base}/a/**']
    mayDependOn: []
  b:
    paths: ['${base}/b/**']
    mayDependOn: []
`;

  it.each([
    ["app/(auth)", String.raw`app/\(auth\)`, "app/auth"],
    ["app/[id]", String.raw`app/\[id\]`, "app/i"],
  ])("judges only the files under root %s", (root, escaped, lookalike) => {
    const policy = withDomainFiles({ "a.yml": twoLayers(root, escaped) }).readBoundaries();
    if (policy === undefined) throw new Error("expected a declared policy");
    const domain = compileBoundaryPolicy({ ruleSets: policy.ruleSets.slice(1) });
    const judge = (directory: string) =>
      domain.judge({ source: `${directory}/a/one.ts`, target: `${directory}/b/two.ts` });

    expect(policy.ruleSets[1].root).toBe(root);
    expect(judge(root)).toMatchObject({ kind: "forbidden", sourceLayer: "a", targetLayer: "b" });
    expect(judge(lookalike).kind).toBe("unassigned");
  });

  it.each([
    ["app/(auth)", String.raw`app/\(auth\)/a/**`],
    ["app/[id]", String.raw`app/\[id\]/a/**`],
  ])("rejects an unescaped glob under %s and names the escaped spelling", (root, spelling) => {
    const { message } = captureError(() => withDomainFiles({ "a.yml": twoLayers(root, root) }).readBoundaries());

    expect(message).toContain("unescaped");
    expect(message).toContain(`'${spelling}'`);
    expect(message).toContain("backslash");
  });

  it("rejects an open alternation behind an escaped root", () => {
    const paths = String.raw`['app/\(auth\)/x|**/*']`;
    const yaml = domainFile({ root: "root: app/(auth)", paths });

    expect(captureError(() => withDomainFiles({ "a.yml": yaml }).readBoundaries()).message).toContain("under root");
  });

  it.each(["app/*", "app/?", "app/{a}", "app/a|b", "app/!a", String.raw`app\a`])(
    "still rejects the root %s",
    (root) => {
      const yaml = domainFile({ root: `root: '${root}'` });

      expect(captureError(() => withDomainFiles({ "a.yml": yaml }).readBoundaries()).message).toContain("root:");
    },
  );
});

describe("ProjectConfigDir#readBoundaries — boundaries/ on the real filesystem", () => {
  let root: string;
  let domainDir: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "boundaries-dir-"));
    mkdirSync(join(root, PROJECT_CONFIG_DIR_NAME));
    writeFileSync(join(root, PROJECT_CONFIG_DIR_NAME, "boundaries.yml"), SPEC_SAMPLE);
    domainDir = join(root, PROJECT_CONFIG_DIR_NAME, "boundaries");
  });
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  const readDeclared = () => new ProjectConfigDir(root).readBoundaries();

  it("reads the project file alone when the directory is absent", () => {
    expect(readDeclared()?.ruleSets).toHaveLength(1);
  });

  it("answers undefined when .tea-rags is a regular file", () => {
    rmSync(join(root, PROJECT_CONFIG_DIR_NAME), { recursive: true });
    writeFileSync(join(root, PROJECT_CONFIG_DIR_NAME), "");

    expect(readDeclared()).toBeUndefined();
  });

  it("follows a symlink that leads to a directory", () => {
    mkdirSync(join(root, "shared"));
    writeFileSync(join(root, "shared", "a.yml"), domainFile());
    symlinkSync(join(root, "shared"), domainDir);

    expect(readDeclared()?.ruleSets).toHaveLength(2);
  });

  it("throws on a nested directory, naming it", () => {
    mkdirSync(join(domainDir, "nested"), { recursive: true });

    expect(captureError(readDeclared).file).toBe(join(domainDir, "nested"));
  });

  it.each([
    ["dangling", () => join(root, "gone")],
    ["looping", () => domainDir],
  ])("throws on a %s symlink, naming it", (_case, target) => {
    symlinkSync(target(), domainDir);
    const error = captureError(readDeclared);

    expect(error.file).toBe(domainDir);
    expect(error.message).toContain("symlink");
  });

  it("throws on a regular file, asking for a directory", () => {
    writeFileSync(domainDir, "");
    const error = captureError(readDeclared);

    expect(error.file).toBe(domainDir);
    expect(error.message).toContain("a directory is expected");
    expect(error.hint).toContain("<domain>.yml");
  });
});

describe("ProjectConfigDir#readBoundaryDraft (bd tea-rags-mcp-sb7uw)", () => {
  const DRAFT = 'version: 1\nlayers:\n  a: { paths: ["a/**"], mayDependOn: [] }\n';

  it("reads the draft alone: neither boundaries.yml, a local file nor a domain file", () => {
    const dir = configDir({
      "boundaries.draft.yml": DRAFT,
      "boundaries.yml": "version: 9\n",
      "boundaries.local.yml": "version: 9\n",
    });

    expect(dir.readBoundaryDraft()).toMatchObject({
      ruleSets: [{ source: ".tea-rags/boundaries.draft.yml", layers: [{ name: "a" }] }],
    });
    const withDomain = withDomainFiles({ "a.yml": "version: 9\n" }, { project: null });
    expect(withDomain.readBoundaryDraft()).toBeUndefined();
  });

  it("names the draft and the key of an invalid one", () => {
    const { message } = captureError(() =>
      configDir({ "boundaries.draft.yml": `${DRAFT}extra: 1\n` }).readBoundaryDraft(),
    );

    expect(message).toContain(join(DIR, "boundaries.draft.yml"));
    expect(message).toContain("extra");
  });
});
