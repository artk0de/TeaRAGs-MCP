/**
 * Project Registry barrel.
 *
 * Foundation layer — no domain deps. See
 * docs/superpowers/specs/2026-05-12-project-registry-design.md §3.
 */

export type {
  AutoUpdateRunRecord,
  CollectionEntry,
  ProjectInfo,
  RecordEntryInput,
  RegistryAutoUpdateConfig,
  RegistryFileV1,
  RegistryGitState,
} from "../../../contracts/types/registry.js";
export { loadRegistryFile, saveRegistryFile } from "./registry-file.js";
export { childEntriesOf, isChildEntry } from "./child-entry.js";
export { CollectionRegistry } from "./collection-registry.js";
export { collectionHoldsCodegraphData } from "./codegraph-default-migration.js";
export type { CodegraphDataProbe } from "./codegraph-default-migration.js";
export type { CollectionRegistryOptions } from "./collection-registry.js";
export type { RegistryEnvCodeDefaults, RegistryEnvCodeDefaultsProvider } from "./env-pin-migration.js";
export {
  ADAPTIVE_DEFAULT_ENV_KEYS,
  canonicalRegistryEnvKeys,
  DEDICATED_FIELD_ENV_KEYS,
  isThroughputTunedEnvKey,
  REGISTRY_ENV_ALLOWLIST,
  REGISTRY_ENV_GROUPS,
  registryEnvGroupMembers,
  THROUGHPUT_TUNED_ENV_KEYS,
} from "./env-groups.js";
export type { EnvConsequence, RegistryEnvGroup } from "./env-groups.js";
export {
  applyOperatorEnvPinEdit,
  applyRegistryEnvEdit,
  editRegistryEnv,
  INDEX_RECORDED_ENV_KEYS,
  isIndexRecordedEnvKey,
  parseRegistryEnvBoolean,
} from "./env-edit.js";
export type { RegistryEnvEdit } from "./env-edit.js";
export {
  applyProjectConfigEnv,
  isEmbeddingBindingEnvKey,
  outerEnvForProjectStamp,
  replayRegistryEnv,
} from "./env-replay.js";
export type { ApplyProjectConfigEnvInput, ProjectEnvMode } from "./env-replay.js";
export {
  entriesSharingRepo,
  outerEnvForRegistryEntry,
  pickRegistryEntry,
  pickRegistryEnvSeed,
  projectConfigForEntry,
  overlayOnto,
  replayableRegistryEnv,
  registryStampOf,
  resolveChildCollectionEnv,
  resolveProjectEnv,
  withoutAmbientValues,
} from "./env-resolution.js";
export type { ChildCollectionEnvInput, ChildCollectionEnvResolution, RegistryLookup } from "./env-resolution.js";
export { RegistryQdrantBackendUnresolvedError } from "./errors.js";
export type { RegistryQdrantBackendClaim } from "./errors.js";
export { registryQdrantBackendFields, resolveRegistryQdrantBackend } from "./qdrant-backend-resolution.js";
export type { RegistryQdrantBackend, RegistryQdrantBackendFields } from "./qdrant-backend-resolution.js";
