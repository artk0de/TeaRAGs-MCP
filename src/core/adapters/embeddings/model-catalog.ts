// Copyright (c) 2026 Arthur Korochansky
// SPDX-License-Identifier: MIT

/**
 * The embedding models the installer offers for llama-server, each pinned to a
 * Hugging Face GGUF by revision, sha256 and byte size. `id` is the Hugging Face
 * model id — the value written to EMBEDDING_MODEL and the key the
 * model-dimensions registry knows. Pins come from the Hugging Face API
 * (`/api/models/<repo>/revision/main?blobs=true`), never typed from a card.
 */

import type { EmbeddingPooling } from "../../contracts/types/config.js";
import { downloadVerifiedFile, type NativeAssetDeps, type VerifiedFileSource } from "../native-assets/index.js";
import { EmbeddingModelNotPublishedError } from "./errors.js";

/** One GGUF file on Hugging Face, pinned so a re-upload under the same name cannot change what is fetched. */
export interface EmbeddingModelGgufPin {
  repo: string;
  file: string;
  /** Full 40-hex commit of the Hugging Face repo. */
  revision: string;
  /** Lowercase hex of the file's LFS sha256. */
  sha256: string;
  bytes: number;
}

/** The ONNX build of a catalog model, loaded by the `onnx` provider. */
export interface EmbeddingModelOnnxBuild {
  repo: string;
  /** Path inside the repo; its `_<dtype>` suffix names the quantization. */
  file: string;
}

export interface EmbeddingModelCatalogEntry {
  /** Hugging Face model id — the EMBEDDING_MODEL value. */
  id: string;
  /** `null` = no published GGUF yet; the model cannot be fetched. */
  gguf: EmbeddingModelGgufPin | null;
  /** Absent = no ONNX build was measured for this model. */
  onnx?: EmbeddingModelOnnxBuild;
  /**
   * How token vectors become one vector, for a runtime that does not read it
   * from the weights: llama-server takes it from the GGUF metadata, the ONNX
   * worker has to be told. Absent = the entry states none.
   */
  pooling?: EmbeddingPooling;
  dimensions: number;
  /** Tokens per llama-server slot. */
  window: number;
  /** Programming languages the model card lists, in tea-rags language names. */
  trainedLanguages: readonly string[];
}

export const EMBEDDING_MODEL_CATALOG: readonly EmbeddingModelCatalogEntry[] = [
  {
    id: "jinaai/jina-embeddings-v2-base-code",
    gguf: {
      repo: "ggml-org/jina-embeddings-v2-base-code-Q8_0-GGUF",
      file: "jina-embeddings-v2-base-code-q8_0.gguf",
      revision: "05e79e9a6c8b99491e92ebb28d753268f8601e3c",
      sha256: "3bd1722f09350209aa3ada93df55882666c58194bfbbbe81c30545d731cb4e7a",
      bytes: 172869280,
    },
    dimensions: 768,
    window: 8192,
    trainedLanguages: [
      "assembly",
      "batchfile",
      "c",
      "csharp",
      "cpp",
      "cmake",
      "css",
      "dockerfile",
      "fortran",
      "go",
      "haskell",
      "html",
      "java",
      "javascript",
      "julia",
      "lua",
      "makefile",
      "markdown",
      "php",
      "perl",
      "powershell",
      "python",
      "ruby",
      "rust",
      "sql",
      "scala",
      "shell",
      "typescript",
      "tex",
      "visualbasic",
    ],
  },
  {
    id: "nomic-ai/CodeRankEmbed",
    gguf: {
      repo: "brandtcormorant/CodeRankEmbed-Q8_0-GGUF",
      file: "coderankembed-q8_0.gguf",
      revision: "33bd774d16ed49b07e79e89c192751d11f47fec0",
      sha256: "666db8df27c88570cdc07adca28646260038b8ca65354911d57b936ebf56efaa",
      bytes: 146029792,
    },
    dimensions: 768,
    window: 2048,
    trainedLanguages: ["python", "java", "javascript", "go", "php", "ruby"],
  },
  {
    // No public GGUF: publishing the f16 conversion is a user action. Until it
    // lands here, model choice falls through to CodeRankEmbed.
    id: "brokkai/Muninn-small",
    gguf: null,
    dimensions: 384,
    window: 8192,
    trainedLanguages: [
      "c",
      "cpp",
      "csharp",
      "go",
      "java",
      "javascript",
      "typescript",
      "php",
      "python",
      "rust",
      "scala",
    ],
  },
  {
    // The text model docs collections embed with (model-choice
    // `collectionTypeEmbeddingModel`): a ModernBERT encoder, multilingual, no
    // query/document prefix. The GGUF's metadata sets CLS pooling
    // (`modern-bert.pooling_type = 2`), so llama-server needs no --pooling flag.
    // Slot window 8192 of the model's 32768: a docs chunk never comes near it.
    // No programming languages: no language-share rule ever selects it.
    id: "ibm-granite/granite-embedding-311m-multilingual-r2",
    gguf: {
      repo: "sonalect/granite-embedding-311m-multilingual-r2-GGUF",
      file: "granite-embedding-311m-multilingual-r2-q8_0.gguf",
      revision: "21ff99f6da6081ee9651e1e6a26fa27650b8c4fd",
      sha256: "54c26b869523b870a99c6359775f4c320a0c16d1cdd0ca1446767299c80cd4d5",
      bytes: 345967712,
    },
    dimensions: 768,
    window: 8192,
    trainedLanguages: [],
  },
  {
    // The model recipes collections embed with (model-choice
    // `collectionTypeEmbeddingModel`): a ModernBERT encoder, English only, no
    // query/document prefix. Like the multilingual entry, the GGUF's metadata
    // sets CLS pooling (`modern-bert.pooling_type = 2`), so llama-server needs
    // no --pooling flag. The ONNX file is the measured fp16 build.
    // No programming languages: no language-share rule ever selects it.
    id: "ibm-granite/granite-embedding-english-r2",
    gguf: {
      repo: "mradermacher/granite-embedding-english-r2-GGUF",
      file: "granite-embedding-english-r2.Q8_0.gguf",
      revision: "0b0294d75be1ecfaea0ed5464b7c1cd3e2c15538",
      sha256: "373ac6269efc6d96993a482d0d8c739e66d28551e5e2d57e56810242f8ba1d6f",
      bytes: 160208704,
    },
    onnx: { repo: "onnx-community/granite-embedding-english-r2-ONNX", file: "onnx/model_fp16.onnx" },
    pooling: "cls",
    dimensions: 768,
    window: 8192,
    trainedLanguages: [],
  },
];

