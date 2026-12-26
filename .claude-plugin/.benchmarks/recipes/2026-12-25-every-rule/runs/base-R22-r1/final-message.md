I addressed the review comment in
`src/invoicing/services/issue-next-invoice.ts`. The 3 tests pass and the type
check reports no errors.

- **Shorter `run`:** it now reads the series, checks permission and opens the
  transaction. The locked find-or-insert moved into a private method,
  `findOrInsertInvoice`.
- **Names:** `d` is gone, replaced by the destructured `actor`, `seriesId`,
  `position` and `amountCents`. `s` is now `series`, `locked` is `lockedSeries`,
  and `existing` is `existingInvoice`.

Behaviour is unchanged: the order of operations is the same. Following the
project's service recipes, `authorize` stays in `run` before the transaction
opens, and the private method gets its values as arguments instead of reading
`this.input`.

Nothing is committed.
