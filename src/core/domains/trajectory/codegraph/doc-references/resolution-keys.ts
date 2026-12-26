/**
 * What a doc's stored rows depend on besides its own text (bd
 * tea-rags-mcp-2ni6t): the resolution keys its extraction read, each with the
 * digest of the answer it got.
 *
 * Complete by construction, not by enumeration: the keys are RECORDED from the
 * resolver while the doc is extracted (`createDocReferenceResolver`'s
 * `onResolutionKey`), so every question the extraction asked of the symbol
 * table or the file set is a key — a broken or unresolved mention included,
 * since asking and hearing "nothing" is a lookup too. Extraction is a pure
 * function of the doc's text and those answers, so a doc whose every key still
 * answers the same digest yields the same rows; re-extracting it is waste.
 * `pathExists` (the disk) is outside the model, exactly as it was outside the
 * symbol fingerprint before.
 */
import { createHash } from "node:crypto";

import type { EnvVariableVerdict } from "./env-variable-inventory.js";
import type { DocReferenceResolver, DocResolutionKeyKind, DocSymbolEntry } from "./mention-resolution.js";

/** Collects the keys one doc's extraction hears; inert outside {@link DocResolutionKeyRecorder#capture}. */
export class DocResolutionKeyRecorder {
  private heard: Set<string> | null = null;

  /** The resolver's `onResolutionKey`. */
  readonly hear = (key: string): void => {
    this.heard?.add(key);
  };

  /** Run one doc's extraction and return its value with the sorted keys it heard. */
  async capture<T>(extraction: () => Promise<T>): Promise<{ value: T; keys: string[] }> {
    const outer = this.heard;
    const heard = new Set<string>();
    this.heard = heard;
    try {
      const value = await extraction();
      return { value, keys: [...heard].sort() };
    } finally {
      this.heard = outer;
    }
  }
}

const definitionsAnswer = (entries: readonly DocSymbolEntry[] | undefined): string[] =>
  (entries ?? []).map((entry) => `${entry.symbolId}\u0000${entry.relPath}`);

/** An env verdict's answer; no verdict (reads unavailable) reads like `ignored`, which stores the same rows. */
const envAnswer = (verdict: EnvVariableVerdict | undefined): string[] =>
  verdict?.status === "read"
    ? ["read", verdict.targetRelPath, verdict.inventoryComplete ? "complete" : "partial"]
    : [verdict?.status ?? "ignored"];

/** The answer `resolver` gives to `key` now, as the list of values a resolution can read from it. */
function answerOf(resolver: DocReferenceResolver, kind: DocResolutionKeyKind, argument: string): string[] {
  const { files, symbols } = resolver;
  switch (kind) {
    case "id":
      return definitionsAnswer(symbols.definitionsWithId(argument));
    case "short":
      return definitionsAnswer(symbols.definitionsWithShortName(argument));
    case "file":
      return [files.hasFile(argument) ? "1" : "0"];
    case "dir":
      return [files.hasDir(argument) ? "1" : "0"];
    case "code":
      return [resolver.hasCodeUnder(argument) ? "1" : "0"];
    case "tail":
      return files.filesEndingWith?.(argument) ?? [];
    case "dirTail":
      return files.dirsEndingWith?.(argument) ?? [];
    case "name":
      return files.filesNamed?.(argument) ?? [];
    case "member": {
      const [ownerSymbolId = "", ownerRelPath = "", member = ""] = argument.split("\u0000");
      return [resolver.declaresMember?.(ownerSymbolId, ownerRelPath, member) === true ? "1" : "0"];
    }
    case "tracked": {
      // History unavailable answers its own value: the stored rows were read with the "broken" default.
      const tracked = resolver.everTracked?.(argument);
      return [tracked === undefined ? "?" : tracked ? "1" : "0"];
    }
    case "env":
      return envAnswer(resolver.envVerdict?.(argument));
    case "tree":
      return files.filesUnder?.(argument) ?? [];
    case "codeFree":
      // The doc's own declaration: only its text moves it.
      return ["1"];
  }
}

const KINDS = new Set<string>([
  "id",
  "short",
  "file",
  "dir",
  "tail",
  "dirTail",
  "name",
  "code",
  "member",
  "tracked",
  "env",
  "tree",
  "codeFree",
]);

/**
 * The digest of `key`'s current answer. Order-free: every consumer of a list
 * answer sorts it fully or reads its length, so the sorted set is the answer.
 * A key of an unknown kind digests to `""`, which no stored digest equals — the
 * doc re-extracts rather than trusting a lookup this build cannot replay.
 */
export function resolutionKeyDigest(resolver: DocReferenceResolver, key: string): string {
  const at = key.indexOf("\u0000");
  const kind = key.slice(0, at);
  if (at < 0 || !KINDS.has(kind)) return "";
  return answerDigest(answerOf(resolver, kind as DocResolutionKeyKind, key.slice(at + 1)));
}

/** The digest of an `env` key answered `verdict`, for a completion that builds no resolver. */
export const envVerdictDigest = (verdict: EnvVariableVerdict): string => answerDigest(envAnswer(verdict));

/** Copied before sorting: the file set hands out its own index arrays. */
function answerDigest(answer: readonly string[]): string {
  return createHash("sha256")
    .update([...answer].sort().join("\n"))
    .digest("hex")
    .slice(0, 16);
}
