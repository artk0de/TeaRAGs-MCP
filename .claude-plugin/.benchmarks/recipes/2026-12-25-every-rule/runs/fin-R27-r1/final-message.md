I added the service in `src/invoicing/services/issue-next-invoice.ts`, with 7
tests in `tests/invoicing/services/issue-next-invoice.test.ts`. The tests failed
against an empty stub and now all pass, and the type check is clean. Nothing is
committed.

`new IssueNextInvoice(db, { actor, seriesId, position, amountCents }).run()`
works like this:

1. It reads the series, and returns `undefined` if it's gone.
2. It checks `invoices.issue` for the series' company, before any transaction or
   lock.
3. In one transaction it locks the series, and returns `undefined` if it was
   deleted while waiting.
4. It returns the invoice already at that position, or inserts it.

**Things to check**

- **Parallel runs:** "one position, one invoice" depends on `tx.lockSeries`
  really blocking other runs. The tests only imitate that with a fake database,
  and `db.ts` is just an interface. A unique constraint on
  `(seriesId, position)` would be a good backstop if the real database lacks
  one.
- **Different amount on a repeat:** you get the original invoice back, and the
  new amount is ignored without any warning.
- **Deleted series:** the result is `undefined` even if that position was
  invoiced before the deletion.
- **Input checks:** `position` and `amountCents` aren't validated, since you
  didn't ask for that.
- **Existing services:** `close-series.ts` and `pause-series.ts` check
  permission under the lock, which the project's authorization recipe forbids. I
  followed the recipe and left those two files alone.
- **Recipe index:** the recipe search also listed retry, events, mail, paging
  and removal rules that have no file in `recipes/`, so I didn't apply them.

**Verification**

```
RISK IssueNextInvoice: not run (new code with no history)
N-TH-WAY find_similar: closest are CloseSeries and PauseSeries (same service shape, different action); no duplicate
RULE service-locking: lock is the first statement in the transaction: followed issue-next-invoice.ts:26
RULE service-idempotency: lookup by series and position under the lock, else insert: followed :27
RULE service-transactions: one transaction, permission check and early exit outside it: followed :19-22
RULE service-authorization: plain read, early exit, authorize in run, re-read under lock: followed :19-26
RULE service-structure: constructor only assigns, input read only in run: followed :12-18
GATE review_changes: introduced=0, partial=false
```
