# adapters/qdrant — the model-mixing guard, its weight canary, and the marker-catch rethrow

## Invariants

- **`readOrCreateMarker`'s catch DISABLES the guard, and its
  `EmbeddingModelMismatchError` rethrow is the only way out of it.** Every error
  raised inside that try block is converted into "guard disabled for this
  collection": the catch returns `undefined`, `decideVerdict` caches
  `model: null` (its `marker === undefined` arm), and the collection asserts
  nothing from then on. The sole exemption is the uncommented first line of the
  catch, `if (error instanceof EmbeddingModelMismatchError) throw error;`
  (`EmbeddingModelGuard#readOrCreateMarker`), and nothing exercises it — every
  mismatch case in `tests/core/adapters/qdrant/embedding-model-guard.test.ts` is
  decided in `decideVerdict`, after the marker read has already returned. Why: a
  throw that a later edit adds anywhere inside that try — a stricter marker
  parse, a new consistency check — is swallowed by the same catch, and the
  collection drops out of the guard with the suite still green. A new failure
  that must reach the caller needs its own arm beside that rethrow, or it
  belongs outside the try.

- **`invalidateAll()` reaches the guard through a slot in the composition root,
  and the slot is not incidental.** `buildEmbeddingBinding`
  (`bootstrap/embedding-binding.ts`) declares `modelGuardSlot`, then arms the
  `onFallbackSwitch` hook of an `OllamaEmbeddings` provider to call
  `modelGuardSlot.current?.invalidateAll()`; only after that is the guard
  constructed (`new EmbeddingModelGuard(…)`) and dropped into the slot
  (`modelGuardSlot.current = modelGuard`). The handler must be armed first
  because any provider call made before the guard is constructed can trigger a
  failover — a handler closing over `modelGuard` directly would reference it
  inside its temporal dead zone. The endpoint decision is lazy
  (`OllamaEmbeddings#resolveEndpoint`, on first embed / model info / health
  check), so today it lands after the guard exists; the slot keeps that an
  ordering nobody has to preserve by hand. An edit must keep the handler reading
  `modelGuardSlot.current` at fire time and never capture the guard.

- **There is one guard per embedding IDENTITY, not one per process.** A
  collection is checked by the guard built beside the provider that embeds for
  it — the one `RegistryCollectionEmbeddingsResolver#forCollection`
  (`bootstrap/`) resolves from its registry entry, the process guard only for a
  collection whose entry records no model, or whose stamp does not parse (then
  announced once and kept for the status surface; a stamp marking a managed pool
  fails the search instead). So `currentModel` is the REGISTRY model, and a
  server env naming another model is not a mismatch (bd tea-rags-mcp-b91f5).
  Why: comparing a marker against the process model made every project indexed
  with a second model unsearchable from a server configured for the first; a new
  caller of `ensureMatch` must take its guard from the collection's binding,
  never from the process slot.

- **`recordModel` writes the cache; the marker point is created by the indexing
  lease.** `CollectionOps#create` calls `recordModel` immediately after
  `createCollection`, and the marker is first written by
  `storeIndexingMarker(…, complete=false, …)` in
  `IndexPipeline#setupCollection`, which publishes the lease as soon as the
  collection exists. `BaseIndexingPipeline#sealRun` — which closes every return
  of both `IndexPipeline#indexCodebase` (its seal in
  `IndexPipeline#executeIndexLeg`) and `ReindexPipeline#reindexChanges` — passes
  `complete=true`: it UPDATES that marker, it never creates it. The two creation
  paths are DISJOINT: `create_collection` (`createApp` → `CollectionOps#create`)
  is `recordModel`'s only caller, while an index run creates its collection and
  the lease directly (`IndexPipeline#setupCollection`) and never touches the
  guard — that collection's verdict is first cached on its first `ensureMatch`,
  not at creation. Reading either path off the completing calls puts the
  creation in the wrong place entirely.

- **A cache reset is the only thing that can forget weight drift.** The name
  verdict is re-derived on every assert; the canary verdict survives only as the
  stored reason string, so `invalidate` / `invalidateAll` discard the sole
  record of it and the next `ensureMatch` pays a fresh embed to find it again.
  The reasoning is the `EmbeddingModelVerdict` docblock in
  `embedding-model-guard.ts`.

