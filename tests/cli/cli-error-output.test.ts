import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import yargs from "yargs";

import { installCliFailHandler, reportCliError } from "../../src/cli/cli-error-output.js";
import { createCli } from "../../src/cli/create-cli.js";
import { TeaRagsError } from "../../src/core/api/public/index.js";

class SampleTypedError extends TeaRagsError {
  constructor(cause?: Error) {
    super({
      code: "CONFIG_VALUE_INVALID",
      message: "model not found",
      hint: "check the model name",
      httpStatus: 400,
      cause,
    });
  }
}

/** A throwaway CLI whose single command rejects with `failure`, wired like production. */
function cliRejectingWith(failure: unknown): ReturnType<typeof yargs> {
  const cli = installCliFailHandler(yargs(["boom"]).scriptName("tea-rags"));
  return cli
    .command(
      "boom",
      "always rejects",
      (y) => y,
      async () => {
        throw failure;
      },
    )
    .strict()
    .exitProcess(false);
}

describe("CLI handler-error output", () => {
  let stderr: string;
  let stdout: string;
  let priorDebug: string | undefined;
  let priorExitCode: typeof process.exitCode;

  beforeEach(() => {
    stderr = "";
    stdout = "";
    priorDebug = process.env.DEBUG;
    priorExitCode = process.exitCode;
    delete process.env.DEBUG;
    process.exitCode = undefined;
    vi.spyOn(process.stderr, "write").mockImplementation((chunk: string | Uint8Array) => {
      stderr += String(chunk);
      return true;
    });
    vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      stderr += `${args.join(" ")}\n`;
    });
    vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
      stdout += `${args.join(" ")}\n`;
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    if (priorDebug === undefined) delete process.env.DEBUG;
    else process.env.DEBUG = priorDebug;
    process.exitCode = priorExitCode;
  });

  it("prints a typed error as exactly two lines, no usage block, exit code 1", async () => {
    await cliRejectingWith(new SampleTypedError())
      .parseAsync()
      .catch(() => undefined);

    expect(stderr).toBe("Error [CONFIG_VALUE_INVALID]: model not found\nHint: check the model name\n");
    expect(stderr + stdout).not.toContain("Options:");
    expect(stderr).not.toContain("    at ");
    expect(process.exitCode).toBe(1);
  });

  it("adds the stack and the cause chain under DEBUG", async () => {
    process.env.DEBUG = "1";
    const root = new Error("registry unreachable");
    await cliRejectingWith(new SampleTypedError(root))
      .parseAsync()
      .catch(() => undefined);

    expect(stderr.startsWith("Error [CONFIG_VALUE_INVALID]: model not found\nHint: check the model name\n")).toBe(true);
    expect(stderr).toContain("    at ");
    expect(stderr).toContain("Caused by:");
    expect(stderr).toContain("registry unreachable");
    expect(process.exitCode).toBe(1);
  });

  it("prints a plain Error as `Error: <message>` without usage or stack", async () => {
    await cliRejectingWith(new Error("disk on fire"))
      .parseAsync()
      .catch(() => undefined);

    expect(stderr).toBe("Error: disk on fire\n");
    expect(stderr + stdout).not.toContain("Options:");
    expect(process.exitCode).toBe(1);
  });

  it("keeps the stack for a plain Error under DEBUG", async () => {
    process.env.DEBUG = "1";
    await cliRejectingWith(new Error("disk on fire"))
      .parseAsync()
      .catch(() => undefined);

    expect(stderr.startsWith("Error: disk on fire\n")).toBe(true);
    expect(stderr).toContain("    at ");
  });

  it("does not print the hint line when the typed error has none", async () => {
    class NoHintError extends TeaRagsError {
      constructor() {
        super({ code: "CONFIG_VALUE_MISSING", message: "no hint here", hint: "", httpStatus: 400 });
      }
    }
    await cliRejectingWith(new NoHintError())
      .parseAsync()
      .catch(() => undefined);

    expect(stderr).toBe("Error [CONFIG_VALUE_MISSING]: no hint here\n");
  });

  it("last-resort reporter prints the same two lines, and only once per error", async () => {
    const failure = new SampleTypedError();
    await cliRejectingWith(failure)
      .parseAsync()
      .catch((error: unknown) => {
        reportCliError(error);
      });

    expect(stderr).toBe("Error [CONFIG_VALUE_INVALID]: model not found\nHint: check the model name\n");
    expect(process.exitCode).toBe(1);
  });

  it("negative: a validation failure (unknown subcommand) still prints usage and the message", async () => {
    const exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
    await createCli(["definitely-not-a-command"])
      .parseAsync()
      .catch(() => undefined);

    expect(stderr).toContain("Options:");
    expect(stderr).toContain("Unknown argument: definitely-not-a-command");
    expect(exit).toHaveBeenCalledWith(1);
  });
});
