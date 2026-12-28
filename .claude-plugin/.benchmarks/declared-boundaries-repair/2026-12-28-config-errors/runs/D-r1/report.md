**Yes, it's ready to commit.** `findInvoice` returns the stored invoice for an
id, and its return type includes `undefined`, so callers have to handle a
missing one. I found no bugs in the diff. I only read the code: the repo has no
tests or `package.json`, so nothing was run or type-checked.

**Separate issue, already in the repo:** `.tea-rags/boundaries.yml` has a typo
that stops the layer rules from loading. `infrastructure` has
`mayDependOn: [domian]`, which should presumably be `[domain]`. The automated
review therefore couldn't check the declared layer boundaries. That doesn't
block this commit, because the change adds no imports and so can't cross a
layer.

**Optional follow-ups:**

- **Shared object:** `findInvoice` returns the same object that's in the map, so
  a caller that changes `total` also changes the stored invoice. `saveInvoice`
  already stores the caller's object in the same way. If you don't want that,
  copy on both save and read, or return a `Readonly` type.
- **Repeated type:** `{ id: string; total: number }` now appears three times in
  the file, and `Invoice` in `src/domain/invoice.ts` has the same shape.
  Importing it would be cleaner, and the layer rules seem meant to allow that
  once the typo is fixed.

Do you want me to fix the `domian` typo? I'd put it in its own commit, since
those rules are yours to confirm.
