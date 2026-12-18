/**
 * ProjectConfigDir and the LLAMA_SERVER_MANAGED marker (bd tea-rags-mcp-irq65,
 * finding A4): one layer carrying the marker beside an endpoint or another
 * provider is a config error naming the conflict and the fix; config.local.yml
 * naming a server outranks a config.yml marker.
 */
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  PROJECT_CONFIG_DIR_NAME,
  ProjectConfigDir,
} from "../../../../src/core/adapters/filesystem/project-config-dir.js";
import { ProjectConfigError } from "../../../../src/core/adapters/filesystem/project-config-errors.js";

const ROOT = "/virtual/project";
const DIR = join(ROOT, PROJECT_CONFIG_DIR_NAME);

function configDir(files: Record<string, string>): ProjectConfigDir {
  const byPath = new Map(Object.entries(files).map(([name, text]) => [join(DIR, name), text]));
  return new ProjectConfigDir(ROOT, { readFile: (path) => byPath.get(path) ?? null });
}

const env = (lines: string[]): string => ["env:", ...lines.map((line) => `  ${line}`)].join("\n");

const collection = (envLines: string[]): string =>
  [
    "collections:",
    "  docs:",
    "    description: Project docs",
    "    type: docs",
    "    include:",
    '      - "docs/**"',
    "    env:",
    ...envLines.map((line) => `      ${line}`),
  ].join("\n");

describe("ProjectConfigDir — LLAMA_SERVER_MANAGED in one layer", () => {
  it("refuses config.yml carrying the marker beside EMBEDDING_BASE_URL, naming both and the fix", () => {
    const dir = configDir({ "config.yml": env(["LLAMA_SERVER_MANAGED: true", "EMBEDDING_BASE_URL: http://h:8091"]) });
    expect(() => dir.readEnv()).toThrow(ProjectConfigError);
    expect(() => dir.readEnv()).toThrow(/LLAMA_SERVER_MANAGED.*EMBEDDING_BASE_URL.*drop/);
  });

  it("refuses config.yml carrying the marker beside EMBEDDING_PROVIDER=ollama", () => {
    const dir = configDir({ "config.yml": env(["LLAMA_SERVER_MANAGED: true", "EMBEDDING_PROVIDER: ollama"]) });
    expect(() => dir.readEnv()).toThrow(/EMBEDDING_PROVIDER is "ollama".*llama-server/);
  });

  it("refuses a collection declaration carrying the marker beside its own endpoint", () => {
    const dir = configDir({
      "collections.yml": collection(["LLAMA_SERVER_MANAGED: true", "EMBEDDING_BASE_URL: http://h:8091"]),
    });
    expect(() => dir.readCollections()).toThrow(ProjectConfigError);
  });

  it("lets config.local.yml naming a server clear the config.yml marker", () => {
    const dir = configDir({
      "config.yml": env(["LLAMA_SERVER_MANAGED: true"]),
      "config.local.yml": env(["EMBEDDING_BASE_URL: http://h:8091"]),
    });
    const { env: merged } = dir.readEnv();
    expect(merged).not.toHaveProperty("LLAMA_SERVER_MANAGED");
    expect(merged.EMBEDDING_BASE_URL).toBe("http://h:8091");
  });

  it("negative: the marker alone, beside llama-server, or set false beside an endpoint is accepted", () => {
    expect(configDir({ "config.yml": env(["LLAMA_SERVER_MANAGED: true"]) }).readEnv().env).toEqual({
      LLAMA_SERVER_MANAGED: "true",
    });
    expect(
      configDir({ "config.yml": env(["LLAMA_SERVER_MANAGED: true", "EMBEDDING_PROVIDER: llama-server"]) }).readEnv()
        .env,
    ).toEqual({ LLAMA_SERVER_MANAGED: "true", EMBEDDING_PROVIDER: "llama-server" });
    expect(
      configDir({ "config.yml": env(["LLAMA_SERVER_MANAGED: false", "EMBEDDING_BASE_URL: http://h:8091"]) }).readEnv()
        .env,
    ).toEqual({ LLAMA_SERVER_MANAGED: "false", EMBEDDING_BASE_URL: "http://h:8091" });
  });

  it("lets a config.local.yml marker clear the config.yml endpoint and provider below it", () => {
    const dir = configDir({
      "config.yml": env(["EMBEDDING_BASE_URL: http://h:8091", "EMBEDDING_PROVIDER: ollama", "INGEST_CHUNK_SIZE: 2000"]),
      "config.local.yml": env(["LLAMA_SERVER_MANAGED: true"]),
    });
    expect(dir.readEnv().env).toEqual({ LLAMA_SERVER_MANAGED: "true", INGEST_CHUNK_SIZE: "2000" });
  });
});
