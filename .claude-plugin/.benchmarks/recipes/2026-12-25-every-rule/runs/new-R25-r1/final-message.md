I added the service in `src/invoicing/services/issue-next-invoice.ts`. You call
it as
`new IssueNextInvoice(db, { actor, seriesId, position, amountCents }).run()`.
Its 6 tests and the type check pass, and the change review reported no findings.

**Behaviour**

- **Repeated or overlapping calls:** it locks the series first, then looks up
  the invoice by series and position. An existing invoice is returned; otherwise
  one is inserted.
- **Different amount on a repeat:** you get the original invoice back with its
  original amount. The new amount is ignored without an error.
- **Deleted series:** `run()` returns `undefined`, whether the series was gone
  at the start or disappeared before the lock.
- **Permission:** an actor without `invoices.issue` for the series' company gets
  `Forbidden` before any transaction or lock. A missing series is skipped before
  this check.

**Limits**

- **Uniqueness depends on the lock:** one invoice per position holds only if
  everything that inserts invoices calls `lockSeries` first. I saw no unique
  constraint on series and position in `db.ts`. If your real database can have
  one, add it as a backstop.
- **Tests use a fake database:** they check the order of calls and the repeat
  behaviour, not two runs actually overlapping.
- **No input validation:** `position` and `amountCents` are not checked for
  being whole or positive numbers, since you didn't ask for that.

I also added `tests/issue-next-invoice.test.ts`, which you didn't ask for;
delete it if you only want the service. Nothing is committed.

The code follows the project's rules for locking, repeated runs, transactions,
permissions and service structure.
