/**
 * The filesystem and output seams of `productionLlamaServerAutostartDeps`: the
 * autostart installer writes a unit file into a directory that may not exist
 * yet, reads it back, lists the unit directory (empty when absent), removes the
 * unit idempotently, and prints one line per message.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { productionLlamaServerAutostartDeps } from "../../../src/cli/commands/llama-server-autostart.js";

describe("productionLlamaServerAutostartDeps — filesystem and output", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "autostart-fs-"));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  });

  it("writes a unit under a missing directory, reads and lists it, then removes it twice without error", async () => {
    const deps = productionLlamaServerAutostartDeps();
    const unitDir = join(dir, "LaunchAgents", "nested");
    const unit = join(unitDir, "dev.tea-rags.llama-server.plist");

    expect(deps.listDir(unitDir)).toEqual([]);
    await deps.writeFile(unit, "<plist/>\n");
    expect(deps.exists(unit)).toBe(true);
    expect(deps.readFile(unit)).toBe("<plist/>\n");
    expect(deps.listDir(unitDir)).toEqual(["dev.tea-rags.llama-server.plist"]);

    await deps.removeFile(unit);
    await deps.removeFile(unit);
    expect(deps.exists(unit)).toBe(false);

    await deps.makeDir(join(dir, "logs", "llama"));
    expect(deps.exists(join(dir, "logs", "llama"))).toBe(true);
  });

  it("reads the data dir from TEA_RAGS_DATA_DIR at call time and prints newline-terminated lines", () => {
    vi.stubEnv("TEA_RAGS_DATA_DIR", dir);
    const written: string[] = [];
    vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
      written.push(String(chunk));
      return true;
    });

    const deps = productionLlamaServerAutostartDeps();
    deps.out("installed");

    expect(deps.dataDir).toBe(dir);
    expect(written).toEqual(["installed\n"]);
  });
});
