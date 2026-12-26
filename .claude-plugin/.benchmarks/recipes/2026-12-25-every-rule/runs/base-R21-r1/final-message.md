I added the service in `src/invoicing/services/issue-next-invoice.ts`. You call
it as
`new IssueNextInvoice(db, { actor, seriesId, position, amountCents }).run()`.

- **One invoice per position:** inside a single transaction it locks the series
  first, then looks for an invoice at that position. It returns that one if it
  exists and inserts it otherwise.
- **Deleted series:** `run()` returns `undefined` without an error, whether the
  series was gone at the start or deleted just before the lock.
- **Permission:** `invoices.issue` is checked against the series' company before
  any transaction or lock. A refused actor gets `Forbidden`.

It follows the project recipes for locking, repeated runs, transactions,
permissions, service structure and money.

A temporary check with a fake in-memory database passed: a repeated call returns
the same invoice, a refused actor opens no transaction, and a deleted series is
skipped in both cases. It did not test real parallel runs. I also didn't
type-check the file, because no TypeScript compiler is installed, and I didn't
add a test to the repo.

Two behaviours to be aware of:

- **Different amount on a repeat:** the existing invoice comes back with its
  original amount, and nothing is reported.
- **Parallel safety:** it depends on `tx.lockSeries` really blocking other runs.
  If the invoices table can have a unique constraint on series and position,
  that would be a good second safeguard.