- **One check per collection, and a verdict never lands behind the invalidation
  meant to clear it.** `EmbeddingModelGuard#startCheck` carries both halves —
  registration before the first await, identity compare on each settle path.
  Read its docblock before touching either.

- **The create path withholds a clean verdict when the canary embed failed; the
  read path caches through it.** `cacheable` (the `createdNow` return and the
  read-path return of `EmbeddingModelGuard#decideVerdict`) is what expresses the
  asymmetry; the reasoning is the `EmbeddingModelGuard#embedCanary` docblock.

- **A provider that is DOWN travels as data, never as a throw inside the
  guard.** `EmbeddingModelGuard#embedCanary` never throws; a failure that
  `isProviderRecoveryWaitSpent` (`adapters/embeddings/errors.ts`) or
  `isEmbeddingProviderUnavailable` recognises comes back as `providerOutage` on
  the check's settlement, uncached, and `ensureMatch` throws it only for a
  caller that passed `failOnProviderOutage` AND the outage concerns it
  (`outageConcernsCaller`: the provider already spent its wait, or the canary
  ran under a recovery budget no shorter than the caller's `maxRecoveryWaitMs`)
  — a caller that embeds right after the check and would otherwise wait the
  provider's recovery budget out a second time (bd tea-rags-mcp-umatc). A caller
  that only reads the index omits the option and is never blocked. Keep the
  outage out of the marker try: thrown there, the marker-catch above would turn
  it into "guard disabled".

- **Two marker-shape rules to know before editing `readOrCreateMarker`:** the
  canary is folded into the payload of the create upsert rather than written by
  a `setPayload` behind it (the `payload` literal in
  `EmbeddingModelGuard#readOrCreateMarker`, reasoning in the comment above it),
  and the created marker's zero vector is sized from the collection rather than
  from `this.dimensions` (`zeroVector` from `collectionInfo.vectorSize`,
  reasoning in the comment above it).

## Mechanics

- **`EMBEDDING_CANARY_MIN_COSINE = 0.999` is PROVISIONAL, not a design
  decision.** Its docblock in `contracts/constants.ts` states that the
  cross-endpoint agreement it assumes has not been measured, that the
  measurement is the user-gated C4 step (bd `tea-rags-mcp-ie819`), and that a
  lower measured value is to be recorded there with the constant lowered to it
  minus 0.001. Do not treat 0.999 as design until ie819 measures it, and do not
  derive a second threshold from it meanwhile. The comparison itself is
  `similarity < EMBEDDING_CANARY_MIN_COSINE`
  (`EmbeddingModelGuard#compareCanary`) — strictly below.

- **`EMBEDDING_CANARY_TEXT` is frozen, and its docblock in
  `contracts/constants.ts` says why.** The marker point id is
  `INDEXING_METADATA_ID` (`contracts/constants.ts`).

- **The canary is also what holds an index to its pooling and document prefix.**
  It is embedded through `EmbeddingProvider#embed`, the document side, so a
  changed `EMBEDDING_POOLING` or `EMBEDDING_DOCUMENT_PREFIX` moves the vector
  under an unchanged model name. A query prefix never reaches it
  (`queryEmbeddingProvider`). Embedding the canary on the query side would
  silently drop that check.

- **The guard's answer to a width difference is `0`, not NaN.**
  `EmbeddingModelGuard#compareCanary` compares the two lengths before calling
  `cosine` and scores a mismatch as zero, which then fails the threshold. That
  `cosine` leaves the length question to its callers at all is the `cosine`
  docblock in `primitives/math/vector-math.ts` — the contract lives there, and
  the guard is one of the two callers it names.

- **Entry points and what each costs.** `ensureMatch` — six call sites:
  `ExploreOps#embedQuery` (the search path), `ExploreOps#resolveAndGuard`,
  `RecipeOps#scoredRecipes`, `DocumentOps#add`,
  `IndexingOps#tryIncrementalIndex`, `WorktreeSeedOps#cloneClaimed`,
  cache-served after the first. `invalidate(collectionName)` — one caller,
  `IndexingOps#clear` (clear index). `invalidateAll()` — the failover hook only.
  Everything else is served from `this.cache`, so the steady-state cost is one
  Qdrant read plus one canary embed per collection per process. A `nameOnly`
  call (a tool that embeds nothing) never embeds and never caches: it answers
  from a cached verdict, or reads the marker's name — one Qdrant read per call
  until an embedding caller has cached the full verdict.

- **Exact matching on the `text`-indexed payload keys goes through
  `filters/text-indexed-exact.ts`** (lands in D1). Every key in
  `TEXT_INDEXED_KEYS` carries a `text` index (looped in
  `SchemaManager#initializeSchema`) and nothing else: Qdrant keeps one index per
  key, so the `keyword` index schema v4 once put on `relativePath` was replaced
  by the v5 text index, and new collections never get it
  (`SchemaManager#initializeSchema`, bd tea-rags-mcp-ivp12).

- **Path-SET membership asks the gate before it may name `relativePathExact`.**
  The keyword-indexed twin of `relativePath` (contract
  `contracts/relative-path-exact.ts`) serves a whole path set as one MatchAny
  (`filters/relative-path-exact.ts#relativePathExactFilter`), but only where
  `RelativePathExactCapability#isServed` — reached as
  `QdrantManager#servesRelativePathExact`, or injected into `QdrantPointStore` —
  says yes: the collection's stamped schema version reached
  `RELATIVE_PATH_EXACT_SCHEMA_VERSION` AND no point lacks the key. Everywhere
  else the text+value pairs stay. Why: a point without the key escapes a keyword
  filter with no error, and a delete that misses a point leaves a stale chunk in
  the index. The stamp alone does not exclude such points — a build OLDER than
  the key (the global binary auto-update or an MCP server runs) upserts twinless
  points into a v20 collection, and that build has no guard. The gate closes it
  by healing before it serves: two exact presence counts give the number of
  points missing the twin, and when it is above zero, the v20 migration's own
  backfill (`relative-path-exact-backfill.ts`, the one owner of that count and
  that write; concurrent callers on one physical collection share one heal). The
  gate also requires the keyword index to cover every point: an index created
  while the optimizer rebuilds segments can miss some (measured on 1.18.2: 2 of
  4 segments, so every keyword filter full-scanned, ~400 ms for one path), and
  `payload_schema` shows it as `relativePathExact.points` below the EXACT LIVE
  count of points carrying the twin — the presence count the probe already
  computed, plus any point the heal just wrote. Never compare against
  `payload_schema`'s `relativePath.points`: it counts unvacuumed dead versions,
  and those written before the backfill carry `relativePath` but never the twin
  (46 107 twin points vs 75 211 path points on `code_8b243ffe` with the index
  complete, so the gate re-created it on every refresh).
  `ensureRelativePathExactIndexComplete` re-issues the creation once (the v20
  migration runs it too, with its own live count) and answers no if still short.
  A yes is remembered per physical collection for 60 s, a no never; a failed
  probe or heal answers no. The TTL's cost and residual window are the
  `RelativePathExactCapability` docblock. A new membership consumer calls the
  gate; it never reads the schema version or probes itself. Single-path lookups
  keep the pair — one pair is already index-served (bd tea-rags-mcp-ejio7).

- **ABSENCE conditions over-count right after a `set_payload` sweep (Qdrant
  1.18.2).** `set_payload` is copy-on-write: the older version of each point it
  touches stays in its segment, marked deleted, until the optimizer vacuums it.
  A condition that admits a point by a value it LACKS — `is_empty`, or a value
  match under `must_not` — admits those dead versions too, while a PRESENCE
  condition (`match`, `values_count`, `must_not is_empty`) does not. Measured on
  `code_8b243ffe_v71` right after v20 backfilled 45 700 points: 46 097 live
  points, `points_count` 75 201; `is_empty relativePathExact` (with
  `must_not is_empty relativePath`) counted 29 104 and
  `must_not relativePathExact match.except` 29 104, where the true number was 0,
  and a scroll on that filter returned live points that HAD the key; every
  presence count was exact. Not reproducible on a fresh, optimized scratch
  collection. So an absence filter may only NOMINATE candidates — a count that
  decides something uses presence conditions, and a write first re-checks each
  candidate's live payload; rewriting a false candidate only leaves another dead
  version behind (bd tea-rags-mcp-ejio7).

- **A `wait: true` write that Qdrant answers `wait_timeout` is queued, not
  applied, and the ONE loop that waits it out is `awaitWriteBarrier`
  (`write-barrier.ts`).** `QdrantManager#awaitWriteBarrier` binds it to the
  manager's budget (`QDRANT_TUNE_WRITE_BARRIER_BUDGET_MS`); the enrichment
  marker store binds it to its own. Each caller owns what an exhausted budget
  means: `QdrantManager#createPayloadIndex` logs `PAYLOAD_INDEX_UNCONFIRMED` and
  does not fail (the index may still be building), `backfillRelativePathExact`
  counts `unconfirmedWrites` in its outcome (the gate then answers no and heals
  again on the next probe), and `domains/ingest/pipeline/indexing-marker.ts`
  logs the completion marker and throws on the pending-seed rewrite. A new
  waited write reads the returned `QdrantUpdateStatus`; it never grows a second
  loop (bd tea-rags-mcp-wjyaf).
- **A collection's disk floor is segments × payload indexes, not points.** On
  Qdrant 1.18.2 every APPENDABLE segment stores each payload index in gridstore
  whatever its `on_disk` flag (`StructPayloadIndex::selector`: `on_disk` only
  picks mmap-vs-RAM in sealed segments), preallocating a 4 MB page + 1 MB
  tracker per map/numeric index, and a `-null` sub-index (2 × 1 MiB
  `DynamicMmapFlags`, `MINIMAL_MMAP_SIZE`) that `build_field_indexes` adds to
  EVERY field index unconditionally — no index param removes it, and it is what
  answers the `is_empty` / `is_null` filters the enrichment scans issue. None of
  those sizes is configurable, so the one lever is the segment count:
  `QdrantCollectionAdmin#createCollection` sends `default_segment_number: 1`
  (measured with the 59-field set, 500 points: CPU default — 6 created, 4 once
  the optimizer settled — 1.45 GB; 2 segments 731 MB; 1 segment 368 MB). It
  applies at creation only; a live collection keeps its segments until rebuilt
  or until its optimizer config is updated (bd tea-rags-mcp-zd63a).

## Gotchas

- **The canary throw puts a description where the error expects a model name.**
  `assertVerdict` passes `verdict.canaryMismatch` —
  `"<model> (same name, different weights: canary cosine 0.9412)"` — as the
  `actual` argument, where the name path passes `this.currentModel`. It also
  passes `CANARY_MISMATCH_HINT` (`embedding-model-guard.ts`); why the default
  hint cannot serve this path is the `EmbeddingModelMismatchError` docblock
  (`adapters/embeddings/errors.ts`).

- **The disable log is deliberately ungated while the backfill and create
  notices are `isDebug()`-gated** (the `Model-mixing guard disabled` line in the
  catch of `EmbeddingModelGuard#readOrCreateMarker` vs the `Backfilled` lines in
  `#writeCanary` and `#readOrCreateMarker` and its `Created marker` line); the
  reasoning is the comment in that catch. Quieting that line hides the moment a
  collection stopped being guarded.

## See also

- `.claude/rules/index-drift.md` — the compare-here / side-effect-elsewhere
  boundary. This guard is the named "throws on mismatch" case, so a comparison
  that only needs to be REPORTED belongs in `maintenance/drift/`, not here.
- `website/docs/operations/drift-detection.md`, `## Embedding model` — the
  user-facing half: both error messages as they render, the remedies offered,
  and what a collection indexed before the canary existed does on first contact.
- `.claude/rules/qdrant-required-version.md` — `required-version.ts` and
  `embedded/`.
- `.claude/rules/migrations.md` — `schema-manager.ts`, `sparse.ts`, `types.ts`.
- `.claude/rules/domain-boundaries.md` — records this guard's move OUT of the
  retired infra layer, under its rule that a module whose reason to change is a
  PRODUCT decision does not belong in the foundation; also where tests for this
  directory go.
