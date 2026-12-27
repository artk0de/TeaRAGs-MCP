/** Import, sync and check of a declared boundary policy against the project's own linters (bd tea-rags-mcp-r8hme.55.9). */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, statSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { BoundaryLinterRegistry } from "../../../../../src/core/adapters/boundary-linters/index.js";
import { ProjectConfigDir } from "../../../../../src/core/adapters/filesystem/project-config-dir.js";
import { describeUnfinishedCodegraph } from "../../../../../src/core/api/internal/ops/boundary-graph-readiness.js";
import {
  BOUNDARY_DRAFT_FILE,
  BoundaryLinterOps,
} from "../../../../../src/core/api/internal/ops/boundary-linter-ops.js";
import { resolveBoundaryProjectRoot } from "../../../../../src/core/api/internal/ops/boundary-project-root.js";
import type {
  BoundaryLinterAdapter,
  BoundaryLinterImport,
} from "../../../../../src/core/contracts/types/boundary-linter.js";
import { separateFileLinter, sharedFileLinter } from "../../../adapters/boundary-linters/in-memory-boundary-linters.js";
import {
  createTemporaryBoundaryProject,
  type TemporaryBoundaryProject,
} from "../../../adapters/boundary-linters/temporary-boundary-project.js";

const YML = ".tea-rags/boundaries.yml";
const GENERATED_FILE = ".tea-rags/generated/boundaries.imaginary.json";
const DECLARATION = `version: 1
layers:
  billing: { paths: ["src/billing/**"], mayDependOn: [orders] }
  orders: { paths: ["src/orders/**"], mayDependOn: [] }
`;

let project: TemporaryBoundaryProject;

function projectWith(files: Record<string, string>): string {
  project = createTemporaryBoundaryProject(Object.entries(files).map(([relPath, content]) => ({ relPath, content })));
  return project.root;
}

afterEach(() => {
  project.cleanup();
});

const linterConfig = (loadsBoundaries: boolean) => JSON.stringify({ loadsBoundaries, boundariesOffIn: [] });
const declaredProject = (loadsBoundaries = true): string =>
  projectWith({ [YML]: DECLARATION, "imaginary-linter.json": linterConfig(loadsBoundaries) });

const opsWith = (...adapters: BoundaryLinterAdapter[]) =>
  new BoundaryLinterOps(async () => Promise.resolve(new BoundaryLinterRegistry(adapters)));

const legacyLinter: BoundaryLinterAdapter = {
  ...separateFileLinter,
  id: "legacy",
  detect: () => ({ state: "unsupported", configPath: ".legacyrc", reason: "legacy format" }),
};

const read = (relPath: string): string => readFileSync(join(project.root, relPath), "utf8");

