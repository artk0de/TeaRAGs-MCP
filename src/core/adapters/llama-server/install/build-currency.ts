// Copyright (c) 2026 Arthur Korochansky
// SPDX-License-Identifier: MIT

/**
 * Keep the managed llama-server on the pinned llama.cpp build, the way the
 * embedded Qdrant manager keeps its binary current: pure decisions over build
 * numbers (parse, choose), plus removal of the `<build>-<backend>` install dirs
 * nothing runs any more. An installed build newer than the pin is kept — never
 * a downgrade.
 */

import { readdir, rm } from "node:fs/promises";
import { join, resolve, sep } from "node:path";

import { findLlamaServerInInstall, llamaCppInstallRoot, type LlamaServerFsProbe } from "../binary.js";

/** Which managed install a pool should run: `use` is a `<build>-<backend>` dir name. */
export interface LlamaServerManagedBuildChoice {
  use: string;
  /** `use` is the pinned build and is not installed yet. */
  install: boolean;
  /** `use` is an installed build newer than the pin. */
  newerThanPin: boolean;
}

/** A managed install dir (`<build>-<backend>`) and the llama-server inside it. */
export interface LlamaServerManagedInstall {
  dir: string;
  binary: string;
}

const INSTALL_DIR_BUILD = /^b(\d+)(?:-[^.]+)?$/;
/** `version: 0.5.0 (build 11146, commit …)`; older releases print `version: 4589 (7fe450e19)`. */
const VERSION_OUTPUT_BUILD = /\bbuild (\d+)\b|^version: (\d+) \(/m;

/** Build number of an install dir (`b12032-metal`), a release tag (`b12032`) or `llama-server --version` output; null otherwise. */
export function parseLlamaCppBuild(dirOrVersion: string): number | null {
  const dir = INSTALL_DIR_BUILD.exec(dirOrVersion);
  if (dir !== null) return Number(dir[1]);
  const version = VERSION_OUTPUT_BUILD.exec(dirOrVersion);
  return version === null ? null : Number(version[1] ?? version[2]);
}

/** `<build>-<backend>` → `-<backend>`; the backend part every candidate must share with the pin. */
function backendSuffixOf(installDir: string): string {
  const dash = installDir.indexOf("-");
  return dash === -1 ? "" : installDir.slice(dash);
}

/**
 * The pinned install when present; else the newest installed build of the same
 * backend when it is newer than the pin; else the pin, to be installed.
 */
export function chooseManagedLlamaServerBuild(installed: string[], pinned: string): LlamaServerManagedBuildChoice {
  if (installed.includes(pinned)) return { use: pinned, install: false, newerThanPin: false };
  const pinnedBuild = parseLlamaCppBuild(pinned) ?? Number.POSITIVE_INFINITY;
  const suffix = backendSuffixOf(pinned);
  let newest: { dir: string; build: number } | undefined = undefined;
  for (const dir of installed) {
    const build = parseLlamaCppBuild(dir);
    if (build === null || backendSuffixOf(dir) !== suffix) continue;
    if (newest === undefined || build > newest.build) newest = { dir, build };
  }
  if (newest !== undefined && newest.build > pinnedBuild) {
    return { use: newest.dir, install: false, newerThanPin: true };
  }
  return { use: pinned, install: true, newerThanPin: false };
}

/** Every `<build>-<backend>` dir under `<dataDir>/llama.cpp/` that holds a llama-server; none when the root is absent. */
export function listManagedLlamaServerInstalls(dataDir: string, fs: LlamaServerFsProbe): LlamaServerManagedInstall[] {
  const root = llamaCppInstallRoot(dataDir);
  let entries: string[];
  try {
    entries = fs.listDir(root);
  } catch {
    return [];
  }
  const installs: LlamaServerManagedInstall[] = [];
  for (const dir of entries) {
    if (!INSTALL_DIR_BUILD.test(dir)) continue;
    const binary = findLlamaServerInInstall(join(root, dir), fs);
    if (binary !== undefined) installs.push({ dir, binary });
  }
  return installs;
}

/**
 * Remove every `<build>-<backend>` dir under `<dataDir>/llama.cpp/` that holds
 * none of `referencedBinaries`; returns the removed dirs. Other entries
 * (`.downloads`, staging dirs) are left alone.
 */
export async function pruneUnreferencedLlamaCppBuilds(
  dataDir: string,
  referencedBinaries: string[],
): Promise<string[]> {
  const root = llamaCppInstallRoot(dataDir);
  let entries: string[];
  try {
    entries = await readdir(root);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const referenced = referencedBinaries.map((binary) => resolve(binary));
  const removed: string[] = [];
  for (const name of entries) {
    if (!INSTALL_DIR_BUILD.test(name)) continue;
    const dir = join(root, name);
    if (referenced.some((binary) => binary.startsWith(`${resolve(dir)}${sep}`))) continue;
    await rm(dir, { recursive: true, force: true });
    removed.push(dir);
  }
  return removed;
}
