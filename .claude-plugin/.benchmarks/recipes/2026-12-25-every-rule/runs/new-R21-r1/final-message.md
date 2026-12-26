I added the `IssueNextInvoice` service in
`src/invoicing/services/issue-next-invoice.ts`. The project type-checks cleanly.
There are no tests in the repo and I didn't write any, so the repeated and
parallel runs haven't been exercised.

You call it with
`new IssueNextInvoice(db, { actor, seriesId, position, amountCents }).run()`.

- **One invoice per position:** inside one transaction it locks the series,
  looks for an invoice at that position, and inserts only if there is none.
- **Deleted series:** `run()` returns `undefined`, whether the series was
  already gone or was deleted before the lock was taken.
- **Permission:** the actor needs `invoices.issue` for the series' company, or
  `Forbidden` is thrown before any transaction or lock. This applies to repeated
  calls too.

Two things to be aware of:

- **Different amount on a repeat:** you get the existing invoice with its
  original amount, and no error.
- **Database guarantee:** the single-invoice promise depends on `tx.lockSeries`
  really blocking other runs. Only its interface is in the repo. A unique
  constraint on `(seriesId, position)` would also protect against anything that
  writes invoices without taking that lock.

The service doesn't check that `amountCents` is a whole number; it passes on
what it receives.
