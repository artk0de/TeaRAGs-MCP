import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  chooseManagedLlamaServerBuild,
  listManagedLlamaServerInstalls,
  parseLlamaCppBuild,
  pruneUnreferencedLlamaCppBuilds,
} from "../../../../../src/core/adapters/llama-server/install/build-currency.js";

const LOCAL_FS = { exists: existsSync, listDir: (p: string) => readdirSync(p) };

describe("parseLlamaCppBuild", () => {
  it("reads the build number of a <build>-<backend> install dir", () => {
    expect(parseLlamaCppBuild("b12032-metal")).toBe(12032);
  });

  it("reads a bare release tag", () => {
    expect(parseLlamaCppBuild("b12032")).toBe(12032);
  });

  it("reads the build number from llama-server --version output, past any log lines", () => {
    expect(parseLlamaCppBuild("version: 0.5.0 (build 11146, commit 7fe450e19)")).toBe(11146);
    expect(parseLlamaCppBuild("ggml_metal_init: found device\nversion: 4589 (7fe450e19)\nbuilt with clang")).toBe(4589);
  });

  it("returns null for garbage, a staging dir name and an empty string", () => {
    expect(parseLlamaCppBuild("not a build")).toBeNull();
    expect(parseLlamaCppBuild(".downloads")).toBeNull();
    expect(parseLlamaCppBuild("")).toBeNull();
  });
});

describe("chooseManagedLlamaServerBuild", () => {
  it("uses the pinned install when present, without installing", () => {
    expect(chooseManagedLlamaServerBuild(["b100-metal", "b12032-metal"], "b12032-metal")).toEqual({
      use: "b12032-metal",
      install: false,
      newerThanPin: false,
    });
  });

  it("installs the pinned build when only older builds are installed", () => {
    expect(chooseManagedLlamaServerBuild(["b100-metal", "b11146-metal"], "b12032-metal")).toEqual({
      use: "b12032-metal",
      install: true,
      newerThanPin: false,
    });
  });

  it("installs the pinned build when nothing is installed", () => {
    expect(chooseManagedLlamaServerBuild([], "b12032-metal")).toEqual({
      use: "b12032-metal",
      install: true,
      newerThanPin: false,
    });
  });

  it("keeps the newest build newer than the pin — never a downgrade, no install", () => {
    expect(chooseManagedLlamaServerBuild(["b100-metal", "b13000-metal", "b12500-metal"], "b12032-metal")).toEqual({
      use: "b13000-metal",
      install: false,
      newerThanPin: true,
    });
  });

  it("ignores another backend's newer build and staging dirs", () => {
    expect(chooseManagedLlamaServerBuild(["b13000-cpu", "b13000-metal.staging", ".downloads"], "b12032-metal")).toEqual(
      { use: "b12032-metal", install: true, newerThanPin: false },
    );
  });
});

describe("pruneUnreferencedLlamaCppBuilds", () => {
  let dataDir: string;
  let root: string;

  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), "build-currency-"));
    root = join(dataDir, "llama.cpp");
  });

  afterEach(() => {
    rmSync(dataDir, { recursive: true, force: true });
  });

  function install(name: string): string {
    const dir = join(root, name, "llama-b1");
    mkdirSync(dir, { recursive: true });
    const binary = join(dir, "llama-server");
    writeFileSync(binary, "");
    return binary;
  }

  it("removes build dirs no pool record references and keeps the referenced ones", async () => {
    const current = install("b12032-metal");
    install("b11146-metal");
    install("b100-cpu");
    mkdirSync(join(root, ".downloads"), { recursive: true });

    const removed = await pruneUnreferencedLlamaCppBuilds(dataDir, [current]);

    expect(removed.sort()).toEqual([join(root, "b100-cpu"), join(root, "b11146-metal")]);
    expect(existsSync(current)).toBe(true);
    expect(existsSync(join(root, "b11146-metal"))).toBe(false);
    expect(existsSync(join(root, ".downloads"))).toBe(true);
  });

  it("removes nothing when every build dir is referenced", async () => {
    const a = install("b12032-metal");
    const b = install("b11146-metal");

    expect(await pruneUnreferencedLlamaCppBuilds(dataDir, [a, b, "/usr/local/bin/llama-server"])).toEqual([]);
    expect(existsSync(a)).toBe(true);
    expect(existsSync(b)).toBe(true);
  });

  it("does not treat a dir whose name only prefixes the referenced one as referenced", async () => {
    const referenced = install("b12032-metal");
    install("b1203-metal");

    expect(await pruneUnreferencedLlamaCppBuilds(dataDir, [referenced])).toEqual([join(root, "b1203-metal")]);
  });

  it("returns nothing when the install root does not exist", async () => {
    expect(await pruneUnreferencedLlamaCppBuilds(dataDir, [])).toEqual([]);
  });

  it("lists the managed installs that hold a llama-server, skipping staging, downloads and empty dirs", () => {
    const pinned = install("b12032-metal");
    mkdirSync(join(root, "b11146-metal"), { recursive: true });
    mkdirSync(join(root, "b13000-metal.staging"), { recursive: true });
    mkdirSync(join(root, ".downloads"), { recursive: true });

    expect(listManagedLlamaServerInstalls(dataDir, LOCAL_FS)).toEqual([{ dir: "b12032-metal", binary: pinned }]);
    expect(listManagedLlamaServerInstalls(join(dataDir, "absent"), LOCAL_FS)).toEqual([]);
  });
});
