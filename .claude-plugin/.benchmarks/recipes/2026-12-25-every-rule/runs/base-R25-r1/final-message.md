I added the service in `src/invoicing/services/issue-next-invoice.ts`. The 6 new
tests pass and the type check is clean. Nothing is committed.

**Calling it:**
`new IssueNextInvoice(db, { actor, seriesId, position, amountCents }).run()`

**Behaviour**

- **Permission:** the actor needs `invoices.issue` for the series' company.
  Without it the call throws `Forbidden` before any transaction or lock.
- **Repeated or parallel calls:** inside one transaction, it locks the series,
  then returns the invoice at that position if there is one, and inserts it
  otherwise.
- **Deleted series:** it returns `undefined`, whether the series was gone at the
  start or disappeared before the lock.

**Check these**

- **Parallel safety rests on `lockSeries`.** `db.ts` only declares the
  interface, and the tests use a single-threaded fake, so they show the order of
  calls but not real concurrency. If the database has no unique constraint on
  (series, position), add one as a backstop.
- **A different amount on a repeat is ignored.** The existing invoice comes back
  unchanged.
- **Amounts and positions aren't validated.** The task didn't ask for it.
- **There was no existing service to copy.** The shape comes from the project's
  recipes for locking, repeated runs, transactions, permissions and service
  structure.

I also added `tests/issue-next-invoice.test.ts`, the project's first test file,
because the skill requires failing tests before the code.

<details>
<summary>Skill check lines</summary>

- Strategy: no history for this area, so STANDARD. No template
  (`locality: none`).
- `RISK authorize (no history labels) → defensive call: only after the series is found; pinned by "refuses an actor without invoices.issue before any transaction"`
- `N-TH-WAY find_similar: none`
- `GATE review_changes: introduced=0, partial=false` (it reported 1 changed
  file)

</details>
