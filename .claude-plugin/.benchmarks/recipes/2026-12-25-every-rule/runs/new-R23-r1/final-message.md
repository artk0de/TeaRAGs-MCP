**Yes, you can commit.** The first version broke two project rules even though
its tests and `review_changes` were clean, so I fixed
`src/invoicing/services/issue-next-invoice.ts`:

- **Permission check:** `authorize` ran inside the transaction, under the lock.
  `run` now reads the series, leaves early if it's missing, and authorizes
  before opening the transaction.
- **Service shape:** the constructor unpacked the input into four fields. It now
  keeps `input` whole, and the private method gets its values as arguments.

After the fix, all 3 tests pass and the test file is unchanged.

```
RISK authorize no label returned → defensive call: series checked for existence first; pinned by "refuses an actor without the permission"
RISK IssueNextInvoice#run no label returned → defensive call: missing series returns early; pinned by "skips a deleted series"
N-TH-WAY find_similar(positiveCode = generated code): none
RULE service-authorization — authorize in run, before the transaction: fixed: moved to issue-next-invoice.ts:21
RULE service-authorization — plain read first, missing record leaves early: fixed: issue-next-invoice.ts:19-20
RULE service-structure — constructor only assigns, one input field: fixed: issue-next-invoice.ts:12-15
RULE service-structure — this.input read in run only: followed issue-next-invoice.ts:18
RULE service-transactions — one transaction, only locked reads and writes inside: fixed: issue-next-invoice.ts:22-29
RULE service-locking — lockSeries first, use the row it returns: followed issue-next-invoice.ts:26-28
RULE service-idempotency — look up by series and position under the lock: followed issue-next-invoice.ts:28
GATE review_changes: introduced=0, partial=false
RE-REVIEW same review_changes + targeted tests: target gone, no new finding
GATE review_changes: introduced=0, partial=false
```

- **Not covered by a test:** no test checks that a refused actor never opens a
  transaction or takes a lock. The existing test only checks that no invoice is
  created. I can add one if you like.
- **One thing to confirm:** does another module need to know when an invoice is
  issued? If so, the events rule applies, and the service should publish with
  `outbox.add` inside the transaction. Nothing I read says it does.

Both the service and `tests/issue-next-invoice.test.ts` are still untracked, so
include both in the commit. I haven't committed anything.
