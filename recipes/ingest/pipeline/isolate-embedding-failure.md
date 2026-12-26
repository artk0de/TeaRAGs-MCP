---
when:
  - one text is too long for the embedding model and the whole batch fails
  - handle an error returned for a batch of texts
  - filter out chunks the model would refuse
  - a single bad chunk makes Ollama answer 400 and the whole batch is lost
  - indexing aborts with input length exceeds context length, can we just cap
    the text
when_on_review:
  - the diff adds or changes error handling around an embedBatch call or in the
    batch handler of ChunkPipeline
  - the diff adds, changes or removes a check or a cut of text by its length
    before it is embedded
  - the diff adds a case to the classification of embedding errors
  - the diff changes how the texts of a failed embedding batch are divided or
    sent again
what:
  Let classifyEmbeddingQuarantinable judge the error and bisect the batch with
  isolateEmbeddingFailures; never add a character limit or resend texts one by
  one
tags: [embedding, quarantine, error_handling]
paths:
  - "src/core/domains/ingest/pipeline/**"
---

# A batch the model refuses

`ChunkPipeline#createBatchHandler` already does this. Extend it there.

1. `classifyEmbeddingQuarantinable`
   (`src/core/domains/ingest/sync/quarantine-classifier.ts`) answers for a
   context overflow and for statuses 400, 413 and 422. For anything else it
   returns `null`: rethrow, so that retry and abort keep working.
2. `ChunkPipeline#isolateEmbeddingFailures` halves the batch and recurses only
   into a half that fails.
3. The single culprit goes to `QuarantineStore#markFailed`. The survivors are
   stored and the handler returns success. That is intended: the pool would
   otherwise retry an error that cannot pass.

Classify a new permanent error in the classifier, not in the handler.

Why no character limit: the model counts tokens. Code takes 3 to 4 characters
per token, minified text about 1, so any limit misses the bad text or drops good
ones.

Why no single resends: two such loops took 417 and 432 seconds in one run, one
of them for a batch error that no single text reproduced (bd
tea-rags-mcp-nu05a).

Verify: `tests/core/domains/ingest/pipeline/chunk-pipeline-quarantine.test.ts`.
