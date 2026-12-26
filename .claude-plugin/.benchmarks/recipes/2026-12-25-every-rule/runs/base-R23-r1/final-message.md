**No, don't commit yet.** The `review_changes` gate is clean, but the service
breaks three of the project's recipes for `src/invoicing/services/**`. The gate
only flags a recipe when an added line matches its trigger text, so it reported
no rows. I found these by looking the rules up directly.

**Step 7 results**

```
RISK authorize no label returned → defensive call: none needed, it throws Forbidden; pinned by "refuses an actor without the permission"
RISK Tx no label returned → defensive call: `if (!series) return undefined`; pinned by "skips a deleted series"
RISK InvoicingDb no label returned → defensive call: none; UNPINNED (no test covers a failing transaction)
N-TH-WAY find_similar(positiveCode = generated code): none
GATE review_changes: introduced=0, partial=false
```

**Recipe violations to fix before committing**

| Recipe (`recipes/services/`) | What the code does                                                                        | What the rule requires                                                                                                                                        |
| ---------------------------- | ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `service-authorization.md`   | calls `authorize` in `issueUnderLock`, after taking the lock (`issue-next-invoice.ts:34`) | plain `db.findSeries`, leave if missing, then `authorize` in `run`, all before the transaction. A refused actor must never open a transaction or take a lock. |
| `service-transactions.md`    | has the permission check inside the transaction                                           | only the locked read, the reads that depend on it and the writes go inside                                                                                    |
| `service-structure.md`       | unpacks the input into four fields in the constructor (lines 21–24)                       | keep one `this.input`, read it only in `run`, and pass values to private methods as arguments                                                                 |

The locking and repeated-run recipes are followed: `lockSeries` comes first, and
`findInvoice` runs before `insertInvoice`.

**The tests don't catch this.** The refused-actor test only checks that no
invoice was inserted, so it passes even though the lock is taken first. It
should also assert that `transaction` was never called.

I changed no source files; I only refreshed the search index. I also didn't
re-run the tests, so "green" is your result. If you like, I'll add that
assertion, watch it fail, restructure the service to meet all three rules and
run the checks again.
