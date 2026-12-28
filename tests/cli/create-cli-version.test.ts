import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * `tea-rags --version` (bd tea-rags-mcp-1phkd).
 *
 * Left to guess, yargs reads the package.json above the `node_modules` that
 * holds yargs itself — in an npm install that is the CONSUMER's package.json,
 * not ours. The repo checkout cannot show this (both are the same file), so the
 * suite runs `createCli` over a real copy of yargs installed next to an
 * unrelated package.json.
 */
const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const ownVersion = (JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf-8")) as { version: string }).version;

const consumerRoot = mkdtempSync(join(tmpdir(), "tea-rags-consumer-"));
const consumerModules = join(consumerRoot, "node_modules");

function installHoistedYargs(): string {
  writeFileSync(join(consumerRoot, "package.json"), JSON.stringify({ name: "consumer", version: "0.0.1-consumer" }));
  mkdirSync(consumerModules);
  const repoModules = join(repoRoot, "node_modules");
  const installed = join(consumerModules, "yargs");
  cpSync(join(repoModules, "yargs"), installed, { recursive: true });
  // Its dependencies only need to resolve; where they sit does not matter.
  for (const name of readdirSync(repoModules)) {
    if (name !== "yargs" && !name.startsWith(".")) symlinkSync(join(repoModules, name), join(consumerModules, name));
  }
  return pathToFileURL(join(installed, "index.mjs")).href;
}

const installedYargs = installHoistedYargs();

async function runCli(flag: string): Promise<string> {
  const { createCli } = await import("../../src/cli/create-cli.js");
  return new Promise<string>((resolve) => {
    void createCli([])
      .exitProcess(false)
      .fail(() => undefined)
      .parse(flag, (_err: Error | null, _argv: unknown, output: string) => {
        resolve(output ?? "");
      });
  });
}

describe("createCli --version in an npm install layout", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.doMock("yargs", async () => import(/* @vite-ignore */ installedYargs));
    vi.doUnmock("../../src/cli/update-check/version-source.js");
  });

  afterAll(() => {
    rmSync(consumerRoot, { recursive: true, force: true });
  });

  it("prints the version of this package, not of the package.json it was installed beside", async () => {
    await expect(runCli("--version")).resolves.toBe(ownVersion);
  });

  describe("when this package's own version cannot be read", () => {
    beforeEach(() => {
      vi.doMock("../../src/cli/update-check/version-source.js", () => ({
        PackageJsonVersionSource: class {
          getCurrent(): string {
            throw new Error("package.json is unreadable");
          }
        },
      }));
    });

    it("answers --version with the reason instead of another package's version", async () => {
      await expect(runCli("--version")).resolves.toBe("unknown (package.json is unreadable)");
    });

    it("keeps the other commands working", async () => {
      await expect(runCli("--help")).resolves.toMatch(/\bdoctor\b/);
    });
  });
});
