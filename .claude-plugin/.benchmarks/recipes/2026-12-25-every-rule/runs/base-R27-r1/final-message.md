I wrote `IssueNextInvoice` in `src/invoicing/services/issue-next-invoice.ts`.
All 7 new tests failed against a stub, then passed with the implementation, and
the type check is clean. Nothing is committed.

**What it does**

1. It reads the series. If the series is gone, it returns `undefined` without an
   error.
2. It checks `invoices.issue` for the series' company, so a refused actor never
   opens a transaction.
3. In one transaction it locks the series. If the series was deleted while
   waiting, it skips.
4. Under the lock it returns the invoice at that position if there is one, and
   otherwise inserts it.

I followed the project's recipes for locking, repeated runs, transactions,
permissions and service structure. `CloseSeries` and `PauseSeries` check
permission under the lock and unpack their input in the constructor, which goes
against those recipes. I didn't copy that, and I left both files unchanged.

I also added `tests/invoicing/services/issue-next-invoice.test.ts`, the
project's first test file.

**Check these**

- **The one-invoice guarantee depends on the database.** The repo has only the
  `InvoicingDb` interface, so the tests simulate overlapping runs with a fake.
  `lockSeries` must really block a second run. A unique constraint on
  `(seriesId, position)` would be a sensible backstop.
- **A different amount on a repeat call is ignored.** You get the original
  invoice back.
- **A deleted series returns `undefined`**, even if that position was invoiced
  before the deletion.
- **Inputs aren't validated.** A fractional or negative `amountCents` would be
  stored as given.

**Verification**

```
RISK authorize — no risk labels returned → called as the other services call it, but before the transaction; pinned by "refuses an actor without the permission before any transaction"
N-TH-WAY find_similar: no duplicate (closest are CloseSeries and PauseSeries, which do other things)
GATE review_changes: introduced=0, partial=false
```
