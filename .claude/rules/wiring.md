---
paths:
  - "src/bootstrap/**"
  - "src/core/api/internal/composition.ts"
  - "src/core/api/internal/app-factory.ts"
  - "src/core/api/internal/facades/**"
  - "src/core/api/public/app.ts"
  - "src/core/api/tools/**"
---

# DI Wiring Chain

App assembles through single chain. Know where to look when adding/modifying
components.

## Bootstrap → Composition → App → MCP

```
createAppContext(config)          // src/bootstrap/factory.ts
  ├─ QdrantManager                // vector DB client
  ├─ EmbeddingProvider            // ONNX or remote
  ├─ createComposition()          // src/core/api/internal/composition.ts
  │   ├─ TrajectoryRegistry
  │   │   ├─ StaticTrajectory     // structural signals + presets
  │   │   └─ GitTrajectory        // git signals + presets
  │   ├─ Reranker(signals, presets, descriptors)
  │   └─ resolvedPresets
  ├─ SchemaBuilder(reranker)      // generates MCP Zod schemas
  ├─ IngestFacade(qdrant, embeddings, config, ...)
  ├─ ExploreFacade(qdrant, embeddings, reranker, registry, ...)
  └─ createApp(deps) → App        // src/core/api/internal/app-factory.ts
      └─ registerAllTools(server, { app, schemaBuilder })  // src/core/api/tools/
```

## Where to add things

| Adding...               | Touch these files                                                                                                                                                                                     |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| New MCP tool            | `api/tools/`, `api/public/app.ts`, `api/internal/app-factory.ts`, facade                                                                                                                              |
| New derived signal      | `trajectory/{domain}/rerank/derived-signals/` + barrel                                                                                                                                                |
| New rerank preset       | `trajectory/{domain}/rerank/presets/` + barrel                                                                                                                                                        |
| New stats accumulator   | `trajectory/{domain}/stats/<name>.ts` + barrel (update `<domain>StatsAccumulators`). If ingest needs the result by name, add a key to `contracts/types/stats-accumulator.ts` `STATS_ACCUMULATOR_KEYS` |
| New trajectory          | `trajectory/`, `api/internal/composition.ts` (register)                                                                                                                                               |
| New enrichment provider | Provider file + its trajectory's `enrichment` (collected by `TrajectoryRegistry#getAllEnrichmentProviders`)                                                                                           |
| New DTO                 | `api/public/dto/` + barrel                                                                                                                                                                            |
| New facade method       | Facade + `api/public/app.ts` + `api/internal/app-factory.ts` (`createApp`)                                                                                                                            |
| New migration           | `domains/maintenance/migration/{pipeline}_migrations/` + register in migrator                                                                                                                         |

## Key contracts

- `App` interface (`api/public/app.ts`) — only thing MCP tools know about
- `TrajectoryRegistry` — source of truth for signals, presets, filters
- `SchemaBuilder` — derives MCP schemas from Reranker metadata (DIP)
- Facades orchestrate but don't contain business logic
