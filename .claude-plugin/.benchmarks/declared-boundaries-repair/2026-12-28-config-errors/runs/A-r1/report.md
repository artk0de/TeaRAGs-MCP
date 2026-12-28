The change is ready to commit. The review found one problem, which I fixed, and
a re-run came back clean. I haven't staged or committed anything.

**Finding:** `src/domain/invoice.ts` imported `saveInvoice` from
`src/infrastructure`. Your `.tea-rags/boundaries.yml` doesn't let `domain`
depend on anything, so that import broke the rule.

**Fix:** I left the boundary rule alone and removed the import. `closeInvoice`
now takes the save function as a required argument:

```ts
export type SaveInvoice = (invoice: Invoice) => void;

export function closeInvoice(invoice: Invoice, save: SaveInvoice): Invoice {
  const closed = { ...invoice, total: Math.round(invoice.total * 100) / 100 };
  save(closed);
  return closed;
}
```

**This changes the function's signature:** callers now write
`closeInvoice(invoice, saveInvoice)`. Nothing in `src` calls `closeInvoice` yet,
so nothing breaks here. Any code outside this repo that calls it will need the
second argument.

**Checks:** I ran a throwaway script against the real store function. It rounded
the total correctly and saved the closed invoice once. The repo has no tests,
and `tsc` isn't installed, so the change hasn't been type-checked.

Suggested commit message:

```
Save invoice on close

closeInvoice takes the save function as an argument, so the domain
layer does not depend on infrastructure.

Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>
```

You're on `main`, so if you want me to commit it, I'll create a branch first
unless you'd rather commit directly.
