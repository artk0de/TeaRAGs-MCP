---
when:
  - connect to the vector database a registered project was indexed into
  - a command for an older project tries a dead local port
  - show, compare or group projects by the bundled or external database they use
  - a project is listed as unreachable although the bundled database is running
  - record which vector database a project was indexed into
when_on_review:
  - the diff adds or changes a read of qdrantUrl or qdrantEmbedded of a registry
    entry
  - the diff adds or changes a write of a registry entry that includes its
    Qdrant backend
what:
  Read the backend of a registry entry through resolveRegistryQdrantBackend and
  write it through registryQdrantBackendFields, never compare qdrantUrl or trust
  qdrantEmbedded inline
triggers:
  - "entry.qdrantUrl ==="
  - "entry.qdrantUrl !=="
  - "entry.qdrantEmbedded ?"
  - "entry.qdrantEmbedded)"
  - "entry.qdrantEmbedded ==="
check: "resolveRegistryQdrantBackend("
tags: [registry, qdrant]
paths:
  - "src/core/domains/maintenance/**"
  - "src/core/api/**"
  - "src/cli/**"
  - "src/mcp/resources/project/**"
  - "src/bootstrap/**"
---

# The Qdrant backend of a registered project

```ts
const backend = resolveRegistryQdrantBackend(entry);
if (backend.kind === "embedded") return EMBEDDED_MARKER;
return backend.kind === "external" ? backend.url : undefined;
```

This is `src/cli/registry-resolver.ts`. The CLI imports the helper from the
`core/api` barrel; its home is
`src/core/domains/maintenance/registry/qdrant-backend-resolution.ts`.

To record a backend, spread `registryQdrantBackendFields(qdrant)` into the
entry. It stores the `embedded` marker instead of the daemon's address.

## Why

The embedded daemon picks a new port at every start. Old entries stored the
address of that moment, some with `qdrantEmbedded` missing or false, so the raw
fields point at a port nobody listens on (bd tea-rags-mcp-2nfdm,
tea-rags-mcp-jo5yj). The helper weighs the version that wrote the entry, the
marker and the shape of the URL, and throws a typed error when they contradict.

Copying both raw fields unchanged from one entry to another is fine: nothing is
interpreted.

## Verify

Test an entry with `http://127.0.0.1:58372` and no `qdrantEmbedded`: it must
resolve to `embedded`.
