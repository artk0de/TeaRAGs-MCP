// Copyright (c) 2026 Arthur Korochansky
// SPDX-License-Identifier: MIT

/**
 * `<dataDir>/models/local-imports.json` — GGUFs a user imported by hand under a
 * model reference (`tea-rags llama-server models add`), for models with no
 * published GGUF. The reference stays the EMBEDDING_MODEL identity; only the
 * weights come from the imported file, placed under
 * `<dataDir>/models/gguf/<slug>@local-<sha256 first 12>.gguf`.
 */

import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { copyFile, link, mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

import { isGgufFile, readGgufContextLength } from "../../embeddings/llama-server/gguf-metadata.js";
import {
  LlamaServerLocalGgufInvalidError,
  LlamaServerLocalGgufManifestCorruptedError,
  LlamaServerPoolProvisionError,
} from "./errors.js";

export interface LlamaServerLocalGgufImport {
  /** The model reference the file serves — any EMBEDDING_MODEL value. */
  reference: string;
  path: string;
  sha256: string;
  bytes: number;
  /** The GGUF's declared training context length. */
  window: number;
  importedAt: string;
}

interface LlamaServerLocalGgufImportsFile {
  imports: LlamaServerLocalGgufImport[];
}

export interface LlamaServerLocalGgufImportOptions {
  dataDir: string;
  reference: string;
  /** The GGUF to import; left in place. */
  source: string;
  /** Hardlink instead of copying; a cross-device link falls back to a copy with a note. */
  link: boolean;
  now?: () => Date;
  linkFile?: (from: string, to: string) => Promise<void>;
  note?: (line: string) => void;
}

export interface LlamaServerLocalGgufImportOutcome {
  imported: LlamaServerLocalGgufImport;
  /** The earlier import of the same reference this one replaced. */
  replaced?: LlamaServerLocalGgufImport;
}

export function llamaServerLocalGgufImportsPath(dataDir: string): string {
  return join(dataDir, "models", "local-imports.json");
}

/** Every recorded import; none when the manifest does not exist. A corrupt file throws. */
export async function readLlamaServerLocalGgufImports(dataDir: string): Promise<LlamaServerLocalGgufImport[]> {
  const path = llamaServerLocalGgufImportsPath(dataDir);
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  try {
    return (JSON.parse(text) as LlamaServerLocalGgufImportsFile).imports;
  } catch (error) {
    throw new LlamaServerLocalGgufManifestCorruptedError(path, error as Error);
  }
}

export async function findLlamaServerLocalGgufImport(
  dataDir: string,
  reference: string,
): Promise<LlamaServerLocalGgufImport | undefined> {
  return (await readLlamaServerLocalGgufImports(dataDir)).find((localImport) => localImport.reference === reference);
}

/** Replace the manifest atomically: write a sibling temp file, then rename over it. */
async function writeLlamaServerLocalGgufImports(dataDir: string, imports: LlamaServerLocalGgufImport[]): Promise<void> {
  const path = llamaServerLocalGgufImportsPath(dataDir);
  await mkdir(dirname(path), { recursive: true });
  const partial = `${path}.partial`;
  const file: LlamaServerLocalGgufImportsFile = { imports };
  await writeFile(partial, `${JSON.stringify(file, null, 2)}\n`, "utf8");
  await rename(partial, path);
}

/** Drop `reference`'s manifest entry; its file is the caller's to delete. No entry = no-op. */
export async function removeLlamaServerLocalGgufImportEntry(dataDir: string, reference: string): Promise<void> {
  const imports = await readLlamaServerLocalGgufImports(dataDir);
  const kept = imports.filter((localImport) => localImport.reference !== reference);
  if (kept.length !== imports.length) await writeLlamaServerLocalGgufImports(dataDir, kept);
}

/**
 * The file-name stem of a reference: its last path segment without the Ollama
 * tag — the slug `servedModelMatches` looks for in the served GGUF's name.
 */
function localGgufSlugOf(reference: string): string {
  const withoutTag = reference.includes(":") ? reference.slice(0, reference.lastIndexOf(":")) : reference;
  const segment = withoutTag.split("/").at(-1) ?? withoutTag;
  return segment.replace(/[^A-Za-z0-9._-]/g, "_");
}

async function sha256OfFile(path: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

async function existingFileSize(path: string): Promise<number | undefined> {
  try {
    const stats = await stat(path);
    return stats.isFile() ? stats.size : undefined;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

async function placeLocalGguf(o: LlamaServerLocalGgufImportOptions, target: string): Promise<void> {
  if (resolve(o.source) === resolve(target)) return;
  await rm(target, { force: true });
  if (o.link) {
    try {
      await (o.linkFile ?? link)(o.source, target);
      return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error;
      o.note?.(`[llama-server] cannot hardlink ${o.source} cross-device into ${dirname(target)}; copied it instead`);
    }
  }
  await copyFile(o.source, target);
}

/**
 * Validate `source` as a GGUF with a declared context length, place it under
 * `models/gguf/`, and record it for `reference`, replacing (and deleting the
 * file of) an earlier import of the same reference. Refusing a replacement
 * while a pool serves the old file is the caller's: it holds the pool records.
 */
export async function importLlamaServerLocalGguf(
  o: LlamaServerLocalGgufImportOptions,
): Promise<LlamaServerLocalGgufImportOutcome> {
  const bytes = await existingFileSize(o.source);
  if (bytes === undefined) throw new LlamaServerLocalGgufInvalidError(o.source, "no such file");
  if (!(await isGgufFile(o.source))) {
    throw new LlamaServerLocalGgufInvalidError(o.source, "not a GGUF file (no GGUF magic)");
  }
  const window = await readGgufContextLength(o.source);
  if (window === undefined) {
    throw new LlamaServerPoolProvisionError(
      o.reference,
      "no-context-length",
      new Error(`${o.source} declares no context length in its GGUF metadata`),
      "Import a GGUF whose metadata carries <architecture>.context_length — re-convert it with llama.cpp convert_hf_to_gguf.py",
    );
  }
  const sha256 = await sha256OfFile(o.source);
  const target = join(o.dataDir, "models", "gguf", `${localGgufSlugOf(o.reference)}@local-${sha256.slice(0, 12)}.gguf`);
  await mkdir(dirname(target), { recursive: true });
  await placeLocalGguf(o, target);

  const imported: LlamaServerLocalGgufImport = {
    reference: o.reference,
    path: target,
    sha256,
    bytes,
    window,
    importedAt: (o.now?.() ?? new Date()).toISOString(),
  };
  const imports = await readLlamaServerLocalGgufImports(o.dataDir);
  const replaced = imports.find((localImport) => localImport.reference === o.reference);
  const kept = imports.filter((localImport) => localImport.reference !== o.reference);
  await writeLlamaServerLocalGgufImports(o.dataDir, [...kept, imported]);
  const orphaned =
    replaced !== undefined &&
    resolve(replaced.path) !== resolve(target) &&
    !kept.some((localImport) => resolve(localImport.path) === resolve(replaced.path));
  if (orphaned) await rm(replaced.path, { force: true });
  return replaced === undefined ? { imported } : { imported, replaced };
}
