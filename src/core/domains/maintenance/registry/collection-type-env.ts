/**
 * The env a sub-collection's content type decides when its declaration does
 * not (bd tea-rags-mcp-in1yu.6). `resolveChildCollectionEnv` applies it to every
 * run; nothing writes it into `collections.yml`.
 */

import { onnxEmbeddingModelName } from "../../../adapters/embeddings/model-catalog.js";
import { collectionTypeEmbeddingModel } from "../../../adapters/embeddings/model-choice.js";
import {
  isLlamaServerManagedMarkerValue,
  layerEmbeddingEndpointKey,
  LLAMA_SERVER_MANAGED_KEY,
  type EnvLayer,
} from "../../../contracts/llama-server-marker.js";
import type { CollectionContentType } from "../../../contracts/types/project-config.js";
import { EMBEDDING_IDENTITY_KEYS } from "./env-replay.js";

/**
 * Enrichment flags of the type: `docs` and `recipes` have no call graph, so
 * codegraph is off whatever the parent, the ambient env or an own stamp say.
 */
export function collectionTypeFlagEnv(type: CollectionContentType | undefined): Record<string, string> {
  return type === "docs" || type === "recipes" ? { CODEGRAPH_ENABLED: "false" } : {};
}

/**
 * Whether the type picks its own embedding runtime and not only a model: such
 * a collection follows neither its parent's binding nor a change of it.
 */
export function collectionTypeOwnsRuntime(type: CollectionContentType | undefined): boolean {
  return type === "recipes";
}

/**
 * The embedding binding the type decides on a rebuild; empty → the collection
 * takes what its declaration and its parent say.
 *
 * - `docs`: the text model, only when the child itself resolves to the managed
 *   llama-server pool (`childEnv`) and declares no embedding identity.
 * - `recipes`: the type's model on llama-server when the project (`parentEnv`)
 *   runs one, managed or not; on any other provider the ONNX build of that
 *   model. A declared provider or marker decides the runtime instead of the
 *   project's; a declared model, a declared endpoint, or a declared provider
 *   that serves neither build leaves nothing to decide.
 */
export function collectionTypeBindingEnv(
  type: CollectionContentType | undefined,
  declared: EnvLayer,
  resolved: { parentEnv: EnvLayer; childEnv: () => EnvLayer },
): Record<string, string> {
  const model = type === undefined ? undefined : collectionTypeEmbeddingModel(type)?.model;
  if (!model) return {};
  if (!collectionTypeOwnsRuntime(type)) {
    const declaresIdentity = Object.keys(declared).some((key) => EMBEDDING_IDENTITY_KEYS.has(key));
    return !declaresIdentity && isLlamaServerManagedMarkerValue(resolved.childEnv()[LLAMA_SERVER_MANAGED_KEY])
      ? { EMBEDDING_MODEL: model.id }
      : {};
  }
  if (declared.EMBEDDING_MODEL || layerEmbeddingEndpointKey(declared) !== undefined) return {};
  const declaresRuntime =
    Boolean(declared.EMBEDDING_PROVIDER) || isLlamaServerManagedMarkerValue(declared[LLAMA_SERVER_MANAGED_KEY]);
  if (runsLlamaServer(declaresRuntime ? declared : resolved.parentEnv)) return { EMBEDDING_MODEL: model.id };
  if (!model.onnx || (declaresRuntime && declared.EMBEDDING_PROVIDER !== "onnx")) return {};
  return { EMBEDDING_PROVIDER: "onnx", EMBEDDING_MODEL: onnxEmbeddingModelName(model.onnx) };
}

function runsLlamaServer(env: EnvLayer): boolean {
  return env.EMBEDDING_PROVIDER === "llama-server" || isLlamaServerManagedMarkerValue(env[LLAMA_SERVER_MANAGED_KEY]);
}
