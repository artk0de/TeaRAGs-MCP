/**
 * A linter config is the project's own code: it can end the process, or leave it
 * with nothing to wait for. Neither may read as a passed check.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  createTemporaryBoundaryProject,
  type TemporaryBoundaryProject,
} from "../../core/adapters/boundary-linters/temporary-boundary-project.js";

const CLI = resolve("src/cli/index.ts");
const TSX = import.meta.resolve("tsx");

describe("boundaries check over a linter config that ends the process", () => {
  let project: TemporaryBoundaryProject;
  let home: string;

  afterEach(() => {
    project.cleanup();
    rmSync(home, { recursive: true, force: true });
  });

  function run(config: string, ...args: string[]) {
    project = createTemporaryBoundaryProject([
      {
        relPath: ".tea-rags/boundaries.yml",
        content: 'version: 1\nlayers:\n  a: { paths: ["a/**"], mayDependOn: [] }\n',
      },
      { relPath: "eslint.config.mjs", content: config },
      { relPath: "a/a.js", content: "export const a = 1;\n" },
    ]);
    symlinkSync(resolve("node_modules"), join(project.root, "node_modules"), "dir");
    home = mkdtempSync(join(tmpdir(), "boundaries-home-"));
    return spawnSync(
      process.execPath,
      ["--import", TSX, CLI, "boundaries", "check", project.root, "--linters-only", ...args],
      {
        encoding: "utf8",
        env: { ...process.env, HOME: home, TEA_RAGS_DATA_DIR: join(home, "data") },
        timeout: 60_000,
      },
    );
  }

  it.each([
    ["calls process.exit(0)", "process.exit(0);\nexport default [];\n"],
    ["awaits something that never settles", "await new Promise(() => {});\nexport default [];\n"],
  ])(
    "exits 2 and prints a JSON object when the config %s (B6)",
    (_name, config) => {
      const { status, stdout, stderr } = run(config, "--json");

      expect(status, stderr).toBe(2);
      expect(JSON.parse(stdout)).toMatchObject({ exitCode: 2, failure: { reason: expect.any(String) } });
      expect(stderr).toMatch(/linter/i);
    },
    90_000,
  );

  it("prints a JSON object for a usage error under --json (B6)", () => {
    const { status, stdout } = run("export default [];\n", "--json", "--no-such-flag");

    expect(status).toBe(2);
    expect(JSON.parse(stdout)).toMatchObject({ exitCode: 2, failure: { reason: expect.any(String) } });
  }, 90_000);

  it.each([["--json=true"], ["--json", "true"]])(
    "does so for %s %s (C5)",
    (...json) => {
      const { status, stdout } = run("export default [];\n", ...json, "--no-such-flag");

      expect(status).toBe(2);
      expect(JSON.parse(stdout)).toMatchObject({ exitCode: 2 });
    },
    90_000,
  );

  it("prints none under --json=false (C5)", () => {
    const { status, stdout } = run("export default [];\n", "--json=false", "--no-such-flag");

    expect(status).toBe(2);
    expect(stdout).toBe("");
  }, 90_000);
});
