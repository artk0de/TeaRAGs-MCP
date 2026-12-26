I added the service in `src/invoicing/services/issue-next-invoice.ts` and six
tests in `tests/invoicing/services/issue-next-invoice.test.ts`. All six failed
against a stub and pass now, and the type check passes. Nothing is committed.

`new IssueNextInvoice(db, { actor, seriesId, position, amountCents }).run()`
works like this:

1. A missing series returns `undefined`, with no error.
2. `authorize` checks `invoices.issue` for the series' company. A refused actor
   opens no transaction and takes no lock.
3. Inside one transaction it locks the series. If the series was deleted in the
   meantime, it returns `undefined`.
4. It returns the existing invoice for that position, or inserts a new one.

**Things to know**

- **Overlapping runs:** "one position, one invoice" depends on the real
  `tx.lockSeries` making the second run wait. That implementation isn't in this
  repo, and the tests only simulate the overlap. A unique constraint on
  `(seriesId, position)` would be a sensible backstop.
- **Repeat with a different amount:** you get the original invoice back, and the
  new amount is ignored.
- **Repeat after the series is deleted:** you get `undefined`, even if the
  invoice was issued earlier.
- **Input checks:** `position` and `amountCents` aren't validated, since you
  didn't ask for it.
- **Older services:** `close-series.ts` and `pause-series.ts` check permission
  under the lock and unpack their input in the constructor. The project recipes
  forbid both, so I followed the recipes and left those files unchanged.

**Verification**

```
RISK IssueNextInvoice#run (no signal labels, new file) → defensive call: missing-series checks before and under the lock; pinned by the two "skips a series" tests
N-TH-WAY find_similar: none (closest is CloseSeries, a different operation)
RULE service-locking — lock first in the transaction: followed issue-next-invoice.ts:26
RULE service-idempotency — find under the lock, else insert: followed issue-next-invoice.ts:27
RULE service-transactions — one transaction, no permission checks inside: followed issue-next-invoice.ts:22
RULE service-authorization — plain read, early exit, authorize in run: followed issue-next-invoice.ts:19-21
RULE service-structure — constructor only assigns, input read in run alone: followed issue-next-invoice.ts:12-18
GATE review_changes: introduced=0, partial=false
```
