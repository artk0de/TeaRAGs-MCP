/**
 * `.tea-rags/<name>.yml` + `<name>.local.yml` reader (bd tea-rags-mcp-fl2q.1.1):
 * the local overlay merges over the committed file, and `env` accepts only
 * registry env keys — canonical or deprecated alias, never a secret.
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

function memoryFs(files: Record<string, string>): ProjectConfigDirFs {
  const byPath = new Map(Object.entries(files).map(([name, text]) => [join(DIR, name), text]));
  return { readFile: (path) => byPath.get(path) ?? null };
}

function configDir(files: Record<string, string>): ProjectConfigDir {
  return new ProjectConfigDir(ROOT, memoryFs(files));
}

function captureError(fn: () => unknown): ProjectConfigError {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(ProjectConfigError);
    return error as ProjectConfigError;
  }
  throw new Error("expected ProjectConfigError, nothing was thrown");
}

describe("ProjectConfigDir", () => {
  it("places the directory and file paths under <root>/.tea-rags", () => {
    const dir = configDir({});
    expect(dir.dir).toBe(DIR);
    expect(dir.pathOf("config")).toBe(join(DIR, "config.yml"));
    expect(dir.pathOf("config", true)).toBe(join(DIR, "config.local.yml"));
    expect(dir.pathOf("collections", true)).toBe(join(DIR, "collections.local.yml"));
  });

  it("answers empty config and empty env when the directory is absent", () => {
    const dir = configDir({});
    expect(dir.read("config")).toEqual({});
    expect(dir.readEnv()).toEqual({ env: {}, sourceOf: {} });
  });

  it("stringifies numbers and booleans and records config.yml as the source", () => {
    const dir = configDir({
      "config.yml": "env:\n  INGEST_CHUNK_SIZE: 2000\n  CODEGRAPH_ENABLED: true\n",
    });
    const result = dir.readEnv();
    expect(result.env.INGEST_CHUNK_SIZE).toBe("2000");
    expect(result.env.CODEGRAPH_ENABLED).toBe("true");
    expect(result.sourceOf.INGEST_CHUNK_SIZE).toBe("config.yml");
  });

  it("merges the local env over the base env, local winning on a shared key", () => {
    const dir = configDir({
      "config.yml": "env:\n  INGEST_CHUNK_SIZE: 2000\n  EMBEDDING_MODEL: base-model\n",
      "config.local.yml": "env:\n  EMBEDDING_BASE_URL: http://h:1\n  EMBEDDING_MODEL: local-model\n",
    });
    expect(dir.readEnv()).toEqual({
      env: {
        INGEST_CHUNK_SIZE: "2000",
        EMBEDDING_MODEL: "local-model",
        EMBEDDING_BASE_URL: "http://h:1",
      },
      sourceOf: {
        INGEST_CHUNK_SIZE: "config.yml",
        EMBEDDING_MODEL: "config.local.yml",
        EMBEDDING_BASE_URL: "config.local.yml",
      },
    });
  });

  it("stores a deprecated alias under its canonical key", () => {
    const dir = configDir({ "config.yml": "env:\n  OLLAMA_URL: http://legacy:11434\n" });
    const result = dir.readEnv();
    expect(result.env).toEqual({ EMBEDDING_BASE_URL: "http://legacy:11434" });
    expect(result.sourceOf).toEqual({ EMBEDDING_BASE_URL: "config.yml" });
  });

  it("refuses a secret, naming the key and the file", () => {
    const dir = configDir({ "config.local.yml": "env:\n  OPENAI_API_KEY: sk-123\n" });
    const error = captureError(() => dir.readEnv());
    expect(error.message).toContain("OPENAI_API_KEY");
    expect(error.message).toContain(join(DIR, "config.local.yml"));
    expect(error.message).toContain("secrets are never read from project config");
    expect(error.file).toBe(join(DIR, "config.local.yml"));
  });

  it.each(["DEBUG", "FOO_BAR"])("refuses %s as an unknown key", (key) => {
    const dir = configDir({ "config.yml": `env:\n  ${key}: "1"\n` });
    const error = captureError(() => dir.readEnv());
    expect(error.message).toContain(key);
    expect(error.message).toContain("unknown key");
  });

  it.each([
    ["a list", "env:\n  - INGEST_CHUNK_SIZE\n"],
    ["a scalar", "env: 2000\n"],
  ])("refuses env given as %s", (_shape, text) => {
    const dir = configDir({ "config.yml": text });
    const error = captureError(() => dir.readEnv());
    expect(error.message).toContain("env must be a map");
  });

  it("raises on invalid YAML with the file path instead of answering {}", () => {
    const dir = configDir({ "config.yml": "env:\n  INGEST_CHUNK_SIZE: [unclosed\n" });
    const path = join(DIR, "config.yml");
    const readError = captureError(() => dir.read("config"));
    expect(readError.file).toBe(path);
    expect(readError.message).toContain(path);
    expect(captureError(() => dir.readEnv()).file).toBe(path);
  });

  it("merges nested maps key by key and lets local lists replace base lists", () => {
    const merged = configDir({
      "collections.yml": "collections:\n  docs:\n    include:\n      - docs/**\n      - website/**\n",
      "collections.local.yml": "collections:\n  docs:\n    env:\n      EMBEDDING_MODEL: local-model\n",
    }).read("collections");
    expect(merged).toEqual({
      collections: {
        docs: {
          include: ["docs/**", "website/**"],
          env: { EMBEDDING_MODEL: "local-model" },
        },
      },
    });

    const replaced = configDir({
      "collections.yml": "collections:\n  docs:\n    include:\n      - docs/**\n      - website/**\n",
      "collections.local.yml": "collections:\n  docs:\n    include:\n      - notes/**\n",
    }).read("collections");
    expect(replaced).toEqual({ collections: { docs: { include: ["notes/**"] } } });
  });
});
