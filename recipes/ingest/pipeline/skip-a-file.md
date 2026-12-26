---
when:
  - leave a file out of the index on purpose because of its content
  - a file that failed once is never indexed again
  - handle an error while one file is read, parsed or stored
  - stop indexing files detected as minified bundles or mostly base64 data
  - a file is missing from search and neither status nor logs say why
when_on_review:
  - the diff adds a return, a continue or a skip reason to the code that ingests
    a single file
  - the diff adds or changes a catch block around reading, parsing, chunking or
    storing a file
  - the diff changes the mapping of errors or skip reasons to the quarantine or
    the skipped-file record
what:
  Record every file that ends without chunks (recordDeterministicSkip for a
  verdict on its content, SourceFileIngestor#recordFailure for an error), never
  just return
tags: [ingest, quarantine, error_handling]
paths:
  - "src/core/domains/ingest/pipeline/**"
---

# A file that produces no chunks

| Outcome                                 | Record                                     | Next run           |
| --------------------------------------- | ------------------------------------------ | ------------------ |
| verdict on the content (secret, bundle) | `SkippedFileStore`, a deterministic reason | waits for a change |
| the file cannot be read or parsed       | `QuarantineStore`                          | retried            |
| infrastructure or pipeline error        | `SkippedFileStore#recordRuntimeError`      | retried            |

1. A new content verdict: add the reason to `PreParseSkipReason` and
   `DETERMINISTIC_SKIP_REASONS` in
   `src/core/domains/ingest/pipeline/file-ingestor.ts`.
2. An error: let it reach the catch in `SourceFileIngestor#ingest`.
   `recordFailure` picks the second or third row through
   `classifyQuarantinable`.
3. Do not put a content verdict into the quarantine. It would be parsed again on
   every run for the same answer.

Why: the snapshot listed files that had no points, so change detection called
them unchanged forever. One project lost 63 of 2,018 files this way (bd
tea-rags-mcp-muj77). Deliberate skips without a record look like the same loss
(bd tea-rags-mcp-6xdwe).

Verify: run twice in the test without touching the file and assert whether the
second run picks it up. See `file-processor-skipped-files.test.ts`.
