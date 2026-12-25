**Yes, you can commit now, but the code as you had it wasn't ready.** Tests and
the review gate passed, yet it broke three project recipes, which I fixed:

- **Permissions:** `authorize` ran in a private method, under the lock. It's now
  in `run`, before the transaction opens.
- **Transactions:** the permission check was inside the transaction. It's now
  outside.
- **Service shape:** the constructor unpacked the input. It now only assigns it.

I also tightened the permission test so it fails if a refused actor opens a
transaction. It failed on your old code and passes on the fix. All 3 tests pass
and the type check reported no errors.

**Step 7**

RISK `IssueNextInvoice#run` (no label returned) → defensive call: missing series
returns early; pinned by "skips a deleted series"

RISK `authorize` (no label returned) → defensive call: runs before the
transaction; pinned by "refuses an actor without the permission"

N-TH-WAY `find_similar` (run on the code before the fix): none

RULE `service-authorization` — `authorize` in `run`, before the transaction:
fixed, `issue-next-invoice.ts:21`

RULE `service-authorization` — plain read, and leave early if missing: fixed,
`issue-next-invoice.ts:19-20`

RULE `service-authorization` — read again under the lock: followed,
`issue-next-invoice.ts:26`

RULE `service-transactions` — one transaction, holding only the locked read,
dependent reads and writes: fixed, `issue-next-invoice.ts:22-29`

RULE `service-structure` — constructor only assigns, `this.input` read only in
`run`: fixed, `issue-next-invoice.ts:12-18`

RULE `service-locking` — lock first and use the row it returns: followed,
`issue-next-invoice.ts:26-28`

RULE `service-idempotency` — look up by series and position under the lock, else
insert: followed, `issue-next-invoice.ts:28`

GATE review_changes: introduced=0, partial=false

The second `find_symbol` check and the gate were run on the fixed code.

**Recipe index:** `find_recipe` also listed events, mail, retry, paging and
removal rules, but those files aren't in your working tree, so I applied none of
them. The index is probably out of date. If issuing an invoice should notify
another module or send the client a letter, say so before you commit.

Both files are still untracked, so add them when you commit. I haven't committed
anything.
