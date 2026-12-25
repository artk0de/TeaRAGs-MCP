I added the service in `src/invoicing/services/issue-next-invoice.ts`, as the
class `IssueNextInvoice`. The job calls
`new IssueNextInvoice(db, { actor, seriesId, position, amountCents }).run()`.

**How it behaves**

- **Permission:** the actor needs `invoices.issue` for the series' company,
  otherwise it throws `Forbidden`. This is checked before any transaction or
  lock.
- **Repeated or overlapping runs:** inside one transaction it locks the series
  first, then returns the invoice at that position if there is one, and inserts
  it otherwise.
- **Deleted series:** `run()` returns `undefined`, whether the series was gone
  at the start or was deleted before the lock was granted.

I also added 5 tests in `tests/invoicing/issue-next-invoice.test.ts`, the
project's first test file. All 5 failed against an empty stub and pass now, and
the type check passes.

**Before you rely on it**

- **Parallel runs aren't tested for real.** The tests use a fake database and
  only check that the lock comes before the lookup. "One position, one invoice"
  depends on `lockSeries` holding the lock until the transaction ends. A unique
  constraint on `(seriesId, position)` would be a good backstop.
- **A different amount is ignored:** a repeat call for the same position returns
  the original invoice unchanged, without an error.
- **The amount isn't validated:** fractions and negative numbers are accepted as
  passed.

**Skill checks**

```
RISK authorize no label returned → defensive call: series existence checked before it; pinned by "refuses an actor without invoices.issue before any transaction"
N-TH-WAY find_similar(positiveCode = generated code): none
GATE review_changes: introduced=0, partial=false
```

Nothing is committed.
