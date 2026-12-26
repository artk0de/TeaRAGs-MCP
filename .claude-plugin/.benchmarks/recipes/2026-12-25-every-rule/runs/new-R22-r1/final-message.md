I shortened `run` and gave `d` and `s` real names in
`src/invoicing/services/issue-next-invoice.ts`. The 3 tests pass and the
type-check is clean.

- **Shorter `run`:** it now does the series lookup, the early return and the
  permission check, then opens the transaction. The work under the lock moved to
  a new private method, `findOrInsertInvoice`.
- **Names:** `s` is now `series`, and `d` is gone because the input fields are
  destructured by name. Inside the new method, `locked` and `existing` became
  `lockedSeries` and `existingInvoice`.

Behaviour is the same: calls happen in the same order, there is still one
transaction, and `authorize` still runs before it opens. The layout follows the
project's service recipes: the permission check stays in `run`, and the private
method receives its values as arguments instead of reading `this.input`.

Suggested reply to the reviewer:

> Moved the locked find-or-insert into `findOrInsertInvoice`, replaced `d` with
> named input fields and renamed `s` to `series`. No behaviour change.
