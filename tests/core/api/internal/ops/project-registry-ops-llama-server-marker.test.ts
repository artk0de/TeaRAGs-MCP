/**
 * ProjectRegistryOps#editEnv validates the POST-EDIT stamp as a whole for the
 * LLAMA_SERVER_MANAGED marker (bd tea-rags-mcp-irq65, finding A2a): the per-key
 * checks accepted `set-env LLAMA_SERVER_MANAGED=true` on a project whose stamp
 * pins EMBEDDING_PROVIDER=ollama — a stamp the config parser then refuses on
 * every run.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { ProjectRegistryOps } from "../../../../../src/core/api/internal/ops/project-registry-ops.js";
import { InvalidParameterError } from "../../../../../src/core/api/public/errors.js";
import { CollectionRegistry } from "../../../../../src/core/domains/maintenance/registry/collection-registry.js";

describe("ProjectRegistryOps#editEnv — LLAMA_SERVER_MANAGED against the whole stamp", () => {
  let dir: string;
  let ops: ProjectRegistryOps;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "pro-marker-"));
    const repo = join(dir, "repo");
    mkdirSync(repo);
    writeFileSync(join(repo, ".keep"), "");
    ops = new ProjectRegistryOps({ registry: new CollectionRegistry(dir) });
    await ops.register({ path: repo, name: "alpha", env: { EMBEDDING_PROVIDER: "ollama" } });
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  const onDisk = () => new CollectionRegistry(dir).findByName("alpha");

  it("refuses the marker on a stamp pinning another provider, naming the conflict and the fix", () => {
    expect(() => ops.editEnv({ name: "alpha", set: { LLAMA_SERVER_MANAGED: "true" } })).toThrow(InvalidParameterError);
    expect(() => ops.editEnv({ name: "alpha", set: { LLAMA_SERVER_MANAGED: "1" } })).toThrow(
      /EMBEDDING_PROVIDER is "ollama".*unset EMBEDDING_PROVIDER or set it to llama-server/,
    );
    expect(onDisk()?.env).toEqual({ EMBEDDING_PROVIDER: "ollama" });
  });

  it("refuses a provider edit that leaves an existing marker beside another provider", () => {
    ops.editEnv({ name: "alpha", set: { EMBEDDING_PROVIDER: "llama-server", LLAMA_SERVER_MANAGED: "true" } });
    expect(() => ops.editEnv({ name: "alpha", set: { EMBEDDING_PROVIDER: "ollama" } })).toThrow(InvalidParameterError);
  });

  it("accepts the marker together with the fix in one edit", () => {
    ops.editEnv({ name: "alpha", set: { LLAMA_SERVER_MANAGED: "true" }, unset: ["EMBEDDING_PROVIDER"] });
    expect(onDisk()?.env).toEqual({ LLAMA_SERVER_MANAGED: "true" });

    ops.editEnv({ name: "alpha", set: { EMBEDDING_PROVIDER: "llama-server" } });
    expect(onDisk()?.env).toEqual({ LLAMA_SERVER_MANAGED: "true", EMBEDDING_PROVIDER: "llama-server" });
  });

  it("negative: LLAMA_SERVER_MANAGED=false and unrelated edits on the ollama stamp stay accepted", () => {
    ops.editEnv({ name: "alpha", set: { LLAMA_SERVER_MANAGED: "false", INGEST_CHUNK_SIZE: "2000" } });
    expect(onDisk()?.env).toEqual({
      EMBEDDING_PROVIDER: "ollama",
      LLAMA_SERVER_MANAGED: "false",
      INGEST_CHUNK_SIZE: "2000",
    });
  });
});
