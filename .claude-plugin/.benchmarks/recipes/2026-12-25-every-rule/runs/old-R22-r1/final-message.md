I shortened `run` in `issue-next-invoice.ts` and renamed the variables. The type
check is clean and all 3 tests pass.

- **Names:** `d` is gone; its fields are now read by name (`actor`, `seriesId`,
  `position`, `amountCents`). `s` is now `series`, `locked` is `lockedSeries`,
  and `existing` is `existingInvoice`.
- **Shorter `run`:** the transaction body moved into a private method,
  `findOrInsertInvoice`, which gets its values as arguments.
- **Behaviour:** the order is unchanged: find the series, return early if it's
  missing, check permission, then open the transaction, lock, and find or
  insert.

The permission check stays in `run`, ahead of the transaction, as the project's
service recipes require.
