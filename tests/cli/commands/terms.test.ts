/**
 * `tea-rags terms validate [path]`: judges a terms file by the same parser the
 * readers use, with no index, Qdrant, embedding server or config.
 */

import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { runTermsValidate } from "../../../src/cli/commands/terms.js";
import { createCli } from "../../../src/cli/create-cli.js";

const VALID = `business:
  - { term: silo, means: code of one author }
technical:
  - { term: signals, means: stored values }
  - { term: preset, means: named weights }
`;

describe("tea-rags terms validate", () => {
  let base: string;
  let stdout: string[];
  const printed = () => stdout.join("");

  beforeEach(() => {
    base = realpathSync(mkdtempSync(join(tmpdir(), "cli-terms-")));
    mkdirSync(join(base, ".git"));
    mkdirSync(join(base, ".tea-rags"));
    stdout = [];
    vi.stubEnv("NO_COLOR", "1");
    vi.spyOn(process, "cwd").mockReturnValue(base);
    vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
      stdout.push(String(chunk));
      return true;
    });
    process.exitCode = undefined;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    process.exitCode = undefined;
    rmSync(base, { recursive: true, force: true });
  });

  it("reads the current project's table from a subdirectory and counts each section", () => {
    writeFileSync(join(base, ".tea-rags", "terms.yml"), VALID);
    mkdirSync(join(base, "src"));
    vi.spyOn(process, "cwd").mockReturnValue(join(base, "src"));

    runTermsValidate({});

    expect(printed()).toContain("ok ");
    expect(printed()).toContain("business: 1, technical: 2, misc: 0");
    expect(process.exitCode).toBeUndefined();
  });

  it("reports the field and the reason of a named file and exits 1", () => {
    writeFileSync(join(base, "draft.yml"), "technical:\n  - { term: a }\n");

    runTermsValidate({ path: "draft.yml" });

    expect(printed()).toContain("draft.yml: technical[0].means: required");
    expect(process.exitCode).toBe(1);
  });

  it("fails on a file that is not there", () => {
    runTermsValidate({});

    expect(printed()).toContain("file: does not exist");
    expect(process.exitCode).toBe(1);
  });

  it("fails on a path that cannot be read as a file", () => {
    runTermsValidate({ path: ".tea-rags" });

    expect(printed()).toContain("file: cannot be read");
    expect(process.exitCode).toBe(1);
  });

  it("prints the counts or the refusal as JSON", () => {
    writeFileSync(join(base, "good.yml"), VALID);
    runTermsValidate({ path: "good.yml", json: true });
    expect(JSON.parse(printed())).toEqual({
      valid: true,
      path: "good.yml",
      counts: { business: 1, technical: 2, misc: 0 },
    });

    stdout = [];
    writeFileSync(join(base, "bad.yml"), "other: []\n");
    runTermsValidate({ path: "bad.yml", json: true });
    expect(JSON.parse(printed())).toEqual({
      valid: false,
      path: "bad.yml",
      field: "other",
      reason: expect.stringContaining("unknown section"),
    });
    expect(process.exitCode).toBe(1);
  });

  it("is registered on the CLI", async () => {
    writeFileSync(join(base, ".tea-rags", "terms.yml"), VALID);

    await createCli(["terms", "validate"]).exitProcess(false).parseAsync();

    expect(printed()).toContain("business: 1, technical: 2, misc: 0");
  });
});