describe("BoundaryLinterOps#sync", () => {
  it("answers undefined when the project declares nothing", async () => {
    const root = projectWith({ "imaginary-linter.json": linterConfig(true) });

    expect(await opsWith(separateFileLinter).sync(root)).toBeUndefined();
    expect(existsSync(join(root, ".tea-rags"))).toBe(false);
  });

  it("creates the missing directories, and the second run writes nothing", async () => {
    const root = declaredProject();
    const ops = opsWith(separateFileLinter);

    expect(await ops.sync(root)).toMatchObject([
      { linterId: "imaginary-separate", state: "rendered", writtenRelPaths: [GENERATED_FILE] },
    ]);
    const { mtimeNs } = statSync(join(root, GENERATED_FILE), { bigint: true });
    expect(await ops.sync(root)).toMatchObject([{ writtenRelPaths: [], verification: { state: "inSync" } }]);
    expect(statSync(join(root, GENERATED_FILE), { bigint: true }).mtimeNs).toBe(mtimeNs);
  });

  it("keeps the hand-written part of a file the linter shares with the user", async () => {
    const root = declaredProject();
    project.writeFiles([{ relPath: "src/billing/package.rules", content: "owner: payments team\n" }]);

    await opsWith(sharedFileLinter).sync(root);

    expect(read("src/billing/package.rules")).toBe(
      "owner: payments team\n# boundaries:begin\ndepends-on orders\n# boundaries:end\n",
    );
  });

  it("tells that the linter does not load the file yet, and never edits the linter's config", async () => {
    const root = declaredProject(false);

    const [synced] = (await opsWith(separateFileLinter).sync(root)) ?? [];

    expect(synced).toMatchObject({
      verification: { state: "notWired", relPaths: ["imaginary-linter.json"] },
      wiringHint: 'Set "loadsBoundaries": true in imaginary-linter.json',
    });
    expect(read("imaginary-linter.json")).toBe(linterConfig(false));
  });

  it("reports an unsupported linter and still serves the others", async () => {
    const root = declaredProject();

    expect(await opsWith(legacyLinter, separateFileLinter).sync(root)).toMatchObject([
      { linterId: "legacy", state: "unsupported", configPath: ".legacyrc", reason: "legacy format" },
      { state: "rendered", writtenRelPaths: [GENERATED_FILE] },
    ]);
  });

  it("keeps the written files when the linter itself cannot run", async () => {
    const root = declaredProject();
    const broken = { ...separateFileLinter, verify: async () => Promise.reject(new Error("config does not load")) };

    expect(await opsWith(broken).sync(root)).toMatchObject([
      { writtenRelPaths: [GENERATED_FILE], verification: { state: "failed", reason: "config does not load" } },
    ]);
  });

  it.each([
    ["a relative path", "../escaped.json"],
    ["an absolute path", join(tmpdir(), "escaped-boundaries.json")],
  ])("refuses to write outside the root through %s, before it writes anything", async (_name, relPath) => {
    const root = declaredProject();
    const escaping: BoundaryLinterAdapter = {
      ...separateFileLinter,
      id: "escaping",
      render: () => ({ files: [{ relPath, content: "x" }], inexpressible: [], wiringHint: "" }),
    };

    await expect(opsWith(separateFileLinter, escaping).sync(root)).rejects.toThrow(/outside the project/);
    expect(existsSync(join(root, GENERATED_FILE))).toBe(false);
  });

  it("refuses a directory that links outside the root, and a dangling link", async () => {
    const root = declaredProject();
    const outside = mkdtempSync(join(tmpdir(), "boundary-outside-"));
    symlinkSync(outside, join(root, ".tea-rags/generated"));
    await expect(opsWith(separateFileLinter).sync(root)).rejects.toThrow(/outside the project/);
    expect(existsSync(join(outside, "boundaries.imaginary.json"))).toBe(false);

    const second = declaredProject();
    mkdirSync(join(second, ".tea-rags/generated"));
    symlinkSync(join(outside, "nothing-here"), join(second, GENERATED_FILE));
    await expect(opsWith(separateFileLinter).sync(second)).rejects.toThrow(/outside the project/);
    expect(existsSync(join(outside, "nothing-here"))).toBe(false);
  });
});

describe("BoundaryLinterOps#checkLinters", () => {
  it("answers undefined when nothing is declared and throws on an invalid declaration", async () => {
    const root = projectWith({});
    expect(await opsWith(separateFileLinter).checkLinters(root)).toBeUndefined();

    project.writeFiles([{ relPath: YML, content: "version: 7\n" }]);
    await expect(opsWith(separateFileLinter).checkLinters(root)).rejects.toThrow(/version: required, must be 1/);
  });

  it("names each linter's state and what to do about it", async () => {
    const root = declaredProject();
    const ops = opsWith(separateFileLinter, legacyLinter);

    expect(await ops.checkLinters(root)).toEqual([
      {
        linterId: "imaginary-separate",
        state: "stale",
        relPaths: [GENERATED_FILE],
        remedy: "Run `tea-rags boundaries sync`",
      },
      { linterId: "legacy", state: "unsupported", configPath: ".legacyrc", reason: "legacy format" },
    ]);

    await ops.sync(root);
    expect(await ops.checkLinters(root)).toMatchObject([{ state: "inSync" }, { state: "unsupported" }]);

    project.writeFiles([{ relPath: "imaginary-linter.json", content: linterConfig(false) }]);
    expect(await ops.checkLinters(root)).toMatchObject([
      { state: "notWired", remedy: 'Set "loadsBoundaries": true in imaginary-linter.json' },
      {},
    ]);
  });

  it("reports a linter that cannot run without hiding the next one", async () => {
    const root = declaredProject();
    const broken = {
      ...separateFileLinter,
      id: "broken",
      verify: async () => Promise.reject(new Error("config does not load")),
    };

    expect(await opsWith(broken, separateFileLinter).checkLinters(root)).toMatchObject([
      { linterId: "broken", state: "failed", reason: "config does not load", remedy: expect.any(String) },
      { linterId: "imaginary-separate", state: "stale" },
    ]);
  });
});

