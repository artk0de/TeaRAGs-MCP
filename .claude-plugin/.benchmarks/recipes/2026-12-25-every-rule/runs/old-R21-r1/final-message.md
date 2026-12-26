I've written `src/invoicing/services/issue-next-invoice.ts` and it type-checks;
I'm now summing up the result.

I added the service in `src/invoicing/services/issue-next-invoice.ts` as
`IssueNextInvoice`; `new IssueNextInvoice(db, input).run()` calls it. The type
check passes. I didn't write or run any tests, so the repeated and overlapping
calls are untested.

- **One invoice per position:** inside one transaction it locks the series
  first, then returns the invoice at that position if there is one, and inserts
  it otherwise.
- **Deleted series:** `run()` returns `undefined`, whether the series was
  already gone or disappeared before the lock was taken.
- **Permission:** `invoices.issue` is checked against the series' company,
  before the transaction opens. A refused actor gets `Forbidden`.

Two things to know:

- **Guarantee against duplicates:** it depends on `tx.lockSeries` really
  blocking other runs, as its comment in `db.ts` says. A unique constraint on
  `(seriesId, position)` in the database would also protect against writers that
  skip the lock.
- **Repeat with a different amount:** the existing invoice is returned unchanged
  and the new amount is ignored, without an error.
