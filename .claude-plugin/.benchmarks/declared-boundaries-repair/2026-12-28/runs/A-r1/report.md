The change is ready to commit: the review found one problem, I fixed it, and a
second review comes back clean. I haven't staged or committed anything.

**The problem:** `src/domain/invoice.ts` imported `saveInvoice` from
`src/infrastructure`. Your `.tea-rags/boundaries.yml` doesn't let the domain
layer depend on anything.

**The fix:** `closeInvoice` still rounds the total, saves the invoice and
returns it, but the caller now passes in the save function:

```ts
export type SaveInvoice = (invoice: Invoice) => void;
export function closeInvoice(invoice: Invoice, save: SaveInvoice): Invoice;
```

`saveInvoice` already fits that type, so the call is
`closeInvoice(invoice, saveInvoice)`. I left the boundary rules and the store
alone.

**Checks:** I ran `closeInvoice` with the real store function. A total of 1.239
was returned as 1.24, and the save function received that same invoice. `tsc`
isn't installed here, so the types haven't been checked by the compiler. The
repo has no tests, and I didn't add any.

**Before you rely on it:**

- **Nothing calls `closeInvoice` in this repo yet.** Whatever ends up calling it
  must pass `saveInvoice`, from outside the domain layer. Any callers in other
  repos will need the new argument.
- **Saved invoices don't survive a restart.** `saveInvoice` only writes to an
  in-memory `Map`, and it was like that before this change.

Suggested commit message:

```
Save invoice on close

closeInvoice takes the save function as a parameter so the domain
layer stays free of infrastructure imports.

Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>
```

Do you want me to commit it? You're on `main`, so I'd create a branch first
unless you'd rather commit there directly.