export function catalogEntryFor(id: string): EmbeddingModelCatalogEntry | undefined {
  return EMBEDDING_MODEL_CATALOG.find((entry) => entry.id === id);
}

/** The EMBEDDING_MODEL value the `onnx` provider loads a build by: `<repo>-<dtype>`, or the repo for an unquantized file. */
export function onnxEmbeddingModelName({ repo, file }: EmbeddingModelOnnxBuild): string {
  const dtype = /_([a-z0-9]+)\.onnx$/.exec(file)?.[1];
  return dtype === undefined ? repo : `${repo}-${dtype}`;
}

/**
 * The build the `onnx` provider loads for an EMBEDDING_MODEL value. A catalog id
 * may keep its ONNX files in another repository, and a committed collections.yml
 * names one model for every provider; any other value is loaded as written.
 */
export function onnxModelBuildName(model: string): string {
  const build = catalogEntryFor(model)?.onnx;
  return build === undefined ? model : onnxEmbeddingModelName(build);
}

/**
 * How the `onnx` provider pools `model`: what the catalog states, else the
 * configured EMBEDDING_POOLING, else mean. `model` is an EMBEDDING_MODEL value,
 * so an entry is found by its id or by its ONNX repo at any quantization.
 */
export function onnxModelPooling(model: string, configured?: EmbeddingPooling): EmbeddingPooling {
  const entry = EMBEDDING_MODEL_CATALOG.find(
    ({ id, onnx }) => id === model || (onnx && (model === onnx.repo || model.startsWith(`${onnx.repo}-`))),
  );
  return entry?.pooling ?? configured ?? "mean";
}

/** The pinned `resolve/<revision>` download of a GGUF, verified against its LFS sha256. */
export function huggingFaceGgufSource(gguf: EmbeddingModelGgufPin): VerifiedFileSource {
  return {
    url: `https://huggingface.co/${gguf.repo}/resolve/${gguf.revision}/${gguf.file}`,
    sha256: gguf.sha256,
    fileName: gguf.file,
  };
}

/**
 * Download a catalog model's GGUF into `destDir`, sha256-verified and published
 * atomically; returns the file path. An entry without a published GGUF throws
 * before any network call.
 */
export async function downloadEmbeddingModelGguf(
  entry: EmbeddingModelCatalogEntry,
  destDir: string,
  deps: NativeAssetDeps,
): Promise<string> {
  if (entry.gguf === null) throw new EmbeddingModelNotPublishedError(entry.id);
  return downloadVerifiedFile(huggingFaceGgufSource(entry.gguf), destDir, deps);
}
