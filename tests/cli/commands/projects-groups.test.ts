import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import yargs from "yargs";

import { projectsCommand, runGroups, runList, runRegister } from "../../../src/cli/commands/projects.js";
import { CollectionRegistry } from "../../../src/core/domains/maintenance/registry/collection-registry.js";

/**
 * `projects groups` lists the project groups `register_group` writes (bd
 * tea-rags-mcp-v7yya). `projects list --json` stays a bare project array: the
 * groups get their own command instead of reshaping that output.
 */
describe("CLI 'projects groups'", () => {
  let dir: string;
  let out: string[];

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "cli-proj-groups-"));
    process.env.TEA_RAGS_DATA_DIR = dir;
    vi.stubEnv("NO_COLOR", "1");
    out = [];
    vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
      out.push(String(chunk));
      return true;
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    delete process.env.TEA_RAGS_DATA_DIR;
    rmSync(dir, { recursive: true, force: true });
  });

  async function registerProject(name: string): Promise<void> {
    const repo = join(dir, name);
    mkdirSync(repo);
    writeFileSync(join(repo, ".keep"), "");
    await runRegister({ path: repo, name });
  }

  /** Writes the group and drops what registration printed, so assertions read the command's output alone. */
  function writeGroup(name: string, members: string[]): void {
    new CollectionRegistry(dir).setGroup(name, members);
    out.length = 0;
  }

  it("says so when no group exists, and answers an empty object as JSON", () => {
    runGroups({});
    expect(out.join("")).toBe("(no project groups)\n");

    out.length = 0;
    runGroups({ json: true });
    expect(JSON.parse(out.join(""))).toEqual({});
  });

  it("lists every group with its members, sorted by group name", async () => {
    await registerProject("alpha");
    await registerProject("beta");
    writeGroup("stack", ["alpha", "beta"]);
    writeGroup("solo", ["beta"]);

    runGroups({});
    expect(out.join("")).toBe("solo: beta\nstack: alpha, beta\n");

    out.length = 0;
    runGroups({ json: true });
    expect(JSON.parse(out.join(""))).toEqual({ solo: ["beta"], stack: ["alpha", "beta"] });
  });

  it("marks a member no registered project carries", async () => {
    await registerProject("alpha");
    writeGroup("stack", ["alpha", "gone"]);

    runGroups({});
    expect(out.join("")).toBe("stack: alpha, gone (not registered)\n");
  });

  it("leaves 'projects list --json' a bare project array when groups exist", async () => {
    await registerProject("alpha");
    writeGroup("stack", ["alpha"]);
    out.length = 0;

    runList({ json: true });
    const parsed = JSON.parse(out.join("")) as unknown;
    expect(Array.isArray(parsed)).toBe(true);
  });

  it("is reachable as 'projects groups --json'", async () => {
    await registerProject("alpha");
    writeGroup("stack", ["alpha"]);
    out.length = 0;

    await yargs([])
      .command(projectsCommand)
      .exitProcess(false)
      .fail((msg, err) => {
        throw err ?? new Error(msg);
      })
      .parseAsync(["projects", "groups", "--json"]);
    expect(JSON.parse(out.join(""))).toEqual({ stack: ["alpha"] });
  });
});
