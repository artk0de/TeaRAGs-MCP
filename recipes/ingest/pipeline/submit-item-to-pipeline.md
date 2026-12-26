---
when:
  - send more chunks into the running indexing pipeline
  - store many new chunks during indexing without one request for each
  - part of the files is missing from the index though the run succeeded
  - a slow embedding server makes the index lose data
  - change how a file's chunks are handed over for embedding
when_on_review:
  - the diff adds or changes a call of addChunk, addUpsert or addDelete
  - the diff changes the handling of backpressure or of the return value around
    such a call
what:
  Submit through ChunkPipeline#addChunk and submit again until it returns true;
  a paused pipeline refuses the item and keeps no copy
tags: [ingest, embedding]
paths:
  - "src/core/domains/ingest/pipeline/**"
---

# Handing an item to the pipeline

```ts
while (!chunkPipeline.addChunk(baseChunk, chunkId, basePath)) {
  await chunkPipeline.waitForBackpressure(BACKPRESSURE_WAIT_MS);
}
result.chunksCreated++;
```

From `SourceFileIngestor#submitChunks` in
`src/core/domains/ingest/pipeline/file-ingestor.ts`.

- `waitForBackpressure` can time out with the pause still on, so one wait and
  one more attempt are not enough. Loop.
- Count the item and record it for enrichment only after it was accepted.
- `BatchAccumulator` behind it collects items and sends a batch when it is full,
  when the oldest item has waited long enough, or on `flush()` at the end of the
  run. Do not add a second buffer in front of it.
- `PipelineManager#addUpsert` and `#addDelete` answer the same way.

## Why

The return value was ignored after a wait that had timed out. A slow embedding
server lost 37–54 % of a project's chunks with exit code 0, while the snapshot
listed every file as indexed (commit d385ab82b).

## Verify

`npx vitest run tests/core/domains/ingest/pipeline/file-processor-backpressure.test.ts`
