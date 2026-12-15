import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  LlamaServerLocalGgufInvalidError,
  LlamaServerLocalGgufManifestCorruptedError,
  LlamaServerPoolProvisionError,
} from "../../../../../src/core/adapters/llama-server/pools/errors.js";
import {
  findLlamaServerLocalGgufImport,
  importLlamaServerLocalGguf,
  llamaServerLocalGgufImportsPath,
  readLlamaServerLocalGgufImports,
  removeLlamaServerLocalGgufImportEntry,
} from "../../../../../src/core/adapters/llama-server/pools/local-gguf-imports.js";
import { writeFakeGguf } from "./fixtures/fake-gguf.js";

const REFERENCE = "brokkai/Muninn-small";
const NOW = new Date("2026-12-15T10:00:00.000Z");

let dataDir: string;
let sourceDir: string;

beforeEach(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "local-gguf-data-"));
  sourceDir = await mkdtemp(join(tmpdir(), "local-gguf-src-"));
});

afterEach(async () => {
  await rm(dataDir, { recursive: true, force: true });
  await rm(sourceDir, { recursive: true, force: true });
});

function sha256Of(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

describe("importLlamaServerLocalGguf", () => {
  it("copies the GGUF under <slug>@local-<sha12>.gguf and records reference, path, sha256, bytes, window", async () => {
    const source = join(sourceDir, "Muninn-small-f16.gguf");
    const bytes = await writeFakeGguf(source, { contextLength: 2048 });
    const sha = sha256Of(bytes);

    const { imported, replaced } = await importLlamaServerLocalGguf({
      dataDir,
      reference: REFERENCE,
      source,
      link: false,
      now: () => NOW,
    });

    const expectedPath = join(dataDir, "models", "gguf", `Muninn-small@local-${sha.slice(0, 12)}.gguf`);
    expect(imported).toEqual({
      reference: REFERENCE,
      path: expectedPath,
      sha256: sha,
      bytes: bytes.length,
      window: 2048,
      importedAt: NOW.toISOString(),
    });
    expect(replaced).toBeUndefined();
    expect(await readFile(expectedPath)).toEqual(bytes);
    expect((await stat(expectedPath)).ino).not.toBe((await stat(source)).ino);
    expect(existsSync(source)).toBe(true);
    expect(llamaServerLocalGgufImportsPath(dataDir)).toBe(join(dataDir, "models", "local-imports.json"));
    expect(await readLlamaServerLocalGgufImports(dataDir)).toEqual([imported]);
    expect(await findLlamaServerLocalGgufImport(dataDir, REFERENCE)).toEqual(imported);
  });

  it("hardlinks with link: true — same inode, no second copy", async () => {
    const source = join(sourceDir, "m.gguf");
    await writeFakeGguf(source, { contextLength: 512 });

    const { imported } = await importLlamaServerLocalGguf({ dataDir, reference: REFERENCE, source, link: true });

    expect((await stat(imported.path)).ino).toBe((await stat(source)).ino);
  });

  it("falls back to a copy with a note when the hardlink crosses devices", async () => {
    const source = join(sourceDir, "m.gguf");
    const bytes = await writeFakeGguf(source, { contextLength: 512 });
    const note = vi.fn();
    const linkFile = vi.fn(async () => {
      throw Object.assign(new Error("EXDEV: cross-device link not permitted"), { code: "EXDEV" });
    });

    const { imported } = await importLlamaServerLocalGguf({
      dataDir,
      reference: REFERENCE,
      source,
      link: true,
      linkFile,
      note,
    });

    expect(linkFile).toHaveBeenCalledOnce();
    expect(await readFile(imported.path)).toEqual(bytes);
    expect((await stat(imported.path)).ino).not.toBe((await stat(source)).ino);
    expect(note).toHaveBeenCalledWith(expect.stringMatching(/cross.*device.*copied|copied.*cross/i));
  });

  it("keeps the Ollama tag out of the file name: nomic-embed-text:latest → nomic-embed-text@local-…", async () => {
    const source = join(sourceDir, "n.gguf");
    await writeFakeGguf(source, { contextLength: 8192 });

    const { imported } = await importLlamaServerLocalGguf({
      dataDir,
      reference: "nomic-embed-text:latest",
      source,
      link: false,
    });

    expect(imported.path).toMatch(/[/\\]nomic-embed-text@local-[0-9a-f]{12}\.gguf$/);
  });

  it("rejects a file that is not a GGUF with a typed error, and writes nothing", async () => {
    const source = join(sourceDir, "model.safetensors");
    await writeFile(source, "not a gguf at all");

    const error = await importLlamaServerLocalGguf({ dataDir, reference: REFERENCE, source, link: false }).catch(
      (e: unknown) => e,
    );

    expect(error).toBeInstanceOf(LlamaServerLocalGgufInvalidError);
    expect((error as LlamaServerLocalGgufInvalidError).code).toBe("INFRA_LLAMA_SERVER_LOCAL_GGUF_INVALID");
    expect(existsSync(llamaServerLocalGgufImportsPath(dataDir))).toBe(false);
    expect(existsSync(join(dataDir, "models", "gguf"))).toBe(false);
  });

  it("rejects a missing file with the same typed error", async () => {
    await expect(
      importLlamaServerLocalGguf({
        dataDir,
        reference: REFERENCE,
        source: join(sourceDir, "absent.gguf"),
        link: false,
      }),
    ).rejects.toBeInstanceOf(LlamaServerLocalGgufInvalidError);
  });

  it("rejects a GGUF without a context length as the no-context-length provisioning failure", async () => {
    const source = join(sourceDir, "m.gguf");
    await writeFakeGguf(source);

    const error = await importLlamaServerLocalGguf({ dataDir, reference: REFERENCE, source, link: false }).catch(
      (e: unknown) => e,
    );

    expect(error).toBeInstanceOf(LlamaServerPoolProvisionError);
    expect((error as LlamaServerPoolProvisionError).failure).toBe("no-context-length");
    expect(await readLlamaServerLocalGgufImports(dataDir)).toEqual([]);
  });

  it("re-import of the same reference replaces the entry, returns the previous one and deletes its file", async () => {
    const first = join(sourceDir, "a.gguf");
    const second = join(sourceDir, "b.gguf");
    await writeFakeGguf(first, { contextLength: 512, salt: "a" });
    await writeFakeGguf(second, { contextLength: 1024, salt: "b" });
    const old = (await importLlamaServerLocalGguf({ dataDir, reference: REFERENCE, source: first, link: false }))
      .imported;

    const { imported, replaced } = await importLlamaServerLocalGguf({
      dataDir,
      reference: REFERENCE,
      source: second,
      link: false,
    });

    expect(replaced).toEqual(old);
    expect(imported.sha256).not.toBe(old.sha256);
    expect(imported.window).toBe(1024);
    expect(existsSync(old.path)).toBe(false);
    expect(await readLlamaServerLocalGgufImports(dataDir)).toEqual([imported]);
  });

  it("keeps imports of other references when one is added or replaced", async () => {
    const source = join(sourceDir, "a.gguf");
    await writeFakeGguf(source, { contextLength: 512 });
    const other = (await importLlamaServerLocalGguf({ dataDir, reference: "custom-model", source, link: false }))
      .imported;

    await importLlamaServerLocalGguf({ dataDir, reference: REFERENCE, source, link: false });

    expect((await readLlamaServerLocalGgufImports(dataDir)).map((i) => i.reference).sort()).toEqual([
      REFERENCE,
      "custom-model",
    ]);
    expect(await findLlamaServerLocalGgufImport(dataDir, "custom-model")).toEqual(other);
  });
});

describe("local GGUF import manifest", () => {
  it("reads as empty when absent", async () => {
    expect(await readLlamaServerLocalGgufImports(dataDir)).toEqual([]);
    expect(await findLlamaServerLocalGgufImport(dataDir, REFERENCE)).toBeUndefined();
  });

  it("refuses a manifest that is not valid JSON with a typed error", async () => {
    await writeFakeGguf(join(sourceDir, "unused.gguf"), { contextLength: 1 });
    const { mkdir } = await import("node:fs/promises");
    await mkdir(join(dataDir, "models"), { recursive: true });
    await writeFile(llamaServerLocalGgufImportsPath(dataDir), "{ not json");

    await expect(readLlamaServerLocalGgufImports(dataDir)).rejects.toBeInstanceOf(
      LlamaServerLocalGgufManifestCorruptedError,
    );
  });

  it("removeLlamaServerLocalGgufImportEntry drops only that reference's entry; absent reference is a no-op", async () => {
    const source = join(sourceDir, "a.gguf");
    await writeFakeGguf(source, { contextLength: 512 });
    await importLlamaServerLocalGguf({ dataDir, reference: REFERENCE, source, link: false });
    await importLlamaServerLocalGguf({ dataDir, reference: "custom-model", source, link: false });

    await removeLlamaServerLocalGgufImportEntry(dataDir, REFERENCE);
    await removeLlamaServerLocalGgufImportEntry(dataDir, "never-imported");

    expect((await readLlamaServerLocalGgufImports(dataDir)).map((i) => i.reference)).toEqual(["custom-model"]);
  });
});
