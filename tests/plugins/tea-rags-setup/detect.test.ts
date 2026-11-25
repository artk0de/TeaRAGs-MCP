import { describe, expect, it } from "vitest";

import { runScript } from "./fixtures.js";

// Every marker detectHarness reads, blanked: a vitest run launched from inside one of
// the harnesses inherits its markers (ZCode stamps ZCODE_PROJECT_DIR on tool processes),
// and the "unknown" baseline must not depend on which shell started the run.
const CLEAN_ENV = {
  CLAUDECODE: undefined,
  CURSOR_AGENT: undefined,
  CODEX_HOME: undefined,
  CODEX_SANDBOX: undefined,
  ZCODE_PROJECT_DIR: undefined,
  ZCODE_PLUGIN_ROOT: undefined,
};

describe("detect.mjs", () => {
  it("reports the host facts as one JSON object", () => {
    const { status, json } = runScript("detect.mjs", [], CLEAN_ENV);
    expect(status).toBe(0);
    expect(json).toMatchObject({
      os: process.platform,
      arch: process.arch,
      harness: "unknown",
      node: { version: process.versions.node, ok: true },
    });
    expect(typeof json.ramGb).toBe("number");
    expect(["metal", "cuda", "rocm", "vulkan", "cpu"]).toContain(json.gpuBackend);
    expect(json).toHaveProperty("teaRags");
    expect(json).toHaveProperty("registered");
  });

  it("reports harness codex when CODEX_HOME is set", () => {
    expect(runScript("detect.mjs", [], { ...CLEAN_ENV, CODEX_HOME: "/tmp/codex" }).json.harness).toBe("codex");
  });

  it("reports harness claude when CLAUDECODE is set", () => {
    expect(runScript("detect.mjs", [], { ...CLEAN_ENV, CLAUDECODE: "1" }).json.harness).toBe("claude");
  });

  it("reports harness claude when CLAUDECODE is set even if CODEX_HOME is exported", () => {
    const env = { ...CLEAN_ENV, CLAUDECODE: "1", CODEX_HOME: "/tmp/codex" };
    expect(runScript("detect.mjs", [], env).json.harness).toBe("claude");
  });

  it("reports harness cursor when CURSOR_AGENT is set even if CODEX_HOME is exported", () => {
    const env = { ...CLEAN_ENV, CURSOR_AGENT: "1", CODEX_HOME: "/tmp/codex" };
    expect(runScript("detect.mjs", [], env).json.harness).toBe("cursor");
  });

  it("reports harness codex when only CODEX_SANDBOX is set", () => {
    expect(runScript("detect.mjs", [], { ...CLEAN_ENV, CODEX_SANDBOX: "seatbelt" }).json.harness).toBe("codex");
  });

  it("reports harness cursor when CURSOR_AGENT is set", () => {
    expect(runScript("detect.mjs", [], { ...CLEAN_ENV, CURSOR_AGENT: "1" }).json.harness).toBe("cursor");
  });

  it("reports harness zcode when ZCODE_PROJECT_DIR is set", () => {
    const env = { ...CLEAN_ENV, ZCODE_PROJECT_DIR: "/tmp/project" };
    expect(runScript("detect.mjs", [], env).json.harness).toBe("zcode");
  });

  it("reports harness zcode when only ZCODE_PLUGIN_ROOT is set, even if CODEX_HOME is exported", () => {
    const env = { ...CLEAN_ENV, ZCODE_PLUGIN_ROOT: "/tmp/plugin", CODEX_HOME: "/tmp/codex" };
    expect(runScript("detect.mjs", [], env).json.harness).toBe("zcode");
  });
});
