import { afterEach, describe, expect, it, vi } from "vitest";
import yargs from "yargs";

import { llamaServerCommand } from "../../../src/cli/commands/llama-server.js";

const addMock = vi.hoisted(() => vi.fn(async () => undefined));

vi.mock("../../../src/cli/commands/llama-server-models.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, runLlamaServerModelsAdd: addMock };
});

afterEach(() => {
  vi.clearAllMocks();
});

async function run(...argv: string[]): Promise<void> {
  await yargs(argv).command(llamaServerCommand).fail(false).parseAsync();
}

describe("llama-server models add wired through yargs", () => {
  it("forwards <reference> <file> with link false by default", async () => {
    await run("llama-server", "models", "add", "brokkai/Muninn-small", "/tmp/m.gguf");

    expect(addMock).toHaveBeenCalledWith(
      { reference: "brokkai/Muninn-small", file: "/tmp/m.gguf", link: false },
      expect.objectContaining({ dataDir: expect.any(String) }),
    );
  });

  it("forwards --link", async () => {
    await run("llama-server", "models", "add", "custom-model", "/tmp/m.gguf", "--link");

    expect(addMock).toHaveBeenCalledWith(
      { reference: "custom-model", file: "/tmp/m.gguf", link: true },
      expect.anything(),
    );
  });

  it("refuses add without the file positional", async () => {
    await expect(run("llama-server", "models", "add", "custom-model")).rejects.toThrow();
    expect(addMock).not.toHaveBeenCalled();
  });
});