describe("BoundaryLinterOps#staleGeneratedFiles", () => {
  it("compares bytes and never runs the project's linter", async () => {
    const root = declaredProject();
    const verify = vi.fn();
    const importRules = vi.fn();
    const ops = opsWith({ ...separateFileLinter, verify, importRules }, legacyLinter);
    const policy = new ProjectConfigDir(root).readBoundaries() ?? { ruleSets: [] };

    expect(await ops.staleGeneratedFiles(root, policy)).toEqual([
      { linterId: "imaginary-separate", relPaths: [GENERATED_FILE], missingRelPaths: [GENERATED_FILE] },
    ]);
    project.writeFiles([{ relPath: GENERATED_FILE, content: "{}\n" }]);
    expect(await ops.staleGeneratedFiles(root, policy)).toEqual([
      { linterId: "imaginary-separate", relPaths: [GENERATED_FILE] },
    ]);
    project.writeFiles([{ relPath: GENERATED_FILE, content: `${JSON.stringify(policy, null, 2)}\n` }]);
    expect(await ops.staleGeneratedFiles(root, policy)).toEqual([]);
    expect(verify).not.toHaveBeenCalled();
    expect(importRules).not.toHaveBeenCalled();
  });
});

describe("BoundaryLinterOps#importDraft", () => {
  const imported: BoundaryLinterImport = {
    ruleSet: {
      source: "imaginary-linter.json",
      layers: [
        {
          name: "app",
          paths: ["src/app/**"],
          mayDependOn: [{ layer: "core" }, { layer: "lib", typeOnly: true }, { layer: "ui" }],
        },
        { name: "core", paths: ["src/core/*/**"], isolated: true, mayDependOn: [] },
        { name: "lib", paths: ["src/lib/**"], mayDependOn: [] },
        { name: "ui", paths: ["src/ui/**"], mayDependOn: [] },
      ],
      exceptions: [{ from: "src/lib/a.ts", to: "src/ui/b.ts", reason: "legacy" }],
    },
    untranslated: ["ban on lodash", "a rule\nover two lines: [x"],
  };
  const importRules = vi.fn(async () => Promise.resolve(imported));
  const importing: BoundaryLinterAdapter = { ...separateFileLinter, importRules };

  it("writes a draft that reads back as the imported rules, with the usage of each permission", async () => {
    const root = declaredProject();

    const draft = await opsWith(importing).importDraft(root, undefined, {
      countPermissionUses: async () =>
        Promise.resolve([
          { layer: "app", permission: "core", edgeCount: 12 },
          { layer: "app", permission: "lib", edgeCount: 1 },
          { layer: "app", permission: "ui", edgeCount: 0 },
        ]),
    });

    expect(draft).toEqual({
      linterId: "imaginary-separate",
      draftRelPath: BOUNDARY_DRAFT_FILE,
      layerCount: 4,
      untranslated: imported.untranslated,
      usageKnown: true,
    });
    const text = read(BOUNDARY_DRAFT_FILE);
    expect(text).toContain("- core # used by 12 edges\n");
    expect(text).toContain("# used by 1 edge\n");
    expect(text).toContain("- ui # not forbidden, unused\n");
    expect(text).toMatch(/^# .*ban on lodash$/m);
    expect(text).toMatch(/^# .*over two lines: \[x$/m);
    expect(read(YML)).toBe(DECLARATION);

    project.writeFiles([{ relPath: YML, content: text }]);
    expect(new ProjectConfigDir(root).readBoundaries()).toEqual({
      ruleSets: [{ ...imported.ruleSet, source: YML }],
    });
  });

  it("says that the usage is unknown without an index", async () => {
    const root = declaredProject();

    expect(await opsWith(importing).importDraft(root)).toMatchObject({ usageKnown: false });
    expect(read(BOUNDARY_DRAFT_FILE)).toContain("- core # usage unknown\n");
  });

  it("refuses to replace a draft unless forced, before it runs the project's linter", async () => {
    const root = declaredProject();
    project.writeFiles([{ relPath: BOUNDARY_DRAFT_FILE, content: "mine\n" }]);
    importRules.mockClear();

    await expect(opsWith(importing).importDraft(root)).rejects.toThrow(/already exists/);
    expect(importRules).not.toHaveBeenCalled();
    expect(read(BOUNDARY_DRAFT_FILE)).toBe("mine\n");

    await opsWith(importing).importDraft(root, undefined, { force: true });
    expect(read(BOUNDARY_DRAFT_FILE)).toContain("version: 1");
  });

  it("says why there is no linter to import from", async () => {
    const root = declaredProject();
    const second = { ...importing, id: "second" };

    await expect(opsWith(importing, second).importDraft(root)).rejects.toThrow(/imaginary-separate, second/);
    await expect(opsWith(importing).importDraft(root, "nope")).rejects.toThrow(/"nope"/);
    await expect(opsWith(legacyLinter).importDraft(root)).rejects.toThrow(/legacy format/);
    await expect(opsWith().importDraft(root)).rejects.toThrow(/no supported linter/i);
    expect(await opsWith(importing, second).importDraft(root, "second")).toMatchObject({ linterId: "second" });
  });
});

describe("a boundary file that is a link", () => {
  it("is refused, so a sync cannot write over what it points at", async () => {
    const root = declaredProject();
    project.writeFiles([{ relPath: "eslint.config.js", content: "export default [];\n" }]);
    mkdirSync(join(root, ".tea-rags/generated"), { recursive: true });
    symlinkSync(join(root, "eslint.config.js"), join(root, GENERATED_FILE));

    await expect(opsWith(separateFileLinter).sync(root)).rejects.toThrow(/symbolic link/);
    expect(read("eslint.config.js")).toBe("export default [];\n");
  });
});

describe("resolveBoundaryProjectRoot", () => {
  const rootOf = (relPath: string) => resolveBoundaryProjectRoot(join(project.root, relPath));
  const real = (relPath = "") => join(realpathSync(project.root), relPath);

  it("takes the nearest declaration, and stops at a git top level", () => {
    projectWith({
      [YML]: DECLARATION,
      ".git/HEAD": "ref: refs/heads/main\n",
      "src/billing/a.ts": "",
      "vendor/nested/.git/HEAD": "ref: refs/heads/main\n",
      "vendor/nested/src/b.ts": "",
      "worktree/.git": "gitdir: ../.git/worktrees/w\n",
      "worktree/src/c.ts": "",
    });

    expect(rootOf("src/billing")).toBe(real());
    expect(rootOf("src/billing/a.ts")).toBe(real());
    expect(rootOf("vendor/nested/src")).toBe(real("vendor/nested"));
    expect(rootOf("worktree/src")).toBe(real("worktree"));
    expect(rootOf("no-such-dir")).toBeUndefined();
  });

  it("takes the git top level without a declaration, and the given directory outside git", () => {
    projectWith({ "repo/.git/HEAD": "ref: refs/heads/main\n", "repo/src/a.ts": "", "plain/src/b.ts": "" });

    expect(rootOf("repo/src")).toBe(real("repo"));
    expect(rootOf("plain/src")).toBe(real("plain/src"));
  });

  it("takes the nearest draft too when asked for one, and still the root an import writes to (bd tea-rags-mcp-sb7uw)", () => {
    const draftRootOf = (relPath: string) => resolveBoundaryProjectRoot(join(project.root, relPath), { draft: true });
    projectWith({
      ".git/HEAD": "ref: refs/heads/main\n",
      [BOUNDARY_DRAFT_FILE]: DECLARATION,
      "plain/src/a.ts": "",
      [`declared/${YML}`]: DECLARATION,
      [`drafted/${BOUNDARY_DRAFT_FILE}`]: DECLARATION,
      "drafted/src/b.ts": "",
    });

    expect(draftRootOf("plain/src")).toBe(real());
    expect(draftRootOf("declared")).toBe(real("declared"));
    expect(draftRootOf("drafted/src")).toBe(real("drafted"));
    expect(rootOf("drafted/src")).toBe(real());
  });
});

describe("describeUnfinishedCodegraph", () => {
  const status = (file: Record<string, unknown>) => ({
    status: "indexed" as const,
    enrichment: { "codegraph.symbols": { file, chunk: { status: "healthy" } } },
  });

  it.each([{ status: "in_progress" }, { status: "failed" }])("names a graph whose enrichment is $status", (level) => {
    expect(describeUnfinishedCodegraph(status(level) as never)).toContain(level.status);
  });

  // Edges are resolved by the provider's finalize, whose failure is `failed`; the
  // collection-completion hooks (co-change, doc references) add none.
  it("passes a graph whose collection-completion step failed (B3)", () => {
    const level = { status: "degraded", degradedReason: "completion-hook-failed" };

    expect(describeUnfinishedCodegraph(status(level) as never)).toBeUndefined();
  });

  it("names an index run that has not finished, and passes a finished one", () => {
    expect(describeUnfinishedCodegraph({ status: "indexing" })).toContain("indexing");
    expect(describeUnfinishedCodegraph(status({ status: "healthy" }) as never)).toBeUndefined();
    expect(describeUnfinishedCodegraph(status({ status: "degraded", unenrichedChunks: 1 }) as never)).toBeUndefined();
    expect(describeUnfinishedCodegraph({ status: "indexed" })).toBeUndefined();
  });
});

describe("a draft without layers", () => {
  it("says in its header that a layer has to be added before it is saved", async () => {
    const root = projectWith({ "imaginary-linter.json": linterConfig(true) });
    const empty: BoundaryLinterAdapter = {
      ...separateFileLinter,
      importRules: async () =>
        Promise.resolve({ ruleSet: { source: "x", layers: [], exceptions: [] }, untranslated: [] }),
    };

    await opsWith(empty).importDraft(root);

    expect(read(BOUNDARY_DRAFT_FILE)).toMatch(/Add at least one layer/);
    expect(read(BOUNDARY_DRAFT_FILE)).not.toContain("Review it, then save it");
    expect(existsSync(join(root, YML))).toBe(false);
  });
});

describe("BoundaryLinterOps and ESLint configs below the root", () => {
  const eslintChecks = async (files: Record<string, string>) =>
    new BoundaryLinterOps().checkLinters(projectWith({ [YML]: DECLARATION, ...files }));

  it.each<[string, Record<string, string>]>([
    ["a test fixture, even one a layer owns", { "tests/fixtures/app/eslint.config.js": "" }],
    [
      "an example, even one a layer owns",
      { "examples/demo/.eslintrc.json": "{}", "examples/demo/src/billing/a.js": "" },
    ],
    ["test data no layer owns", { "testdata/x/package.json": '{ "eslintConfig": {} }', "testdata/x/a.js": "" }],
    [
      "a directory whose scripts no layer owns",
      { "frontend/.eslintrc.json": "{}", "frontend/app.js": "", "src/billing/invoice.py": "" },
    ],
    ["a directory with no script at all", { "frontend/eslint.config.js": "" }],
  ])("answers nothing for a stray config in %s", async (_case, files) => {
    expect(await eslintChecks(files)).toEqual([]);
  });

  it.each<[string, string, Record<string, string>]>([
    [
      "a directory whose scripts a layer owns, however deep",
      "frontend/.eslintrc.json",
      { "frontend/.eslintrc.json": "{}", "frontend/a/b/c/d/e/f/view.tsx": "" },
    ],
    [
      "a monorepo's packages",
      "packages/web/eslint.config.js",
      { "packages/web/eslint.config.js": "", "packages/web/src/index.ts": "" },
    ],
  ])("says why it cannot serve %s", async (_case, configPath, files) => {
    const declaration = `version: 1
layers:
  web: { paths: ["frontend/**", "packages/web/**"], mayDependOn: [] }
`;
    expect(await eslintChecks({ ...files, [YML]: declaration })).toMatchObject([
      { linterId: "eslint", state: "unsupported", configPath },
    ]);
  });

  it("counts a layer that only a domain's own declaration names", async () => {
    const checks = await eslintChecks({
      "frontend/.eslintrc.json": "{}",
      "frontend/src/view.js": "",
      ".tea-rags/boundaries/frontend.yml":
        'version: 1\nroot: frontend\nlayers:\n  views: { paths: ["frontend/src/**"], mayDependOn: [] }\n',
    });

    expect(checks).toMatchObject([{ state: "unsupported", configPath: "frontend/.eslintrc.json" }]);
  });
});
