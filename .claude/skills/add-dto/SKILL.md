---
name: add-dto
description:
  Request/response shape exposed via public API to MCP tools, lives in
  api/public/dto. Triggers on "add DTO", "new request type for X tool", "add
  response shape", "новый DTO для tool'а". NOT for internal types — those live
  in contracts/, not public API surface.
---

# Add DTO to public/dto

Add request/response types for new or existing MCP endpoint.

## Step 1: Determine the domain

DTOs grouped by domain in `src/core/api/public/dto/`:

| Domain file     | Contains                                                                     |
| --------------- | ---------------------------------------------------------------------------- |
| `explore.ts`    | Search request/response types (SemanticSearchRequest, ExploreResponse, etc.) |
| `ingest.ts`     | Indexing types (IndexOptions, IndexStats, ChangeStats, etc.)                 |
| `collection.ts` | Collection CRUD types (CreateCollectionRequest, CollectionInfo)              |
| `document.ts`   | Document add/delete types (AddDocumentsRequest, DeleteDocumentsRequest)      |

More domain files exist (`graph.ts`, `metrics.ts`, `registry.ts`, `review.ts`,
…) — check `dto/` first. New DTO fits no existing domain → create
`dto/<domain>.ts`, add re-export to `dto/index.ts`.

## Step 2: Define the DTO

Add interface to appropriate domain file. Rules:

- **Request types** end with `Request` (e.g., `SemanticSearchRequest`)
- **Response types** specific (e.g., `ExploreResponse`, `CollectionInfo`) — no
  generic `Response` suffix
- **Extend shared types** when applicable:
  - `CollectionRef` — endpoints accepting `collection` or `path`
  - `TypedFilterParams` — endpoints with trajectory filters
- **No logic** — DTOs pure data shapes (interfaces only, no classes)
- **Import only from** contracts/ types or sibling `dto/*` files if needed
  (e.g., `RankingOverlay`)

## Step 3: Export from barrel

1. Add the type name to the `export type { ... } from "./<domain>.js"` list in
   `src/core/api/public/dto/index.ts`
2. Add it to the named re-export list in `src/core/api/public/index.ts`
3. Add it to the named re-export list in `src/core/api/index.ts`

Barrels re-export by name — a new type in an existing domain file is NOT
re-exported until its name is added to each list.

## Step 4: Verify

```bash
npx tsc --noEmit
```

`mcp` imports the new DTO from the `core/api/public/index.js` contract surface;
`cli` may also use the `core/api/index.js` assembly barrel (see
`domain-boundaries.md` — Consumer surface rule).
