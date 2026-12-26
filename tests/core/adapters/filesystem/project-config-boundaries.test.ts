/**
 * Declared layer boundaries of `.tea-rags/boundaries.yml`: what parses into a
 * `BoundaryPolicy`, and every malformed declaration that must be loud instead
 * of switching a rule off.
 */
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  PROJECT_CONFIG_DIR_NAME,
  ProjectConfigDir,
  type ProjectConfigDirFs,
} from "../../../../src/core/adapters/filesystem/project-config-dir.js";
import { ProjectConfigError } from "../../../../src/core/adapters/filesystem/project-config-errors.js";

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
