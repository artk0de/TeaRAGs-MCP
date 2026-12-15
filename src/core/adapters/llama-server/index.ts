// Copyright (c) 2026 Arthur Korochansky
// SPDX-License-Identifier: MIT

/** The llama-server binary: install from the pinned llama.cpp release, and resolve where it lives. */

export { llamaCppInstallRoot, resolveLlamaServerBinary } from "./install/binary.js";
export {
  chooseManagedLlamaServerBuild,
  listManagedLlamaServerInstalls,
  parseLlamaCppBuild,
  pruneUnreferencedLlamaCppBuilds,
  type LlamaServerManagedBuildChoice,
  type LlamaServerManagedInstall,
} from "./install/build-currency.js";
export { detectLlamaServerBackend } from "./install/gpu-backend.js";
export { LlamaServerBinaryMissingError } from "./install/errors.js";
export { downloadLlamaServer, type LlamaServerInstallOptions } from "./install/install.js";
export {
  LLAMA_CPP_BUILD,
  llamaCppAssetsFor,
  type LlamaCppPlatformAssets,
  type LlamaCppReleaseAsset,
  type LlamaServerBackend,
} from "./install/llama-cpp-assets.js";
export {
  LlamaServerAutostartCommandError,
  LlamaServerAutostartUnsupportedPlatformError,
  LlamaServerLocalGgufInvalidError,
  LlamaServerLocalGgufManifestCorruptedError,
  LlamaServerModelInUseError,
  LlamaServerPoolBenchError,
  LlamaServerPoolDimensionsMismatchError,
  LlamaServerPoolLockTimeoutError,
  LlamaServerPoolProvisionError,
  LlamaServerPoolProvisioningError,
  LlamaServerPoolRegistryCorruptedError,
  LlamaServerPoolStartError,
  type LlamaServerPoolProvisionFailure,
} from "./pools/errors.js";
export {
  readCachedPoolInstances,
  writeCachedPoolInstances,
  type LlamaServerPoolBenchCacheKey,
} from "./pools/pool-bench-cache.js";
export { withLlamaServerPoolLock, type LlamaServerPoolLockDeps } from "./pools/pool-lock.js";
export {
  BENCH_CORPUS_SIZE,
  benchPoolThroughput,
  buildPoolBenchCorpus,
  chooseInstanceCount,
  createLlamaServerPoolBenchEmbed,
  defaultPoolBenchMaxInstances,
  type LlamaServerPoolBenchEmbed,
  type LlamaServerPoolThroughputSample,
} from "./pools/pool-bench.js";
export {
  LlamaServerPoolDispatcher,
  type LlamaServerPoolDispatcherDeps,
  type LlamaServerPoolEnsureOutcome,
  type LlamaServerPoolEnsurePhase,
  type LlamaServerPoolEnsureProgress,
  type LlamaServerPoolEnsureResult,
} from "./pools/pool-dispatcher.js";
export {
  buildPoolLaunchArgs,
  LLAMA_SERVER_POOL_LAUNCH_DEFAULTS,
  LlamaServerPools,
  poolLaunchWindowOf,
  type LlamaServerPoolStartOptions,
  type LlamaServerPoolStatus,
  type LlamaServerPoolsDeps,
} from "./pools/llama-server-pools.js";
export {
  findLlamaServerLocalGgufImport,
  importLlamaServerLocalGguf,
  llamaServerLocalGgufImportsPath,
  readLlamaServerLocalGgufImports,
  removeLlamaServerLocalGgufImportEntry,
  type LlamaServerLocalGgufImport,
  type LlamaServerLocalGgufImportOptions,
  type LlamaServerLocalGgufImportOutcome,
} from "./pools/local-gguf-imports.js";
export {
  llamaServerPoolsPath,
  readLlamaServerPoolRecords,
  writeLlamaServerPoolRecords,
  type LlamaServerPoolRecord,
} from "./pools/pool-registry.js";
export {
  productionLlamaServerPoolDispatcher,
  productionLlamaServerPoolProvisionerDeps,
  productionLlamaServerPoolsDeps,
} from "./pools/production-deps.js";
export {
  LlamaServerPoolProvisioner,
  type LlamaServerPoolProvisionerDeps,
  type LlamaServerPoolProvisionEvent,
  type LlamaServerPoolProvisionPhase,
  type LlamaServerPoolProvisionWarning,
  type LlamaServerProvisionedModel,
} from "./pools/pool-provisioner.js";
export {
  isLoopbackPortFree,
  LLAMA_SERVER_POOL_PORT_MAX,
  LLAMA_SERVER_POOL_PORT_MIN,
  pickFreePorts,
} from "./pools/ports.js";
